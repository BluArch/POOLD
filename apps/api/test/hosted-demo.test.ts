import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, execute, rows } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { refreshSampleGroups, seed } from "../src/seed.js";
import { catalogueReader } from "../src/catalogue.js";
import { createApp } from "../src/app.js";
import { draftFunding } from "@poold/contracts/funding";
import { insertDraft } from "../src/order-model.js";
import { draft } from "./helpers.js";

test("hosted demo: explicit opt-in seeds Maya and Jordan, keeps secure cookies and hides outbox", async () => {
  assert.ok(process.env.TEST_DATABASE_URL?.endsWith("/poold_test"));
  const db = database(process.env.TEST_DATABASE_URL);
  const keys = ["NODE_ENV", "HOSTED_DEMO_ENABLED", "DEMO_ENABLED"] as const;
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  const servers: ReturnType<ReturnType<typeof createApp>["listen"]>[] = [];
  const source = randomUUID();
  const fixtureOrders: string[] = [];
  try {
    await migrate(db);
    process.env.NODE_ENV = "production";
    process.env.DEMO_ENABLED = "true";
    delete process.env.HOSTED_DEMO_ENABLED;
    await assert.rejects(seed(db), /Hosted seeding requires/);
    process.env.HOSTED_DEMO_ENABLED = "true";
    await execute(
      db,
      `INSERT INTO catalogue_sources
      (id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?,'costco',?,'warehouse','costco-online-reference','fixture','fixture')`,
      [source, source],
    );
    for (const name of [
      "Diced tomatoes",
      "Soap",
      "Noodles",
      "Goldfish",
      "Coca-Cola",
      "Granola bars",
    ]) {
      const id = randomUUID();
      await execute(
        db,
        `INSERT INTO catalogue_products
        (id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units)
        VALUES(?,?,?,?, 'Grocery','Pantry','12 units','unit',12)`,
        [id, source, id, name],
      );
      await execute(
        db,
        `INSERT INTO store_offers
        (id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents)
        VALUES(?,?,?,'00000000-0000-4000-8000-000000000256',?,'pack',1200)`,
        [randomUUID(), source, id, id],
      );
    }
    await seed(db);
    const samples = () =>
      rows(
        db,
        `SELECT id,organizer_id,name FROM orders WHERE status='open' AND visibility='public'
       AND published_at IS NULL AND deadline>UTC_TIMESTAMP(3) ORDER BY organizer_id,name`,
      );
    const groupsBefore = await samples();
    assert.deepEqual(
      groupsBefore.map((g) => [g.organizer_id, g.name]),
      [
        ["demo-jordan", "Campus pantry run"],
        ["demo-priya", "Saturday essentials"],
      ],
    );
    const [campus, saturday] = groupsBefore;
    const items = (id: string) =>
      rows(
        db,
        "SELECT name,price_cents AS priceCents,pack_count AS packCount,shares_per_pack AS sharesPerPack FROM order_items WHERE order_id=? ORDER BY name",
        [id],
      );
    for (const group of groupsBefore)
      assert.equal(draftFunding(await items(group.id), 6).additionalCents, 0);

    // User-published copies and drafts may have the exact same name and pickup.
    const legacy = await insertDraft(
      db,
      draft({ name: "Roommate restock" }),
      "demo-jordan",
    );
    const published = await insertDraft(
      db,
      draft({ name: "Roommate restock" }),
      "demo-jordan",
    );
    const userDraft = await insertDraft(
      db,
      draft({ name: "Campus pantry run" }),
      "demo-jordan",
    );
    fixtureOrders.push(legacy, published, userDraft);
    await execute(db, "UPDATE orders SET status='open' WHERE id=?", [legacy]);
    await execute(
      db,
      "UPDATE orders SET status='open',published_at=UTC_TIMESTAMP(3) WHERE id=?",
      [published],
    );
    const expectedBasket = await items(saturday.id);
    assert.equal(expectedBasket.length, 3);
    await execute(
      db,
      "UPDATE order_items SET name='Legacy Saturday item' WHERE order_id=? ORDER BY name LIMIT 1",
      [saturday.id],
    );
    await execute(
      db,
      "DELETE FROM memberships WHERE order_id=? AND user_id='demo-priya'",
      [saturday.id],
    );
    await seed(db);
    assert.deepEqual(await samples(), groupsBefore);
    assert.deepEqual(await items(saturday.id), expectedBasket);
    const visibility = (id: string) =>
      rows(db, "SELECT visibility,status FROM orders WHERE id=?", [id]);
    assert.deepEqual(await visibility(legacy), [
      { visibility: "private", status: "open" },
    ]);
    assert.deepEqual(await visibility(published), [
      { visibility: "public", status: "open" },
    ]);
    assert.deepEqual(await visibility(userDraft), [
      { visibility: "public", status: "draft" },
    ]);
    assert.equal(
      (
        await rows(
          db,
          "SELECT user_id FROM memberships WHERE order_id=? AND user_id='demo-priya'",
          [saturday.id],
        )
      ).length,
      1,
    );
    const options = {
      production: true,
      otpSecret: "f".repeat(64),
      sendMail: async () => {},
    };
    const server = createApp(db, options).listen(0);
    servers.push(server);
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api`;
    assert.equal(
      (await (await fetch(base + "/session")).json()).demoEnabled,
      true,
    );
    const login = await fetch(base + "/auth/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "demo-maya", native: true }),
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie")!, /; Secure/);
    assert.match(login.headers.get("set-cookie")!, /; HttpOnly/);
    const body = await login.json();
    assert.equal(body.user.name, "Maya R.");
    const headers = { Authorization: `Bearer ${body.token}` };
    assert.equal(
      (await (await fetch(base + "/session", { headers })).json()).user.id,
      "demo-maya",
    );
    assert.equal((await fetch(base + "/orders", { headers })).status, 200);
    const mayaGroups = await fetch(base + "/orders?scope=organizing", {
      headers,
    });
    assert.equal(mayaGroups.status, 200);
    assert.deepEqual(await mayaGroups.json(), []);
    const jordanLogin = await fetch(base + "/auth/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "demo-jordan", native: true }),
    });
    assert.equal(jordanLogin.status, 200);
    const jordan = await jordanLogin.json();
    assert.equal(jordan.user.name, "Jordan L.");
    const jordanHeaders = { Authorization: `Bearer ${jordan.token}` };
    const jordanGroups = await (
      await fetch(base + "/orders?scope=organizing", {
        headers: jordanHeaders,
      })
    ).json();
    assert.ok(jordanGroups.some((g: { id: string }) => g.id === campus.id));
    const orderUrl = base + "/orders/" + campus.id;
    const simulate = (endpoint: string, body: object) =>
      fetch(orderUrl + endpoint, {
        method: "POST",
        headers: { ...jordanHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const status = async () =>
      (
        await fetch(orderUrl + "/payment-status", { headers: jordanHeaders })
      ).json();
    assert.equal((await status()).viable, false);
    const added = await simulate("/demo-buyers", {});
    assert.equal(added.status, 200, await added.text());
    const funded = await status();
    assert.equal(funded.viable, true);
    assert.deepEqual(funded.warnings, []);
    const closed = await simulate("/demo-payment-approvals", {
      agreed: true,
      closeNow: true,
    });
    assert.equal(closed.status, 200, await closed.text());
    assert.equal((await status()).status, "funded");
    const restoreMissing = () =>
      refreshSampleGroups(db, catalogueReader(db), "missing");
    await Promise.all([restoreMissing(), restoreMissing()]);
    const next = await samples();
    assert.equal(next.length, 2);
    assert.equal(next[0].organizer_id, "demo-jordan");
    assert.notEqual(next[0].id, campus.id);
    assert.equal(next[1].id, saturday.id);
    assert.equal((await status()).status, "funded");
    await refreshSampleGroups(
      db,
      async () => {
        throw new Error(
          "Healthy public samples should not need a catalogue refresh.",
        );
      },
      "missing",
    );
    const quoteId = randomUUID();
    await execute(
      db,
      `INSERT INTO authorization_quotes
      (id,order_id,member_id,order_revision,policy_version,basket,grocery_cents,estimated_fee_cents,
       estimated_tax_cents,maximum_fee_cents,maximum_total_cents,status)
      SELECT ?,?,'demo-maya',1,version,JSON_ARRAY(),100,0,0,0,100,'released' FROM fee_policies LIMIT 1`,
      [quoteId, saturday.id],
    );
    await seed(db);
    const refreshed = await samples();
    assert.equal(refreshed.length, 2);
    assert.equal(refreshed[0].id, next[0].id);
    assert.notEqual(refreshed[1].id, saturday.id);
    assert.deepEqual(await visibility(saturday.id), [
      { visibility: "private", status: "open" },
    ]);
    assert.equal(
      (
        await rows(db, "SELECT id FROM authorization_quotes WHERE id=?", [
          quoteId,
        ])
      ).length,
      1,
    );
    assert.equal((await fetch(base + "/dev/outbox")).status, 404);
    const other = await fetch(base + "/auth/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "demo-alex" }),
    });
    assert.equal(other.status, 400);
    delete process.env.HOSTED_DEMO_ENABLED;
    const disabled = createApp(db, { ...options, demo: true }).listen(0);
    servers.push(disabled);
    const disabledAddress = disabled.address();
    assert.ok(disabledAddress && typeof disabledAddress !== "string");
    const state = await (
      await fetch(`http://127.0.0.1:${disabledAddress.port}/api/session`, {
        headers,
      })
    ).json();
    assert.equal(state.demoEnabled, false);
    assert.equal(state.user, null);
  } finally {
    for (const server of servers)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    for (const id of fixtureOrders)
      await execute(db, "DELETE FROM orders WHERE id=?", [id]);
    await execute(db, "DELETE FROM store_offers WHERE source_id=?", [source]);
    await execute(db, "DELETE FROM catalogue_products WHERE source_id=?", [
      source,
    ]);
    await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    await db.end();
  }
});
