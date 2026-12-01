import { fileURLToPath } from "node:url";
import type { Pool } from "mysql2/promise";
import { insertDraft } from "./order-model.js";
import { CATALOG, itemFromUnits, type ItemInput } from "@poold/contracts";
import { database, execute, transaction, first } from "./db.js";
import { packPrice } from "./catalogue.js";
import { passwordHash, token } from "./security.js";

export async function catalogueSampleItem(
  db: Pool,
  locationId: string,
  fallback: ItemInput,
): Promise<ItemInput> {
  const catalogItem = CATALOG.find((item) => item.key === fallback.catalogKey);
  if (!catalogItem || !fallback.shareUnits) return fallback;
  const terms =
    catalogItem.name.match(/[\p{L}\p{N}]+/gu)?.filter((word) => word.length >= 3) ??
    [];
  if (!terms.length) return fallback;
  const product = await first(
    db,
    `SELECT p.name,p.category,p.unit,p.pack_units,p.unit_detail,
    o.id AS offer_id,o.revision,o.price_cents,o.price_basis
    FROM store_offers o
    JOIN catalogue_products p ON p.id=o.product_id
    JOIN catalogue_sources s ON s.id=p.source_id
    JOIN store_locations l ON l.id=o.location_id
    WHERE l.id=? AND l.retailer_id='costco' AND l.active=TRUE
    AND s.retailer_id='costco' AND o.active=TRUE AND o.orderable=TRUE
    AND (o.availability IS NULL OR o.availability<>'unavailable')
    AND o.price_cents IS NOT NULL AND o.tax_included=TRUE
    AND COALESCE(o.deposit_cents,0)=0
    AND (s.access_method='synthetic-demo' OR
      (o.observed_at IS NOT NULL AND o.observed_at >= UTC_TIMESTAMP(3) - INTERVAL 24 HOUR))
    AND p.active=TRUE AND p.category IS NOT NULL
    AND p.unit IS NOT NULL AND p.pack_units BETWEEN 1 AND 10000
    AND (o.price_basis IN ('pack','each') OR
      (o.price_basis IN ('100g','kg') AND p.unit='g' AND p.pack_units % 1000=0) OR
      (o.price_basis IN ('100ml','litre') AND p.unit='mL' AND p.pack_units % 1000=0))
    AND (LOWER(p.name)=LOWER(?) OR
      MATCH(p.name,p.brand,p.source_category,p.source_product_id)
        AGAINST (? IN BOOLEAN MODE))
    ORDER BY (LOWER(p.name)=LOWER(?)) DESC,o.observed_at DESC,o.id
    LIMIT 1`,
    [
      locationId,
      catalogItem.name,
      terms.map((word) => `+${word}*`).join(" "),
      catalogItem.name,
    ],
  );
  if (!product) return fallback;
  const packUnits = Number(product.pack_units);
  const shareUnits =
    packUnits % fallback.shareUnits === 0 ? fallback.shareUnits : packUnits;
  return itemFromUnits({
    name: product.name,
    category: product.category,
    unit: product.unit,
    packUnits,
    shareUnits,
    unitDetail: product.unit_detail ?? "",
    priceCents: packPrice(
      Number(product.price_cents),
      product.price_basis,
      packUnits,
      product.unit,
    ),
    packCount: fallback.packCount,
    storage: "",
    offerId: product.offer_id,
    offerRevision: Number(product.revision),
  });
}

export async function seed(db: Pool) {
  if (
    process.env.NODE_ENV === "production" &&
    (process.env.HOSTED_DEMO_ENABLED !== "true" ||
      process.env.DEMO_ENABLED !== "true")
  )
    throw new Error(
      "Hosted seeding requires both HOSTED_DEMO_ENABLED=true and DEMO_ENABLED=true.",
    );
  for (const [key, name] of [
    ["maya", "Maya R."],
    ["jordan", "Jordan L."],
    ["alex", "Alex K."],
    ["priya", "Priya S."],
  ])
    await execute(
      db,
      "INSERT IGNORE INTO users(id,email,name,password_hash,verified,demo) VALUES(?,?,?,?,TRUE,?)",
      [
        `demo-${key}`,
        `${key}@demo.poold.invalid`,
        name,
        await passwordHash(token()),
        key === "maya" || key === "jordan",
      ],
    );
  await execute(db, "UPDATE users SET demo=TRUE WHERE id='demo-jordan'");
  // Keep Alex and Priya as sample data actors, without demo sign-in access.
  // Retire their old demo sessions without deleting orders or collection history.
  await transaction(db, async (c) => {
    await execute(
      c,
      "DELETE s FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.id IN ('demo-alex','demo-priya') AND u.demo=TRUE",
    );
    await execute(
      c,
      "UPDATE users SET demo=FALSE WHERE id IN ('demo-alex','demo-priya')",
    );
  });
  // Sample groups use sealed multipacks, so every share is clearly described
  // ("1 share = 4 boxes") and nothing has to be opened to split it.
  const pick = (key: string, shareUnits: number) => {
    const c = CATALOG.find((x) => x.key === key)!;
    return itemFromUnits({
      ...c,
      shareUnits,
      packCount: 1,
      catalogKey: c.key,
    });
  };
  const samples: [
    string,
    string,
    string,
    "community" | "quick",
    ItemInput[],
  ][] = [
    [
      "Campus pantry run",
      "Costco",
      "maya",
      "community",
      [
        pick("kd-24", 4),
        pick("aylmer-tomatoes-8", 2),
        pick("rice-krispies-54", 9),
      ],
    ],
    [
      "Roommate restock",
      "Costco",
      "jordan",
      "community",
      [
        pick("ziploc-sandwich-4", 1),
        pick("dove-16", 4),
        pick("sensodyne-4", 1),
      ],
    ],
    [
      "Saturday essentials",
      "Costco",
      "priya",
      "community",
      [pick("sapporo-24", 6), pick("goldfish-24", 6), pick("coke-32", 8)],
    ],
    [
      "Split a box of Clif bars",
      "Costco",
      "maya",
      "quick",
      [pick("clif-10", 5)],
    ],
  ];
  const branch = await first(
    db,
    `SELECT l.id,l.name AS location_name,r.name AS retailer_name
    FROM store_locations l JOIN retailers r ON r.id=l.retailer_id
    WHERE l.retailer_id='costco' AND l.active=TRUE AND r.active=TRUE
    ORDER BY (LOWER(l.name) LIKE '%langford%') DESC,l.id
    LIMIT 1`,
  );
  const branchStore = branch
    ? `${branch.retailer_name} · ${branch.location_name}`
    : null;
  for (const [name, store, who, kind, items] of samples) {
    const existing = await first(
      db,
      "SELECT id,status,deadline,retailer_id,location_id FROM orders WHERE name=? AND organizer_id=?",
      [name, `demo-${who}`],
    );
    // Financial history survives demo refreshes and process restarts.
    if (
      existing &&
      (await first(
        db,
        `SELECT 1 AS active WHERE
      EXISTS(SELECT 1 FROM funding_batches WHERE order_id=?) OR
      EXISTS(SELECT 1 FROM payments WHERE order_id=?) OR
      EXISTS(SELECT 1 FROM authorization_quotes WHERE order_id=?)`,
        [existing.id, existing.id, existing.id],
      ))
    )
      continue;
    // Keep sample groups that are still joinable or mid-way through (so a
    // demo in progress isn't wiped). Replace ones that expired or finished,
    // so every account always has open groups to browse.
    const stale =
      existing &&
      (["completed", "cancelled", "locked"].includes(existing.status) ||
        (existing.status === "open" &&
          new Date(existing.deadline).getTime() < Date.now() + 6 * 3600000));
    if (existing && !stale) {
      if (branch && (!existing.retailer_id || !existing.location_id))
        await execute(
          db,
          "UPDATE orders SET store=?,retailer_id='costco',location_id=? WHERE id=?",
          [branchStore, branch.id, existing.id],
        );
      continue;
    }
    if (existing) {
      await execute(db, "DELETE FROM collection_tokens WHERE order_id=?", [
        existing.id,
      ]);
      await execute(db, "DELETE FROM orders WHERE id=?", [existing.id]);
    }
    const at = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
    const sampleItems = branch
      ? await Promise.all(
          items.map((item) => catalogueSampleItem(db, branch.id, item)),
        )
      : items;
    await transaction(db, async (c) => {
      const oid = await insertDraft(
        c,
        {
          name,
          store: branchStore ?? store,
          retailerId: branch ? "costco" : null,
          locationId: branch?.id ?? null,
          kind,
          visibility: "public",
          maxMembers: 6,
          // Three days to join, so sample groups last through a class demo.
          deadline: at(72),
          purchaseAt: at(74),
          pickupAt: at(76),
          pickupEnd: at(78),
          pickupLocation: "UVic SUB main lobby",
          pickupLat: 48.4649,
          pickupLng: -123.3089,
          publicPickup: true,
          cadence: "once",
          items: sampleItems,
        },
        `demo-${who}`,
      );
      await execute(c, "UPDATE orders SET status='open' WHERE id=?", [oid]);
      // Organizers always take a share of their own run.
      await execute(
        c,
        "INSERT INTO share_claims(item_id,user_id,quantity) SELECT id,?,1 FROM order_items WHERE order_id=? ORDER BY name LIMIT 1",
        [`demo-${who}`, oid],
      );
    });
  }
  // Sample buyers already have a test card saved; Maya adds hers in the app.
  for (const [who, last4] of [
    ["jordan", "4242"],
    ["alex", "4444"],
    ["priya", "4242"],
  ])
    await execute(
      db,
      "INSERT IGNORE INTO payment_methods(user_id,brand,last4,outcome) VALUES(?,?,?,'ok')",
      [`demo-${who}`, last4 === "4444" ? "Mastercard" : "Visa", last4],
    );
  console.log("Demo accounts ready: Maya and Jordan.");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = database();
  try {
    await seed(db);
  } finally {
    await db.end();
  }
}
