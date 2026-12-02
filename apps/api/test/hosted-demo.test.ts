import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database, execute, rows } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { seed } from "../src/seed.js";
import { createApp } from "../src/app.js";

test("hosted demo: explicit opt-in seeds Maya and Jordan, keeps secure cookies and hides outbox", async () => {
  assert.ok(process.env.TEST_DATABASE_URL?.endsWith("/poold_test"));
  const db = database(process.env.TEST_DATABASE_URL);
  const keys = ["NODE_ENV", "HOSTED_DEMO_ENABLED", "DEMO_ENABLED"] as const;
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  const servers: ReturnType<ReturnType<typeof createApp>["listen"]>[] = [];
  const source = randomUUID();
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
    const saturdayGroups = () =>
      rows(
        db,
        `SELECT id,organizer_id FROM orders WHERE name='Saturday essentials'
       AND status='open' AND organizer_id IN ('demo-jordan','demo-priya') ORDER BY organizer_id`,
      );
    const basket = (orderId: string) =>
      rows(
        db,
        `SELECT name,pack_units,share_units,price_cents FROM order_items WHERE order_id=? ORDER BY name`,
        [orderId],
      );
    const groupsBefore = await saturdayGroups();
    assert.deepEqual(
      groupsBefore.map((g) => g.organizer_id),
      ["demo-jordan", "demo-priya"],
    );
    const [jordanSaturday, priyaSaturday] = groupsBefore;
    const expectedBasket = await basket(priyaSaturday.id);
    assert.equal(expectedBasket.length, 3);
    assert.deepEqual(await basket(jordanSaturday.id), expectedBasket);

    await execute(
      db,
      "DELETE FROM memberships WHERE order_id=? AND user_id='demo-jordan'",
      [jordanSaturday.id],
    );
    await execute(
      db,
      "UPDATE order_items SET name='Legacy Saturday item' WHERE order_id=? ORDER BY name LIMIT 1",
      [jordanSaturday.id],
    );
    await seed(db);
    assert.deepEqual(await saturdayGroups(), groupsBefore);
    assert.deepEqual(await basket(jordanSaturday.id), expectedBasket);
    assert.deepEqual(await basket(priyaSaturday.id), expectedBasket);
    assert.equal(
      (
        await rows(
          db,
          "SELECT user_id FROM memberships WHERE order_id=? AND user_id='demo-jordan'",
          [jordanSaturday.id],
        )
      ).length,
      1,
    );
    const [sampleGroup] = await db.query(
      "SELECT retailer_id,location_id FROM orders WHERE name='Campus pantry run' AND organizer_id='demo-jordan'",
    );
    const group = (sampleGroup as { retailer_id: string; location_id: string }[])[0];
    assert.equal(group.retailer_id, "costco");
    assert.ok(group.location_id);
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
    const mayaGroups = await fetch(base + "/orders?scope=organizing", { headers });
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
    assert.ok(
      jordanGroups.some(
        (group: { name: string }) => group.name === "Roommate restock",
      ),
    );
    const [groups] = await db.query(
      "SELECT name FROM orders WHERE organizer_id LIKE 'demo-%' AND status='open'",
    );
    const names = (groups as { name: string }[]).map((group) => group.name);
    for (const name of [
      "Campus pantry run",
      "Roommate restock",
      "Saturday essentials",
      "Split a box of snack bars",
    ])
      assert.ok(names.includes(name), name);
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
    await execute(db, "DELETE FROM store_offers WHERE source_id=?", [source]);
    await execute(db, "DELETE FROM catalogue_products WHERE source_id=?", [source]);
    await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    await db.end();
  }
});
