import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { organizerClaimFunding } from "@poold/contracts/funding";
import { database, execute, first, rows } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { catalogueReader, packPrice } from "../src/catalogue.js";
import { catalogueSampleItem, seed } from "../src/seed.js";

test("demo sample items prefer eligible products in the configured database and omit missing catalogue entries", async () => {
  assert.ok(process.env.TEST_DATABASE_URL?.endsWith("/poold_test"));
  const db = database(process.env.TEST_DATABASE_URL);
  const source = randomUUID();
  const product = randomUUID();
  const offer = randomUUID();
  const branch = "00000000-0000-4000-8000-000000000256";
  const read = catalogueReader(db);
  try {
    await migrate(db);
    await execute(
      db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?, 'costco', ?, 'warehouse', 'test fixture', 'seed test', 'test only')`,
      [source, source],
    );
    await execute(
      db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units,unit_detail)
      VALUES(?,?, 'seed-test-kd', 'Kraft Dinner Original', 'Grocery', 'Pantry', '24 boxes', 'box', 24, '200 g each')`,
      [product, source],
    );
    await execute(
      db,
      `INSERT INTO store_offers(id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents,tax_included,orderable,availability,observed_at)
      VALUES(?,?,?,?,?,'pack',3000,TRUE,TRUE,'available',UTC_TIMESTAMP(3))`,
      [offer, source, product, branch, source],
    );

    const fromDatabase = await catalogueSampleItem(read, branch, "Kraft Dinner Original", 4);
    assert.ok(fromDatabase);
    assert.equal(fromDatabase.name, "Kraft Dinner Original");
    assert.equal(fromDatabase.offerId, offer);
    assert.ok(fromDatabase.offerId);
    const selectedOffer = await first(
      db,
      `SELECT o.price_cents,o.price_basis,o.revision,p.pack_units,p.unit
      FROM store_offers o JOIN catalogue_products p ON p.id=o.product_id
      WHERE o.id=?`,
      [fromDatabase.offerId],
    );
    assert.ok(selectedOffer);
    assert.equal(
      fromDatabase.priceCents,
      packPrice(
        Number(selectedOffer.price_cents),
        selectedOffer.price_basis,
        Number(selectedOffer.pack_units),
        selectedOffer.unit,
      ),
    );
    assert.equal(fromDatabase.offerRevision, Number(selectedOffer.revision));

    assert.equal(await catalogueSampleItem(read, branch, randomUUID(), 4), undefined);
  } finally {
    await execute(db, "DELETE FROM store_offers WHERE id=?", [offer]);
    await execute(db, "DELETE FROM catalogue_products WHERE id=?", [product]);
    await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    await db.end();
  }
});

test("seeding expands an underfunded active sample in place and preserves buyer claims and requests", async () => {
  assert.ok(process.env.TEST_DATABASE_URL?.endsWith("/poold_test"));
  const db = database(process.env.TEST_DATABASE_URL);
  const source = randomUUID();
  const product = randomUUID();
  const offer = randomUUID();
  const requestId = randomUUID();
  const branch = "00000000-0000-4000-8000-000000000256";
  const previousNodeEnv = process.env.NODE_ENV;
  let groupId: string | undefined;
  let changedItemId: string | undefined;
  let changedItemName: string | undefined;
  let addedMaya = false;
  let migrated = false;
  try {
    process.env.NODE_ENV = "test";
    await migrate(db);
    migrated = true;
    await execute(
      db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?, 'costco', ?, 'warehouse', 'test fixture', 'seed refresh test', 'test only')`,
      [source, source],
    );
    await execute(
      db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units,unit_detail)
      VALUES(?,?, 'seed-refresh-kd', 'Kraft Dinner Original', 'Grocery', 'Pantry', '24 boxes', 'box', 24, '200 g each')`,
      [product, source],
    );
    await execute(
      db,
      `INSERT INTO store_offers(id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents,tax_included,orderable,availability,observed_at)
      VALUES(?,?,?,?,?,'pack',3000,TRUE,TRUE,'available',UTC_TIMESTAMP(3))`,
      [offer, source, product, branch, source],
    );
    await seed(db);
    const group = await first(
      db,
      "SELECT id,revision FROM orders WHERE name='Campus pantry run' AND organizer_id='demo-jordan' AND status='open' AND deadline>UTC_TIMESTAMP(3) ORDER BY created_at DESC LIMIT 1",
    );
    assert.ok(group);
    groupId = group.id;
    const financialHistory = await first(
      db,
      `SELECT 1 AS active WHERE
      EXISTS(SELECT 1 FROM funding_batches WHERE order_id=?) OR
      EXISTS(SELECT 1 FROM payments WHERE order_id=?) OR
      EXISTS(SELECT 1 FROM authorization_quotes WHERE order_id=?)`,
      [groupId, groupId, groupId],
    );
    assert.equal(financialHistory, undefined);
    await execute(
      db,
      `UPDATE orders SET status='open',
      deadline=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 36 HOUR),
      purchase_at=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 38 HOUR),
      pickup_at=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 40 HOUR),
      pickup_end=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 42 HOUR)
      WHERE id=?`,
      [groupId],
    );
    const beforeRefresh = await rows(db, "SELECT id FROM order_items WHERE order_id=?", [groupId]);
    await execute(db, "UPDATE order_items SET pack_count=1 WHERE order_id=?", [groupId]);
    const oldItem = await first(
      db,
      "SELECT id,name FROM order_items WHERE order_id=? AND offer_id=?",
      [groupId, offer],
    );
    assert.ok(oldItem);
    changedItemId = oldItem.id;
    changedItemName = oldItem.name;
    await execute(
      db,
      "UPDATE order_items SET name='Legacy sample item' WHERE id=?",
      [changedItemId],
    );
    const member = await first(
      db,
      "SELECT user_id FROM memberships WHERE order_id=? AND user_id='demo-maya'",
      [groupId],
    );
    if (!member) {
      await execute(
        db,
        "INSERT INTO memberships(order_id,user_id) VALUES(?,'demo-maya')",
        [groupId],
      );
      addedMaya = true;
    }
    await execute(
      db,
      `INSERT INTO share_claims(item_id,user_id,quantity)
      VALUES(?,'demo-maya',1) ON DUPLICATE KEY UPDATE quantity=1`,
      [changedItemId],
    );
    await execute(db, `INSERT INTO share_claims(item_id,user_id,quantity)
      SELECT id,'demo-jordan',shares_per_pack-1 FROM order_items WHERE id=? AND shares_per_pack>1`,
      [changedItemId]);
    await execute(
      db,
      `INSERT INTO product_requests(id,creator_id,name,normalized_name,note,order_id)
      VALUES(?,'demo-maya','Seed refresh request',?,'',?)`,
      [requestId, `seed-refresh-${requestId}`, groupId],
    );

    await seed(db);

    const refreshed = await rows(
      db,
      `SELECT i.id,i.name,i.offer_id,i.price_cents AS priceCents,i.pack_count AS packCount,
       i.shares_per_pack AS sharesPerPack,COALESCE(s.quantity,0) AS mine
       FROM order_items i LEFT JOIN share_claims s ON s.item_id=i.id AND s.user_id='demo-jordan'
       WHERE i.order_id=?`,
      [groupId],
    );
    assert.equal(refreshed.length, beforeRefresh.length);
    assert.ok(refreshed.some((item) => item.offer_id === offer));
    assert.ok(refreshed.some((item) => item.id === changedItemId && item.name === "Legacy sample item"));
    assert.equal(organizerClaimFunding(refreshed.map(i => ({...i, selected:i.mine})), 6).additionalCents, 0);
    await seed(db);
    assert.equal(
      Number((await first(db, "SELECT revision FROM orders WHERE id=?", [groupId])).revision),
      Number(group.revision) + 1,
    );
    assert.ok(
      await first(
        db,
        "SELECT user_id FROM memberships WHERE order_id=? AND user_id='demo-maya'",
        [groupId],
      ),
    );
    assert.ok(
      await first(
        db,
        "SELECT id FROM product_requests WHERE order_id=?",
        [groupId],
      ),
    );
    const claims = await rows(
      db,
      `SELECT c.user_id,c.item_id,c.quantity FROM share_claims c JOIN order_items i ON i.id=c.item_id
      WHERE i.order_id=?`,
      [groupId],
    );
    assert.ok(claims.some(c => c.user_id === "demo-maya" && c.item_id === changedItemId && c.quantity === 1));
    assert.ok(claims.some(c => c.user_id === "demo-jordan" && c.item_id === changedItemId && c.quantity > 0));
  } finally {
    try {
      if (migrated) {
        if (groupId) {
          await execute(db, "DELETE FROM product_requests WHERE id=?", [
            requestId,
          ]);
          await execute(
            db,
            "DELETE FROM notifications WHERE order_id=? AND event_key LIKE 'demo-items:%'",
            [groupId],
          );
          if (changedItemId && changedItemName) {
            await execute(db, "DELETE FROM share_claims WHERE item_id=? AND user_id='demo-jordan'", [changedItemId]);
            await execute(
              db,
              "UPDATE order_items SET name=? WHERE id=?",
              [changedItemName, changedItemId],
            );
          }
          if (addedMaya)
            await execute(
              db,
              `DELETE c FROM share_claims c JOIN order_items i ON i.id=c.item_id
              WHERE i.order_id=? AND c.user_id='demo-maya'`,
              [groupId],
            );
          if (addedMaya)
            await execute(
              db,
              "DELETE FROM memberships WHERE order_id=? AND user_id='demo-maya'",
              [groupId],
            );
        }
        await execute(
          db,
          "UPDATE order_items SET catalogue_product_id=NULL,offer_id=NULL,offer_revision=NULL WHERE offer_id=?",
          [offer],
        );
        await execute(db, "DELETE FROM store_offers WHERE id=?", [offer]);
        await execute(db, "DELETE FROM catalogue_products WHERE id=?", [
          product,
        ]);
        await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [
          source,
        ]);
        if (groupId) await seed(db);
      }
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      await db.end();
    }
  }
});
