import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, draft } from "./helpers.js";
import { execute } from "../src/db.js";

test("profile earnings include older rewards once and show the latest five privately", async () => {
  const h = await setup();
  const { alex, jordan } = h.tokens;
  const earnings = async (auth: string) =>
    (await h.call("/profile", "GET", undefined, auth)).body.organizerEarnings;
  try {
    const before = await earnings(alex);
    const other = await earnings(jordan);
    const groups: string[] = [];
    for (let day = 1; day <= 6; day++) {
      const group = await h.create(draft({ name: `Reward run ${day}` }), alex);
      groups.push(group);
      await execute(
        h.db,
        `INSERT INTO payouts(id,order_id,kind,amount_cents,created_at)
         VALUES(UUID(),?,'fees',1000,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY))`,
        [group, day],
      );
    }
    // For a group present in both systems, prefer the confirmed completion reward.
    await execute(
      h.db,
      `INSERT INTO funding_payouts(order_id,purpose,status,amount_cents,cost_cents,confirmed_at) VALUES
      (?,'completion_reward','paid',5000,100,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 7 DAY)),
      (?,'completion_reward','in_transit',5000,100,NULL),
      (?,'grocery','paid',30000,100,UTC_TIMESTAMP(3))`,
      [groups[0], groups[1], groups[2]],
    );
    const profile = await earnings(alex);
    assert.equal(profile.totalCents, before.totalCents + 10000);
    assert.deepEqual(
      profile.recent.map((p: { orderId: string }) => p.orderId),
      [groups[0], groups[5], groups[4], groups[3], groups[2]],
    );
    assert.deepEqual(await earnings(jordan), other);
  } finally {
    await h.close();
  }
});

test("the scheduled cutoff applies with or without personal shares and buyers need a card to join", async () => {
  const h = await setup();
  const { call, tokens: t } = h;
  try {
    const id = await h.create();
    await h.publish(id);
    assert.equal(
      (await call(`/orders/${id}/status`, "POST", { status: "locked" }, t.maya))
        .body.error.code,
      "BEFORE_APPROVED_CUTOFF",
    );
    // A saved schedule cannot be moved earlier by a close action.
    const solo = await h.create();
    await h.publish(solo);
    await h.claim(solo, t.maya);
    assert.equal(
      (
        await call(
          `/orders/${solo}/status`,
          "POST",
          { status: "locked" },
          t.maya,
        )
      ).status,
      409,
    );
    // Buyers need a saved card to confirm shares.
    await execute(
      h.db,
      "DELETE FROM payment_methods WHERE user_id='demo-priya'",
    );
    await execute(
      h.db,
      "DELETE FROM payment_profiles WHERE user_id='demo-priya'",
    );
    const v = (await call(`/orders/${id}`, "GET", undefined, t.priya)).body;
    const r = await call(
      `/orders/${id}/claims`,
      "PUT",
      {
        revision: v.order.revision,
        attending: true,
        claims: [{ itemId: v.items[0].id, quantity: 1 }],
      },
      t.priya,
    );
    assert.equal(r.body.error.code, "CARD_REQUIRED");
    // No weekly cap: an organizer can publish several groups back to back.
    for (let n = 0; n < 3; n++) {
      const more = await h.create();
      assert.equal(
        (await call(`/orders/${more}/publish`, "POST", {}, t.maya)).status,
        200,
      );
    }
  } finally {
    await execute(
      h.db,
      "INSERT IGNORE INTO payment_methods(user_id,brand,last4,outcome) VALUES('demo-priya','Visa','4242','ok')",
    );
    await h.close();
  }
});

test("accounts: only UVic emails can sign up or sign in", async () => {
  const h = await setup();
  try {
    const gmail = await h.call("/auth/register", "POST", {
      name: "Not UVic",
      email: `someone-${Date.now()}@gmail.com`,
      password: "long enough password",
    });
    assert.equal(gmail.status, 400);
    assert.match(JSON.stringify(gmail.body), /uvic\.ca/);
    const login = await h.call("/auth/login", "POST", {
      email: "someone@gmail.com",
      password: "whatever",
    });
    assert.equal(login.body.error.code, "UVIC_ONLY");
  } finally {
    await h.close();
  }
});
