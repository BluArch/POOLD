import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CATALOG, itemFromUnits } from "@poold/contracts";
import { database, execute, first } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { packPrice } from "../src/catalogue.js";
import { catalogueSampleItem } from "../src/seed.js";

test("demo sample items prefer eligible products in the configured database and fall back when absent", async () => {
  assert.ok(process.env.TEST_DATABASE_URL?.endsWith("/poold_test"));
  const db = database(process.env.TEST_DATABASE_URL);
  const source = randomUUID();
  const product = randomUUID();
  const offer = randomUUID();
  const branch = "00000000-0000-4000-8000-000000000256";
  const catalogItem = CATALOG.find((item) => item.key === "kd-24")!;
  const fallback = itemFromUnits({
    ...catalogItem,
    shareUnits: 4,
    packCount: 1,
    catalogKey: catalogItem.key,
  });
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

    const fromDatabase = await catalogueSampleItem(db, branch, fallback);
    assert.equal(fromDatabase.name, "Kraft Dinner Original");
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

    const fromFallback = await catalogueSampleItem(
      db,
      "00000000-0000-4000-8000-000000000999",
      fallback,
    );
    assert.deepEqual(fromFallback, fallback);
  } finally {
    await execute(db, "DELETE FROM store_offers WHERE id=?", [offer]);
    await execute(db, "DELETE FROM catalogue_products WHERE id=?", [product]);
    await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    await db.end();
  }
});
