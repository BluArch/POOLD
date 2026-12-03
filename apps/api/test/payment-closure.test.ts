import test from "node:test";
import assert from "node:assert/strict";
import { setup, draft } from "./helpers.js";
import { execute, first, rows } from "../src/db.js";
import { runJobs } from "../src/jobs.js";
import { runPaymentReconciliation } from "../src/payments/reconcile.js";
import { basketSnapshot } from "../src/payments/baskets.js";
async function group(h: Awaited<ReturnType<typeof setup>>) {
  const input = draft();
  input.items[0].priceCents = 50000;
  const oid = await h.create(input);
  await h.publish(oid);
  await h.claim(oid, h.tokens.maya, 1);
  await h.claim(oid, h.tokens.jordan, 2);
  await h.claim(oid, h.tokens.alex, 2);
  return oid;
}
test("an underfunded group cancels at its deadline and explains the shortfall to every member once", async () => {
  const h = await setup();
  try {
    const input = draft();
    input.items[0].priceCents = 2332;
    input.items[0].sharesPerPack = 2;
    const { jordan, maya } = h.tokens;
    const id = await h.create(input, jordan);
    await h.publish(id, jordan);
    await h.claim(id, jordan);
    await h.claim(id, maya);
    await h.approve(id, maya);
    const cutoff = new Date(Date.parse(input.deadline) + 1);
    await runJobs(h.db, new Date(Date.parse(input.deadline) - 1));
    assert.equal(
      (await h.call(`/orders/${id}`, "GET", undefined, jordan)).body.order
        .status,
      "open",
    );
    await Promise.all([runJobs(h.db, cutoff), runJobs(h.db, cutoff)]);
    await runJobs(h.db, cutoff);

    const { body: view } = await h.call(
      `/orders/${id}`,
      "GET",
      undefined,
      jordan,
    );
    assert.equal(view.order.status, "cancelled");
    assert.equal(view.paymentFundingStatus, "cancelled");
    assert.match(
      view.deadlineCancellationReason,
      /\$11\.66 in groceries by the deadline/,
    );
    assert.match(
      view.deadlineCancellationReason,
      /\$49\.72 short.*Nobody was charged/,
    );
    const buyer = await h.call(`/orders/${id}`, "GET", undefined, maya);
    assert.equal(
      buyer.body.deadlineCancellationReason,
      view.deadlineCancellationReason,
    );
    for (const token of [jordan, maya]) {
      const updates = (await h.call("/notifications", "GET", undefined, token))
        .body;
      assert.equal(
        updates.filter(
          (n: { orderId: string; message: string }) =>
            n.orderId === id &&
            n.message ===
              `${input.name} was cancelled. ${view.deadlineCancellationReason}`,
        ).length,
        1,
      );
    }
    const conflictingUpdates = await rows(
      h.db,
      "SELECT id FROM notifications WHERE order_id=? AND event_key IN (?,?,?,?)",
      [
        id,
        `deadline-close:${id}`,
        `payment-cancel:${id}`,
        `approval-needed:${id}`,
        `scheduled-close:${id}`,
      ],
    );
    assert.deepEqual(conflictingUpdates, []);
    assert.equal(view.payouts.groceryCents, 1166);
    assert.equal(view.payouts.fundingShortfallCents, 4972);
    assert.equal(view.payouts.collectedCents, 0);
    const payment = await h.call(
      `/orders/${id}/payment-status`,
      "GET",
      undefined,
      maya,
    );
    assert.equal(payment.body.status, "cancelled");
    assert.deepEqual(payment.body.issues, [view.deadlineCancellationReason]);
    assert.deepEqual(
      await rows(
        h.db,
        "SELECT id FROM payment_approvals WHERE order_id=? AND status='approved'",
        [id],
      ),
      [],
    );
    assert.deepEqual(
      await rows(
        h.db,
        "SELECT operation_key FROM funding_operations WHERE order_id=?",
        [id],
      ),
      [],
    );
    assert.equal(payment.body.viable, false);
    assert.deepEqual(payment.body.instructions, []);
    const start = await h.call(
      `/orders/${id}/status`,
      "POST",
      { status: "shopping" },
      jordan,
    );
    assert.equal(start.body.error.code, "INVALID_TRANSITION");
  } finally {
    await h.close();
  }
});

test("closing from the organizer screen after the deadline also cancels zero buyer demand", async () => {
  const h = await setup();
  try {
    const id = await h.create();
    await h.publish(id);
    await h.claim(id, h.tokens.maya);
    await execute(
      h.db,
      "UPDATE orders SET deadline=UTC_TIMESTAMP(3) WHERE id=?",
      [id],
    );
    const response = await h.call(
      `/orders/${id}/status`,
      "POST",
      { status: "locked" },
      h.tokens.maya,
    );
    assert.equal(response.status, 200);
    const view = (
      await h.call(`/orders/${id}`, "GET", undefined, h.tokens.maya)
    ).body;
    assert.equal(view.order.status, "cancelled");
    assert.match(
      view.deadlineCancellationReason,
      /\$0\.00.*Nobody was charged/,
    );
    assert.deepEqual(
      await rows(
        h.db,
        "SELECT id FROM notifications WHERE order_id=? AND event_key=?",
        [id, `status:${id}:locked`],
      ),
      [],
    );
  } finally {
    await h.close();
  }
});

test("unfunded deadlines and older unpaid locked runs are not recorded as organizer no-shows when the worker is late", async () => {
  const h = await setup();
  try {
    const input = draft();
    const open = await h.create(input);
    const locked = await h.create(input);
    for (const id of [open, locked]) {
      await h.publish(id);
      await h.claim(id, h.tokens.maya);
      await h.claim(id, h.tokens.jordan);
    }
    const snapshot = await basketSnapshot(h.db, locked);
    await execute(h.db, "UPDATE orders SET status='locked' WHERE id=?", [
      locked,
    ]);
    await execute(
      h.db,
      `INSERT INTO funding_batches(order_id,provider,status,snapshot,retry_until,takeover_until)
      VALUES(?,'demo','approval_needed',?,UTC_TIMESTAMP(),UTC_TIMESTAMP())`,
      [locked, JSON.stringify(snapshot)],
    );
    await runJobs(h.db, new Date(Date.parse(input.pickupEnd) + 25 * 3600000));
    for (const id of [open, locked]) {
      const view = (
        await h.call(`/orders/${id}`, "GET", undefined, h.tokens.jordan)
      ).body;
      assert.equal(view.order.status, "cancelled");
      assert.match(
        view.deadlineCancellationReason,
        /short of covering the organizer reward/,
      );
      assert.deepEqual(
        await rows(h.db, "SELECT id FROM no_shows WHERE order_id=?", [id]),
        [],
      );
    }
  } finally {
    await h.close();
  }
});

test("approval is exact, every saved edit revokes it, and open groups never charge or close early", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await h.approve(oid, h.tokens.jordan);
    await h.approve(oid, h.tokens.alex);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/payment-status`,
          "GET",
          undefined,
          h.tokens.jordan,
        )
      ).body.approval,
      "approved",
    );
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/status`,
          "POST",
          { status: "locked" },
          h.tokens.maya,
        )
      ).body.error.code,
      "BEFORE_APPROVED_CUTOFF",
    );
    await runPaymentReconciliation(h.db, false);
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT id FROM funding_instructions WHERE order_id=?",
          [oid],
        )
      ).length,
      0,
    );
    await h.claim(oid, h.tokens.jordan, 2);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/payment-status`,
          "GET",
          undefined,
          h.tokens.jordan,
        )
      ).body.approval,
      "changes_need_approval",
    );
    const v = (await h.call(`/orders/${oid}`, "GET", undefined, h.tokens.maya))
      .body;
    await runJobs(h.db, new Date(Date.parse(v.order.deadline) + 1));
    assert.equal(
      (
        await first(
          h.db,
          "SELECT status FROM funding_batches WHERE order_id=?",
          [oid],
        )
      ).status,
      "approval_needed",
    );
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT id FROM funding_instructions WHERE order_id=?",
          [oid],
        )
      ).length,
      0,
    );
  } finally {
    await h.close();
  }
});
test("closure charges once, funds groceries before shopping and retains the frozen completion reward", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await h.closeFunding(oid);
    const b = await first(
      h.db,
      "SELECT * FROM funding_batches WHERE order_id=?",
      [oid],
    );
    assert.equal(b.status, "funded");
    assert.equal(b.grocery_cents, 40000);
    assert.equal(b.reward_cents, 5000);
    const payments = await rows(
      h.db,
      "SELECT * FROM funding_instructions WHERE order_id=?",
      [oid],
    );
    assert.equal(payments.length, 2);
    assert.ok(payments.every((p) => p.status === "paid"));
    assert.equal(
      (
        await rows(h.db, "SELECT * FROM funding_payouts WHERE order_id=?", [
          oid,
        ])
      ).length,
      1,
    );
    await runPaymentReconciliation(h.db, false);
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT * FROM funding_instructions WHERE order_id=?",
          [oid],
        )
      ).length,
      2,
    );
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/status`,
          "POST",
          { status: "shopping" },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    const item = (
      await h.call(`/orders/${oid}`, "GET", undefined, h.tokens.maya)
    ).body.items[0];
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/items/${item.id}`,
          "PATCH",
          { priceCents: 60000 },
          h.tokens.maya,
        )
      ).body.error.code,
      "SUPPLEMENT_APPROVAL_REQUIRED",
    );
    await h.call(
      `/orders/${oid}/items/${item.id}`,
      "PATCH",
      { priceCents: 45000 },
      h.tokens.maya,
    );
    await runPaymentReconciliation(h.db, false);
    assert.equal(
      (
        await first(
          h.db,
          "SELECT reward_cents FROM funding_batches WHERE order_id=?",
          [oid],
        )
      ).reward_cents,
      5000,
    );
    assert.ok(
      (
        await first(
          h.db,
          "SELECT SUM(refunded_cents) AS n FROM funding_instructions WHERE order_id=?",
          [oid],
        )
      ).n > 0,
    );
  } finally {
    await h.close();
  }
});
test("failed buyer can retry, then all members are notified and another buyer voluntarily takes shares", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='declined' WHERE user_id='demo-alex'",
    );
    await h.closeFunding(oid);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/status`,
          "POST",
          { status: "shopping" },
          h.tokens.maya,
        )
      ).body.error.code,
      "SHOPPING_NOT_FUNDED",
    );
    const batch = await first(
      h.db,
      "SELECT * FROM funding_batches WHERE order_id=?",
      [oid],
    );
    await runPaymentReconciliation(h.db, false, {
      now: new Date(new Date(batch.retry_until).getTime() + 1),
    });
    const notices = await rows(
      h.db,
      "SELECT user_id FROM notifications WHERE order_id=? AND event_key=?",
      [oid, `takeover-open:${oid}`],
    );
    assert.deepEqual(notices.map((n) => n.user_id).sort(), [
      "demo-alex",
      "demo-jordan",
      "demo-maya",
    ]);
    const offers = (
      await h.call(
        `/orders/${oid}/payment-status`,
        "GET",
        undefined,
        h.tokens.jordan,
      )
    ).body.offers;
    assert.equal(offers.length, 1);
    const before = await first(
      h.db,
      "SELECT total_cents FROM funding_instructions WHERE order_id=? AND member_id='demo-jordan' AND purpose='initial'",
      [oid],
    );
    const q = (
      await h.call(
        `/orders/${oid}/takeover-quote`,
        "POST",
        { offerId: offers[0].id, quantity: 2 },
        h.tokens.jordan,
      )
    ).body;
    const claim = () =>
      h.call(
        `/orders/${oid}/takeover-claim`,
        "POST",
        {
          offerId: offers[0].id,
          quantity: 2,
          fingerprint: q.fingerprint,
          amountCents: q.amountCents,
          agreed: true,
        },
        h.tokens.jordan,
      );
    assert.equal((await claim()).status, 200);
    assert.equal((await claim()).status, 409);
    const after = await first(
      h.db,
      "SELECT total_cents FROM funding_instructions WHERE order_id=? AND member_id='demo-jordan' AND purpose='initial'",
      [oid],
    );
    assert.equal(after.total_cents, before.total_cents);
    assert.equal(
      (
        await first(
          h.db,
          "SELECT status FROM funding_batches WHERE order_id=?",
          [oid],
        )
      ).status,
      "funded",
    );
    assert.equal(
      (
        await first(
          h.db,
          "SELECT SUM(total_cents-refunded_cents) AS n FROM funding_instructions WHERE order_id=? AND member_id='demo-alex' AND status='paid'",
          [oid],
        )
      ).n,
      null,
    );
  } finally {
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-alex'",
    );
    await h.close();
  }
});
test("organizer can cancel during recovery; successful payments are refunded once", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='funds' WHERE user_id='demo-alex'",
    );
    await h.closeFunding(oid);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/status`,
          "POST",
          { status: "cancelled" },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    await runPaymentReconciliation(h.db, false);
    const list = await rows(
      h.db,
      "SELECT * FROM funding_instructions WHERE order_id=?",
      [oid],
    );
    assert.ok(
      list.every(
        (i) => i.status === "superseded" || i.refunded_cents === i.total_cents,
      ),
    );
    const count = (
      await rows(
        h.db,
        "SELECT * FROM funding_operations WHERE order_id=? AND kind='refund'",
        [oid],
      )
    ).length;
    await runPaymentReconciliation(h.db, false);
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT * FROM funding_operations WHERE order_id=? AND kind='refund'",
          [oid],
        )
      ).length,
      count,
    );
  } finally {
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-alex'",
    );
    await h.close();
  }
});
test("buyer explicitly retries a corrected card without automatic extra charges or takeover", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='declined' WHERE user_id='demo-alex'",
    );
    await h.closeFunding(oid);
    await h.call(
      "/payment-method",
      "PUT",
      { brand: "Visa", last4: "4242", outcome: "ok" },
      h.tokens.alex,
    );
    const retry = (
      await h.call(
        `/orders/${oid}/payment-status`,
        "GET",
        undefined,
        h.tokens.alex,
      )
    ).body.retry;
    assert.ok(retry);
    const response = await h.call(
      `/orders/${oid}/payment-retry`,
      "POST",
      {
        fingerprint: retry.fingerprint,
        amountCents: retry.amountCents,
        agreed: true,
      },
      h.tokens.alex,
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "funded");
    assert.equal(
      (await rows(h.db, "SELECT * FROM funding_shares WHERE order_id=?", [oid]))
        .length,
      0,
    );
  } finally {
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-alex'",
    );
    await h.close();
  }
});
test("organizer takeover excludes own groceries, requires confirmation of revised reward and cannot force underfunded shopping", async () => {
  const h = await setup();
  try {
    const input = draft();
    input.items[0].priceCents = 100000;
    const oid = await h.create(input);
    await h.publish(oid);
    await h.claim(oid, h.tokens.maya, 1);
    await h.claim(oid, h.tokens.jordan, 3);
    await h.claim(oid, h.tokens.alex, 1);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='funds' WHERE user_id='demo-alex'",
    );
    await h.closeFunding(oid);
    const b = await first(
      h.db,
      "SELECT * FROM funding_batches WHERE order_id=?",
      [oid],
    );
    await runPaymentReconciliation(h.db, false, {
      now: new Date(new Date(b.retry_until).getTime() + 1),
    });
    const offer = (
      await h.call(
        `/orders/${oid}/payment-status`,
        "GET",
        undefined,
        h.tokens.maya,
      )
    ).body.offers[0];
    const q = (
      await h.call(
        `/orders/${oid}/takeover-quote`,
        "POST",
        { offerId: offer.id, quantity: 1 },
        h.tokens.maya,
      )
    ).body;
    assert.equal(q.organizerOwned, true);
    assert.equal(q.amountCents, 20000);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/takeover-claim`,
          "POST",
          {
            offerId: offer.id,
            quantity: 1,
            fingerprint: q.fingerprint,
            amountCents: q.amountCents,
            agreed: true,
          },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    const state = (
      await h.call(
        `/orders/${oid}/payment-status`,
        "GET",
        undefined,
        h.tokens.maya,
      )
    ).body;
    assert.equal(state.organizer.groceryCents, 60000);
    assert.equal(state.organizer.rewardCents, 6000);
    assert.equal(state.organizer.confirmationNeeded, true);
    assert.notEqual(state.status, "funded");
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/funding-confirm`,
          "POST",
          { ...state.organizer, agreed: true },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await first(
          h.db,
          "SELECT status FROM funding_batches WHERE order_id=?",
          [oid],
        )
      ).status,
      "funded",
    );
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT * FROM funding_instructions WHERE order_id=? AND member_id='demo-maya'",
          [oid],
        )
      ).length,
      0,
    );
  } finally {
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-alex'",
    );
    await h.close();
  }
});
test("higher store prices require separate explicit approvals and extra funding before buying", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await h.closeFunding(oid);
    await h.call(
      `/orders/${oid}/status`,
      "POST",
      { status: "shopping" },
      h.tokens.maya,
    );
    const item = (
      await h.call(`/orders/${oid}`, "GET", undefined, h.tokens.maya)
    ).body.items[0];
    const proposal = await h.call(
      `/orders/${oid}/supplement-propose`,
      "POST",
      { itemId: item.id, priceCents: 60000 },
      h.tokens.maya,
    );
    assert.equal(proposal.status, 200);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/items/${item.id}`,
          "PATCH",
          { bought: true },
          h.tokens.maya,
        )
      ).body.error.code,
      "SUPPLEMENT_NOT_FUNDED",
    );
    for (const auth of [h.tokens.jordan, h.tokens.alex]) {
      const q = (
        await h.call(`/orders/${oid}/payment-status`, "GET", undefined, auth)
      ).body.supplements[0];
      assert.ok(q);
      assert.equal(
        (
          await h.call(
            `/orders/${oid}/supplement-approve`,
            "POST",
            {
              supplementId: q.id,
              fingerprint: q.fingerprint,
              amountCents: q.amountCents,
              agreed: true,
            },
            auth,
          )
        ).status,
        200,
      );
    }
    assert.equal(
      (
        await first(h.db, "SELECT price_cents FROM order_items WHERE id=?", [
          item.id,
        ])
      ).price_cents,
      60000,
    );
    assert.equal(
      (
        await first(
          h.db,
          "SELECT reward_cents FROM funding_batches WHERE order_id=?",
          [oid],
        )
      ).reward_cents,
      5000,
    );
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/items/${item.id}`,
          "PATCH",
          { bought: true },
          h.tokens.maya,
        )
      ).status,
      200,
    );
  } finally {
    await h.close();
  }
});
test("canceling after grocery bank payout records the advance and never spends other groups funds to reverse it", async () => {
  const h = await setup();
  try {
    const oid = await group(h);
    await h.closeFunding(oid);
    assert.equal(
      (
        await h.call(
          `/orders/${oid}/status`,
          "POST",
          { status: "cancelled" },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    const recovery = await first(
      h.db,
      "SELECT * FROM funding_advance_recoveries WHERE order_id=?",
      [oid],
    );
    assert.equal(recovery.amount_cents, 40000);
    assert.equal(recovery.status, "due");
    const nextRun = await group(h);
    const close = await h.call(
      `/orders/${nextRun}/demo-payment-approvals`,
      "POST",
      { agreed: true, closeNow: true },
      h.tokens.maya,
    );
    assert.equal(close.status, 200, JSON.stringify(close.body));
    assert.equal(
      (
        await first(
          h.db,
          "SELECT status FROM funding_batches WHERE order_id=?",
          [nextRun],
        )
      ).status,
      "approval_needed",
    );
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT id FROM funding_instructions WHERE order_id=?",
          [nextRun],
        )
      ).length,
      0,
    );
    const nextStatus = async (token = h.tokens.maya) =>
      (
        await h.call(
          `/orders/${nextRun}/payment-status`,
          "GET",
          undefined,
          token,
        )
      ).body;
    assert.deepEqual((await nextStatus()).organizer.outstandingAdvances, [
      {
        orderId: oid,
        name: "Test pantry run",
        remainingCents: 40000,
        canSimulateReturn: true,
      },
    ]);
    assert.equal((await nextStatus(h.tokens.jordan)).organizer, null);
    const returnAdvance = (token = h.tokens.maya) =>
      h.call(`/orders/${oid}/demo-return-advance`, "POST", {}, token);
    assert.equal((await returnAdvance(h.tokens.jordan)).status, 403);
    await execute(
      h.db,
      "UPDATE funding_batches SET provider='stripe_test' WHERE order_id=?",
      [oid],
    );
    assert.equal(
      (await nextStatus()).organizer.outstandingAdvances[0].canSimulateReturn,
      false,
    );
    assert.equal((await returnAdvance()).status, 403);
    await execute(
      h.db,
      "UPDATE funding_batches SET provider='demo' WHERE order_id=?",
      [oid],
    );
    assert.equal((await returnAdvance()).status, 200);
    assert.equal((await returnAdvance()).status, 200);
    const funded = await nextStatus();
    assert.deepEqual(funded.organizer.outstandingAdvances, []);
    assert.equal(
      (
        await rows(h.db, "SELECT id FROM journal_entries WHERE event_key=?", [
          `demo-advance-return:${oid}`,
        ])
      ).length,
      1,
    );
    assert.equal(funded.status, "funded");
    assert.deepEqual(
      await first(
        h.db,
        "SELECT recovered_cents,status FROM funding_advance_recoveries WHERE order_id=?",
        [oid],
      ),
      { recovered_cents: 40000, status: "recovered" },
    );
    assert.equal(
      (
        await h.call(
          `/orders/${nextRun}/status`,
          "POST",
          { status: "shopping" },
          h.tokens.maya,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await rows(
          h.db,
          "SELECT * FROM funding_operations WHERE order_id=? AND kind='reversal'",
          [oid],
        )
      ).length,
      0,
    );
  } finally {
    await h.close();
  }
});
test("out-of-order failed takeover release preserves the exact original component cents", async () => {
  const h = await setup();
  try {
    const input = draft();
    input.items[0].priceCents = 50001;
    const oid = await h.create(input);
    await h.publish(oid);
    await h.claim(oid, h.tokens.maya, 1);
    await h.claim(oid, h.tokens.jordan, 2);
    await h.claim(oid, h.tokens.alex, 2);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='declined' WHERE user_id='demo-alex'",
    );
    await h.closeFunding(oid);
    const b = await first(
      h.db,
      "SELECT * FROM funding_batches WHERE order_id=?",
      [oid],
    );
    await runPaymentReconciliation(h.db, false, {
      now: new Date(new Date(b.retry_until).getTime() + 1),
    });
    const offer = (
      await h.call(
        `/orders/${oid}/payment-status`,
        "GET",
        undefined,
        h.tokens.jordan,
      )
    ).body.offers[0];
    const claim = async (auth: string) => {
      const q = (
        await h.call(
          `/orders/${oid}/takeover-quote`,
          "POST",
          { offerId: offer.id, quantity: 1 },
          auth,
        )
      ).body;
      const r = await h.call(
        `/orders/${oid}/takeover-claim`,
        "POST",
        {
          offerId: offer.id,
          quantity: 1,
          fingerprint: q.fingerprint,
          amountCents: q.amountCents,
          agreed: true,
        },
        auth,
      );
      assert.equal(r.status, 200);
      return q;
    };
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='declined' WHERE user_id='demo-jordan'",
    );
    const failedQuote = await claim(h.tokens.jordan);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-alex'",
    );
    await claim(h.tokens.alex);
    await execute(
      h.db,
      "UPDATE funding_instructions SET attempts=3 WHERE order_id=? AND purpose='takeover' AND status='failed'",
      [oid],
    );
    await runPaymentReconciliation(h.db, false);
    const restored = (
      await h.call(
        `/orders/${oid}/takeover-quote`,
        "POST",
        { offerId: offer.id, quantity: 1 },
        h.tokens.jordan,
      )
    ).body;
    assert.equal(restored.groceryCents, failedQuote.groceryCents);
    assert.equal(restored.amountCents, failedQuote.amountCents);
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id='demo-jordan'",
    );
    await claim(h.tokens.jordan);
    const paid = await first(
      h.db,
      "SELECT SUM(grocery_cents) AS n FROM funding_instructions WHERE order_id=? AND status='paid'",
      [oid],
    );
    assert.equal(Number(paid.n), 40001);
  } finally {
    await execute(
      h.db,
      "UPDATE payment_methods SET outcome='ok' WHERE user_id IN('demo-alex','demo-jordan')",
    );
    await h.close();
  }
});
