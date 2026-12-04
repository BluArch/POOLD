import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execute, first, rows } from "../src/db.js";
import { setup, draft } from "./helpers.js";

test("sample buyers can take every share and fund shopping immediately with zero organizer shares", async () => {
  const h = await setup();
  try {
    const id = await h.create(draft({ maxMembers: 2 }));
    const { maya } = h.tokens;
    await h.publish(id);
    const fill = () => h.call(`/orders/${id}/demo-buyers`, "POST", {}, maya);
    const closeNow = () =>
      h.call(
        `/orders/${id}/demo-payment-approvals`,
        "POST",
        { agreed: true, closeNow: true },
        maya,
      );
    assert.equal((await closeNow()).body.error.code, "NO_BUYERS");
    assert.equal((await fill()).status, 200);
    const detail = (await h.call(`/orders/${id}`, "GET", undefined, maya)).body;
    assert.equal(detail.order.memberCount, 2);
    assert.equal(detail.items[0].remaining, 0);
    assert.equal(detail.order.myShares, 0);
    assert.equal((await fill()).body.error.code, "NOTHING_LEFT");
    const closed = await closeNow();
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.ok(Date.parse(closed.body.deadline) <= Date.now());
    const view = (await h.call(`/orders/${id}`, "GET", undefined, maya)).body;
    assert.equal(view.order.status, "locked");
    assert.equal(view.paymentFundingStatus, "funded");
    assert.equal((await closeNow()).body.error.code, "GROUP_CLOSED");
    const start = await h.call(
      `/orders/${id}/status`,
      "POST",
      { status: "shopping" },
      maya,
    );
    assert.equal(start.status, 200, JSON.stringify(start.body));
  } finally {
    await h.close();
  }
});

test("Jordan can approve Maya's demo basket and schedule closure", async () => {
  const h = await setup();
  const ordinaryBuyer = randomUUID();
  const provider = process.env.PAYMENTS_PROVIDER;
  try {
    await execute(h.db, "UPDATE users SET demo=TRUE WHERE id='demo-jordan'");
    const login = await h.call("/auth/demo", "POST", {
      userId: "demo-jordan",
      native: true,
    });
    assert.equal(login.status, 200);
    const jordan = login.body.token;
    const id = await h.create(draft(), jordan);
    await h.publish(id, jordan);
    const viewBefore = (await h.call(`/orders/${id}`, "GET", undefined, jordan))
      .body;
    const oversized = await h.call(
      `/orders/${id}/claims`,
      "PUT",
      {
        revision: viewBefore.order.revision,
        attending: true,
        claims: [{ itemId: viewBefore.items[0].id, quantity: 150 }],
      },
      jordan,
    );
    assert.equal(oversized.body.error.code, "ORGANIZER_SHARE_BUDGET");
    await h.claim(id, jordan);
    await h.claim(id, h.tokens.maya);
    const approveSamples = (
      auth: string,
      timing: "closeNow" | "scheduleInOneMinute" = "closeNow",
    ) =>
      h.call(
        `/orders/${id}/demo-payment-approvals`,
        "POST",
        { agreed: true, [timing]: true },
        auth,
      );
    assert.equal((await approveSamples(h.tokens.maya)).status, 403);
    const timing = () =>
      first(h.db, "SELECT deadline,revision FROM orders WHERE id=?", [id]);
    const original = await timing();
    await h.approve(id, h.tokens.maya);
    const blocked = await approveSamples(jordan);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, "UNDERFUNDED_CLAIMS");
    assert.deepEqual(await timing(), original);
    assert.equal(
      (
        await h.call(
          `/orders/${id}/payment-status`,
          "GET",
          undefined,
          h.tokens.maya,
        )
      ).body.approval,
      "approved",
    );
    await h.claim(id, h.tokens.maya, 165);
    assert.equal(
      (await approveSamples(jordan)).body.error.code,
      "INCOMPLETE_PACKS",
    );
    assert.deepEqual(await timing(), original);
    await h.claim(id, h.tokens.maya, 164);
    const start = Date.now();
    const response = await approveSamples(jordan, "scheduleInOneMinute");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const deadline = Date.parse(response.body.deadline);
    assert.ok(deadline >= start + 60000 && deadline <= Date.now() + 60000);
    const approvals = () =>
      rows(
        h.db,
        "SELECT member_id FROM payment_approvals WHERE order_id=? AND status='approved' ORDER BY member_id",
        [id],
      );
    assert.deepEqual(await approvals(), [{ member_id: "demo-maya" }]);

    assert.equal(
      (await h.call(`/orders/${id}/demo-buyers`, "POST", {}, jordan)).status,
      200,
    );
    const view = await h.call(`/orders/${id}`, "GET", undefined, jordan);
    assert.equal(view.body.order.myShares, 1);
    assert.equal(view.body.items[0].remaining, 0);
    const mayaView = (await h.call(`/orders/${id}`, "GET", undefined, h.tokens.maya)).body;
    assert.deepEqual(mayaView.myClaims.map((c: { quantity: number }) => c.quantity), [164]);
    assert.equal(
      (await approveSamples(jordan, "scheduleInOneMinute")).status,
      200,
    );
    const buyers = await approvals();
    assert.deepEqual(
      buyers.map((r) => r.member_id),
      ["demo-alex", "demo-maya", "demo-priya"],
    );
    const scheduled = await timing();

    const priyaProfile = await first(
      h.db,
      "SELECT ready FROM payment_profiles WHERE user_id='demo-priya'",
    );
    try {
      await execute(
        h.db,
        "INSERT INTO payment_profiles(user_id,provider,ready) VALUES('demo-priya','demo',FALSE) ON DUPLICATE KEY UPDATE ready=FALSE",
      );
      const declined = await approveSamples(jordan);
      assert.equal(declined.body.error.code, "CARD_REQUIRED");
      assert.deepEqual(await timing(), scheduled);
      assert.deepEqual(await approvals(), buyers);
    } finally {
      if (priyaProfile)
        await execute(
          h.db,
          "UPDATE payment_profiles SET ready=? WHERE user_id='demo-priya'",
          [priyaProfile.ready],
        );
      else
        await execute(
          h.db,
          "DELETE FROM payment_profiles WHERE user_id='demo-priya'",
        );
    }

    process.env.PAYMENTS_PROVIDER = "stripe_test";
    assert.equal((await approveSamples(jordan)).status, 409);
    process.env.PAYMENTS_PROVIDER = "demo";
    await execute(
      h.db,
      "INSERT INTO users(id,email,name,password_hash) VALUES(?,?,'Buyer','test')",
      [ordinaryBuyer, `${ordinaryBuyer}@example.invalid`],
    );
    await execute(
      h.db,
      "INSERT INTO memberships(order_id,user_id) VALUES(?,?)",
      [id, ordinaryBuyer],
    );
    assert.equal((await approveSamples(jordan)).status, 403);
    assert.deepEqual(await timing(), scheduled);
    assert.deepEqual(await approvals(), buyers);
  } finally {
    if (provider === undefined) delete process.env.PAYMENTS_PROVIDER;
    else process.env.PAYMENTS_PROVIDER = provider;
    await execute(h.db, "DELETE FROM memberships WHERE user_id=?", [
      ordinaryBuyer,
    ]);
    await execute(h.db, "DELETE FROM users WHERE id=?", [ordinaryBuyer]);
    await execute(h.db, "UPDATE users SET demo=FALSE WHERE id='demo-jordan'");
    await h.close();
  }
});

test("demo: Maya runs a whole group alone with sample buyers", async () => {
  const h = await setup();
  const { call, tokens: t } = h;
  try {
    const input = draft();
    input.items[0].priceCents = 50000;
    const id = await h.create(input);
    await h.publish(id);
    await h.claim(id, t.maya);
    const view = async () =>
      (await call(`/orders/${id}`, "GET", undefined, t.maya)).body;
    // Only the demo account can add sample buyers.
    assert.equal(
      (await call(`/orders/${id}/demo-buyers`, "POST", {}, t.jordan)).status,
      403,
    );
    assert.equal(
      (await call(`/orders/${id}/demo-buyers`, "POST", {}, t.maya)).status,
      200,
    );
    let v = await view();
    // Every started pack is now full, so there are no shortfalls.
    for (const i of v.items)
      assert.equal(i.claimed % i.sharesPerPack, 0, i.name);
    assert.ok(v.members.length >= 2);
    const status = async (s: string) =>
      (await call(`/orders/${id}/status`, "POST", { status: s }, t.maya))
        .status;
    await h.closeFunding(id);
    assert.equal(await status("shopping"), 200);
    v = await view();
    for (const i of v.items)
      await call(
        `/orders/${id}/items/${i.id}`,
        "PATCH",
        { bought: true },
        t.maya,
      );
    const px =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await call(
      `/orders/${id}/proof`,
      "POST",
      { receiptPhoto: px, itemsPhoto: px, receiptTotalCents: 5000 },
      t.maya,
    );
    assert.equal(await status("ready"), 200);
    // Maya sees each sample buyer's code and can hand everything out.
    v = await view();
    for (const m of v.members.filter((m: any) => m.userId !== "demo-maya")) {
      assert.match(m.demoCode, /^\d{6}$/);
      assert.equal(
        (
          await call(
            `/orders/${id}/collect`,
            "POST",
            { code: m.demoCode, userId: m.userId },
            t.maya,
          )
        ).status,
        200,
      );
    }
    assert.equal(await status("completed"), 200);
    v = await view();
    assert.equal(
      v.payouts.releasedCents,
      v.payouts.groceryCents + v.payouts.rewardCents,
    );
  } finally {
    await h.close();
  }
});
