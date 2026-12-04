import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CATALOG, itemFromUnits, type Item } from "@poold/contracts";
import { database, execute, first } from "../src/db.js";
import { refreshCostcoLangford, refreshCostcoSubcategories } from "../src/refresh-costco-langford.js";
import { costcoBreadcrumb } from "../src/costco-breadcrumb.js";
import {
  costcoProductId,
  readCostcoTile,
} from "../src/scrape-costco-langford.js";
import { draft, setup } from "./helpers.js";

test("Costco subcategories come from the matching product's breadcrumb", () => {
  const origin = "https://www.costco.ca";
  const url = origin + "/p/-/shelf-stable-milk/100547828";
  const html = (names: string[]) => {
    const list = { "@type": "BreadcrumbList", itemListElement: names.map((name, i) => ({
      name, position: i + 1, item: origin + "/category-" + i + ".html",
    })) };
    return `<link rel="canonical" href="${url}"/><script id="BreadcrumbListSchema" type="application/ld+json">${JSON.stringify(list)}</script>`;
  };
  const source = html(["Grocery & Household", "Water & Beverages", "Shelf Stable Drinks"]);
  assert.equal(costcoBreadcrumb(source, url), "Shelf Stable Drinks");
  assert.equal(costcoBreadcrumb(source, origin + "/p/-/another-milk/999"), null);
  assert.equal(costcoBreadcrumb(html(["Grocery & Household"]), url), null);
  assert.equal(costcoBreadcrumb("<h1>Milk</h1>", url), null);
});

test("Costco tiles use the online price and only explicit Langford stock", () => {
  assert.equal(
    costcoProductId("https://www.costco.ca/p/-/sample/4000111232"),
    "4000111232",
  );
  assert.equal(
    costcoProductId("https://example.com/p/-/sample/4000111232"),
    null,
  );
  assert.deepEqual(
    readCostcoTile({
      price: "$1,234.56",
      warehouse: "Buy in Warehouse\nIn Stock\nat Langford",
      lines: [],
    }),
    {
      onlinePackPriceCents: 123456,
      warehouseStock: "available",
    },
  );
  assert.deepEqual(
    readCostcoTile({
      price: "$19.99 – $24.99",
      lines: ["Warehouse Only", "Out of Stock", "at Langford"],
    }),
    {
      onlinePackPriceCents: undefined,
      warehouseStock: "unavailable",
    },
  );
  assert.deepEqual(
    readCostcoTile({
      price: "$16.99",
      warehouse: "Out of Stock\nat Nanaimo",
      lines: ["Delivery", "Out of Stock"],
    }),
    {
      onlinePackPriceCents: 1699,
      warehouseStock: undefined,
    },
  );
});

test("branch catalogue search and linked item snapshots reject stale or cross-branch offers", async () => {
  const s = await setup();
  const source = randomUUID(),
    product = randomUUID(),
    offer = randomUUID(),
    observation = randomUUID();
  const branch = "00000000-0000-4000-8000-000000000256";
  try {
    await execute(
      s.db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?, 'costco', ?, 'warehouse', 'test fixture', 'one fixture', 'test only')`,
      [source, source],
    );
    await execute(
      s.db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units,unit_detail)
      VALUES(?,?, 'TEST-24', 'Fixture cans', 'Grocery', 'Canned goods', '24 cans', 'can',24,'540 mL each')`,
      [product, source],
    );
    await execute(
      s.db,
      `INSERT INTO store_offers(id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents,tax_included,orderable,observed_at)
      VALUES(?,?,?,?,'TEST-24','pack',2400,TRUE,TRUE,UTC_TIMESTAMP(3))`,
      [offer, source, product, branch],
    );
    await execute(
      s.db,
      `INSERT INTO price_observations(id,offer_id,price_cents,currency,price_basis,tax_included,deposit_cents,observed_at)
      VALUES(?,?,2400,'CAD','pack',FALSE,0,UTC_TIMESTAMP(3))`,
      [observation, offer],
    );

    const page = await s.call(
      `/catalogue/products?retailerId=costco&locationId=${branch}&query=Fixture`,
    );
    assert.equal(page.status, 200);
    assert.ok(page.body.items.some((x: any) => x.offerId === offer));
    const shortSearch = await s.call(
      `/catalogue/products?retailerId=costco&locationId=${branch}&query=Fi`,
    );
    assert.equal(shortSearch.status, 200);
    assert.ok(shortSearch.body.items.some((x: any) => x.id === product));
    const elsewhere = await s.call(
      `/catalogue/products?retailerId=walmart&locationId=00000000-0000-4000-8000-000000003109`,
    );
    assert.equal(elsewhere.status, 200);
    assert.ok(!elsewhere.body.items.some((x: any) => x.offerId === offer));

    const selected = itemFromUnits({
      name: "Wrong title",
      category: "Pantry",
      unit: "can",
      packUnits: 24,
      shareUnits: 6,
      priceCents: 2400,
      packCount: 1,
      storage: "",
      offerId: offer,
      offerRevision: 1,
    });
    const body = draft({
      retailerId: "costco",
      locationId: branch,
      items: [selected],
    });
    const created = await s.call("/orders", "POST", body, s.tokens.maya);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    s.ids.push(created.body.id);
    const view = await s.call(
      `/orders/${created.body.id}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    assert.equal(view.body.items[0].name, "Fixture cans");
    assert.equal(view.body.items[0].priceCents, 2400);
    assert.equal(view.body.items[0].offerId, offer);
    assert.equal(view.body.items[0].offerUnavailable, false);

    // Out of stock: still listed (tagged in the picker), flagged on the saved
    // draft, and refused when linked again.
    await execute(
      s.db,
      "UPDATE store_offers SET availability='unavailable' WHERE id=?",
      [offer],
    );
    const outPage = await s.call(
      `/catalogue/products?retailerId=costco&locationId=${branch}&query=Fixture`,
    );
    assert.equal(
      outPage.body.items.find((x: any) => x.offerId === offer)?.availability,
      "unavailable",
    );
    const outView = await s.call(
      `/orders/${created.body.id}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    assert.equal(outView.body.items[0].offerUnavailable, true);
    const relinked = await s.call("/orders", "POST", body, s.tokens.maya);
    assert.equal(relinked.status, 409);
    assert.equal(relinked.body.error.code, "OFFER_UNAVAILABLE");
    await execute(
      s.db,
      "UPDATE store_offers SET availability='unknown' WHERE id=?",
      [offer],
    );

    const forged = await s.call(
      "/orders",
      "POST",
      draft({
        retailerId: "costco",
        locationId: branch,
        items: [{ ...selected, priceCents: 1 }],
      }),
      s.tokens.maya,
    );
    assert.equal(forged.status, 409);
    const otherBranch = await s.call(
      "/orders",
      "POST",
      draft({
        retailerId: "walmart",
        locationId: "00000000-0000-4000-8000-000000003109",
        items: [selected],
      }),
      s.tokens.maya,
    );
    assert.equal(otherBranch.status, 409);

    await execute(
      s.db,
      "UPDATE catalogue_sources SET access_method='synthetic-demo' WHERE id=?",
      [source],
    );
    const demo = await s.call("/orders", "POST", body, s.tokens.maya);
    assert.equal(demo.status, 201);
    s.ids.push(demo.body.id);
    const demoView = await s.call(
      `/orders/${demo.body.id}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    assert.equal(demoView.body.items[0].priceSource, "demo");
    assert.equal(demoView.body.order.demoPrices, true);

    await execute(
      s.db,
      "UPDATE store_offers SET price_cents=2600,revision=revision+1 WHERE id=?",
      [offer],
    );
    const blockedPublish = await s.call(
      `/orders/${created.body.id}/publish`,
      "POST",
      {},
      s.tokens.maya,
    );
    assert.equal(blockedPublish.status, 409);
    const stale = await s.call("/orders", "POST", body, s.tokens.maya);
    assert.equal(stale.status, 409);
    const original = await s.call(
      `/orders/${created.body.id}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    assert.equal(original.body.items[0].priceCents, 2400);
  } finally {
    await s.close();
    const db = database(process.env.TEST_DATABASE_URL);
    try {
      await execute(db, "DELETE FROM price_observations WHERE id=?", [
        observation,
      ]);
      await execute(db, "DELETE FROM store_offers WHERE id=?", [offer]);
      await execute(db, "DELETE FROM catalogue_products WHERE id=?", [product]);
      await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    } finally {
      await db.end();
    }
  }
});

test("Costco online estimates retain the report benchmark through claims and payment preview", async () => {
  const s = await setup();
  const source = randomUUID(),
    product = randomUUID(),
    offer = randomUUID();
  const locationId = "00000000-0000-4000-8000-000000000256";
  try {
    await execute(
      s.db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?,'costco',?,'warehouse','costco-online-reference','web estimate','test only')`,
      [source, source],
    );
    await execute(
      s.db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units,unit_detail)
      VALUES(?,?,'8827199','Febreze Air Refresher, Variety Pack, 4-count','Household','Household','4 cans','can',4,'250 g each')`,
      [product, source],
    );
    await execute(
      s.db,
      `INSERT INTO store_offers(id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents,observed_at)
      VALUES(?,?,?,?,'TEST-REF-8827199','pack',1699,UTC_TIMESTAMP(3) - INTERVAL 30 DAY)`,
      [offer, source, product, locationId],
    );

    const page = await s.call(
      `/catalogue/products?retailerId=costco&locationId=${locationId}&query=8827199`,
    );
    assert.equal(page.status, 200);
    const [picked] = page.body.items;
    assert.equal(picked.id, product);
    assert.equal(picked.priceCents, 1699);
    assert.equal(picked.priceSource, "online-reference");
    assert.equal(picked.availability, "unknown");
    assert.equal(picked.offerId, null);
    assert.equal(picked.revision, null);
    const selected = itemFromUnits({
      name: picked.name,
      category: picked.category,
      unit: picked.unit,
      packUnits: picked.packUnits,
      unitDetail: picked.unitDetail,
      shareUnits: 1,
      priceCents: picked.priceCents,
      packCount: 25,
      storage: "",
      offerId: picked.offerId,
      offerRevision: picked.revision,
    });
    const body = draft({ retailerId: "costco", locationId, items: [selected] });
    const invalidLink = await s.call(
      "/orders",
      "POST",
      { ...body, items: [{ ...selected, offerId: offer, offerRevision: 1 }] },
      s.tokens.maya,
    );
    assert.equal(invalidLink.status, 409);
    // A hosted catalogue pick may have no corresponding local catalogue row.
    await execute(s.db, "DELETE FROM store_offers WHERE id=?", [offer]);
    await execute(s.db, "DELETE FROM catalogue_products WHERE id=?", [product]);

    const id = await s.create(body);
    await s.publish(id);
    const organizer = await s.call(
      `/orders/${id}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    const buyer = await s.call(
      `/orders/${id}`,
      "GET",
      undefined,
      s.tokens.jordan,
    );
    assert.equal(organizer.body.items[0].priceCents, 1699);
    assert.equal(organizer.body.items[0].shareEstimateCents, 425);
    assert.equal(buyer.body.items[0].shareEstimateCents, 489);
    assert.equal(buyer.body.items[0].retailBenchmarkPackCents, 2201.797101);

    await s.claim(id, s.tokens.jordan, 2);
    const { body: payment } = await s.call(
      `/orders/${id}/payment-status`,
      "GET",
      undefined,
      s.tokens.jordan,
    );
    const [line] = payment.quote.lines;
    assert.equal(line.groceryCents + line.markupCents, 978);
    assert.equal(line.serviceFeeCents, 49);

    // Older repeated lists retained the branch label but lost both IDs.
    await execute(s.db, "UPDATE orders SET retailer_id=NULL,location_id=NULL WHERE id=?", [id]);
    const legacy = await s.call(`/orders/${id}`, "GET", undefined, s.tokens.jordan);
    assert.equal(legacy.body.items[0].retailBenchmarkPackCents, 2201.797101);
    assert.equal(legacy.body.order.locationId, locationId);
    const repeat = await s.call(`/orders/${id}/repeat`, "POST", draft(), s.tokens.maya);
    assert.equal(repeat.status, 201, JSON.stringify(repeat.body));
    s.ids.push(repeat.body.id);
    const saved = await first(s.db, "SELECT retailer_id,location_id FROM orders WHERE id=?", [repeat.body.id]);
    assert.equal(saved?.retailer_id, "costco");
    assert.equal(saved?.location_id, locationId);
    await s.publish(repeat.body.id);
    const copy = await s.call(`/orders/${repeat.body.id}`, "GET", undefined, s.tokens.jordan);
    assert.equal(copy.body.items[0].retailBenchmarkPackCents, 2201.797101);

  } finally {
    await s.close();
    const db = database(process.env.TEST_DATABASE_URL);
    try {
      await execute(db, "DELETE FROM store_offers WHERE id=?", [offer]);
      await execute(db, "DELETE FROM catalogue_products WHERE id=?", [product]);
      await execute(db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    } finally {
      await db.end();
    }
  }
});

test("legacy Costco packs use report prices only when the saved pack matches", async () => {
  const s = await setup();
  try {
    const items = ["dove-16", "sensodyne-4", "ziploc-sandwich-4"].map((key) =>
      itemFromUnits({
        ...CATALOG.find((item) => item.key === key)!,
        catalogKey: key,
        shareUnits: 1,
        packCount: 1,
      }),
    );
    const restockId = await s.create(draft({ items }));
    const { body } = await s.call(
      `/orders/${restockId}`,
      "GET",
      undefined,
      s.tokens.maya,
    );
    assert.deepEqual(
      Object.fromEntries(
        body.items.map((item: Item) => [
          item.catalogKey,
          item.retailBenchmarkPackCents,
        ]),
      ),
      {
        "dove-16": null,
        "sensodyne-4": 3215.777778,
        "ziploc-sandwich-4": 3404,
      },
    );

    const product = CATALOG.find((item) => item.key === "sensodyne-4")!;
    const differentSize = itemFromUnits({
      ...product,
      catalogKey: product.key,
      unitDetail: "100 mL each",
      shareUnits: 1,
      packCount: 1,
    });
    const id = await s.create(draft({ items: [differentSize] }));
    const changed = await s.call(`/orders/${id}`, "GET", undefined, s.tokens.maya);
    assert.equal(changed.body.items[0].retailBenchmarkPackCents, null);
  } finally {
    await s.close();
  }
});

test("Langford refresh tracks online price and warehouse stock independently", async () => {
  const s = await setup();
  const source = randomUUID(),
    product = randomUUID(),
    offer = randomUUID();
  const branch = "00000000-0000-4000-8000-000000000256";
  const itemNumber = "984320111999";
  const cataloguePath = `/catalogue/products?retailerId=costco&locationId=${branch}&query=${itemNumber}`;
  const older = new Date(Date.now() - 30_000).toISOString();
  const newer = new Date().toISOString();
  const update = (
    observedAt: string,
    values: { onlinePackPriceCents?: number; warehouseStock?: string },
  ) =>
    refreshCostcoLangford(s.db, {
      source: "costco.ca",
      warehouseId: "256",
      currency: "CAD",
      observedAt,
      items: [{ itemNumber, ...values }],
    });
  try {
    await execute(
      s.db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?,'costco','Costco.ca shelf-stable price reference','warehouse','costco-online-reference','fixture','fixture')`,
      [source],
    );
    await execute(
      s.db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category,pack_label,unit,pack_units)
      VALUES(?,?,?,'Fixture jars','Pantry','Pantry','4 jars','jar',4)`,
      [product, source, itemNumber],
    );
    await execute(
      s.db,
      `INSERT INTO store_offers(id,source_id,product_id,location_id,source_offer_id,price_basis,price_cents)
      VALUES(?,?,?,?,?,'pack',1699)`,
      [offer, source, product, branch, `costco-ca:${itemNumber}`],
    );

    await update(newer, { warehouseStock: "unavailable" });
    await assert.rejects(
      update(newer, {
        onlinePackPriceCents: 1999,
        warehouseStock: "available",
      }),
      /Conflicting Langford stock/,
    );
    const afterFailedUpdate = (await s.call(cataloguePath)).body.items[0];
    assert.equal(afterFailedUpdate.priceCents, 1699);
    assert.equal(afterFailedUpdate.availability, "unavailable");

    const priceUpdate = {
      onlinePackPriceCents: 1899,
      warehouseStock: "available",
    };
    await update(older, priceUpdate);
    await update(older, priceUpdate);
    const afterRetry = (await s.call(cataloguePath)).body.items[0];
    assert.equal(afterRetry.priceCents, 1899);
    assert.equal(afterRetry.availability, "unavailable");
    assert.equal(afterRetry.offerId, null);
    const observations = await first(
      s.db,
      "SELECT COUNT(*) AS n FROM price_observations WHERE offer_id=?",
      [offer],
    );
    assert.equal(Number(observations?.n), 1);
    const productLink = "https://www.costco.ca/p/-/fixture/100547828";
    await execute(s.db, "UPDATE price_observations SET evidence=? WHERE offer_id=?", [productLink, offer]);
    await refreshCostcoSubcategories(s.db, async url => {
      assert.equal(url, productLink);
      return "Shelf Stable Drinks";
    });
    const taxonomy = await first(s.db, "SELECT subcategory FROM costco_product_subcategories WHERE item_number=?", [itemNumber]);
    assert.equal(taxonomy?.subcategory, "Shelf Stable Drinks");

    await execute(
      s.db,
      "UPDATE store_offers SET stock_observed_at=UTC_TIMESTAMP(3) - INTERVAL 27 HOUR WHERE id=?",
      [offer],
    );
    const afterTimePassed = (await s.call(cataloguePath)).body.items[0];
    assert.equal(afterTimePassed.availability, "unavailable");
    assert.equal(afterTimePassed.priceCents, 1899);

    await update(newer, { warehouseStock: "available" });
    const afterRestock = (await s.call(cataloguePath)).body.items[0];
    assert.equal(afterRestock.availability, "available");
  } finally {
    try {
      await execute(s.db, "DELETE FROM costco_product_subcategories WHERE item_number=?", [itemNumber]);
      await execute(s.db, "DELETE FROM price_observations WHERE offer_id=?", [
        offer,
      ]);
      await execute(s.db, "DELETE FROM store_offers WHERE id=?", [offer]);
      await execute(s.db, "DELETE FROM catalogue_products WHERE id=?", [
        product,
      ]);
      await execute(s.db, "DELETE FROM catalogue_sources WHERE id=?", [source]);
    } finally {
      await s.close();
    }
  }
});
