import { fileURLToPath } from "node:url";
import type { Pool } from "mysql2/promise";
import { insertDraft, insertItems } from "./order-model.js";
import { itemFromUnits, type ItemInput } from "@poold/contracts";
import { database, execute, first, rows, transaction } from "./db.js";
import {
  catalogueReader,
  developmentCatalogueUrl,
  type ReadCatalogue,
} from "./catalogue.js";
import { AppError } from "./errors.js";
import { notifyMembers } from "./notifications.js";
import { passwordHash, token } from "./security.js";

function sameSampleItems(current: any[], desired: ItemInput[]) {
  const currentKeys = current
    .map((item) =>
      JSON.stringify([
        item.name,
        item.category,
        item.pack_label,
        item.share_label,
        Number(item.shares_per_pack),
        Number(item.pack_count),
        Number(item.price_cents),
        item.original_price_cents == null
          ? null
          : Number(item.original_price_cents),
        item.reference_share_cents == null
          ? null
          : Number(item.reference_share_cents),
        item.storage,
        item.portioning,
        item.unit ?? null,
        item.pack_units == null ? null : Number(item.pack_units),
        item.share_units == null ? null : Number(item.share_units),
        item.offer_id ?? null,
        item.offer_revision == null ? null : Number(item.offer_revision),
      ]),
    )
    .sort();
  const desiredKeys = desired
    .map((item) =>
      JSON.stringify([
        item.name,
        item.category,
        item.packLabel,
        item.shareLabel,
        item.sharesPerPack,
        item.packCount,
        item.priceCents,
        item.priceCents,
        item.referenceShareCents,
        item.storage,
        item.portioning,
        item.unit,
        item.packUnits,
        item.shareUnits,
        item.offerId,
        item.offerRevision,
      ]),
    )
    .sort();
  return (
    currentKeys.length === desiredKeys.length &&
    currentKeys.every((key, index) => key === desiredKeys[index])
  );
}

export async function catalogueSampleItem(
  read: ReadCatalogue,
  locationId: string,
  query: string,
  preferredShare: number,
): Promise<ItemInput | undefined> {
  let cursor: string | undefined;
  do {
    const page = await read({
      retailerId: "costco",
      locationId,
      query,
      cursor,
      limit: 50,
    });
    const available = page.items.filter(
      (p) =>
        p.availability !== "unavailable" &&
        p.unit &&
        p.packUnits &&
        p.packUnits <= 10000 &&
        p.priceCents > 0 &&
        p.priceCents <= 1000000 &&
        (p.priceSource !== "retailer" ||
          (p.observedAt &&
            Date.parse(p.observedAt) >= Date.now() - 24 * 3600000)),
    );
    const product =
      available.find((p) => p.name === query) ??
      available.find((p) => p.packUnits! > 1 && p.priceSource !== "demo") ??
      available.find((p) => p.packUnits! > 1) ??
      available[0];
    if (product) {
      const units = product.packUnits!;
      let shareUnits = units % preferredShare === 0 ? preferredShare : 1;
      if (units / shareUnits > 1000) shareUnits = units;
      return itemFromUnits({
        name: product.name,
        category: product.category,
        unit: product.unit!,
        packUnits: units,
        shareUnits,
        unitDetail: product.unitDetail ?? "",
        priceCents: product.priceCents,
        packCount: 1,
        storage: "",
        offerId: product.offerId,
        offerRevision: product.revision,
        demoEstimate: product.priceSource === "demo" && !product.offerId,
      });
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
}

export async function seed(
  db: Pool,
  read: ReadCatalogue = catalogueReader(db),
) {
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
  // Search terms and share sizes describe the sample baskets. Names, prices,
  // and pack sizes come from the same branch catalogue as the item picker.
  const samples: [string, string[], "community" | "quick", [string, number][]][] =
    [
      [
        "Campus pantry run",
        ["jordan"],
        "community",
        [
          ["Kraft Dinner Original", 4],
          ["diced tomatoes", 2],
          ["Rice Krispies", 9],
        ],
      ],
      [
        "Roommate restock",
        ["jordan"],
        "community",
        [
          ["sandwich bags", 1],
          ["soap", 4],
          ["toothpaste", 1],
        ],
      ],
      [
        "Saturday essentials",
        ["priya", "jordan"],
        "community",
        [
          ["noodles", 6],
          ["Goldfish", 6],
          ["Coca-Cola", 8],
        ],
      ],
      ["Split a box of snack bars", ["jordan"], "quick", [["granola bars", 5]]],
    ];
  const branch = await first(
    db,
    `SELECT l.id,l.name AS location_name,r.name AS retailer_name
    FROM store_locations l JOIN retailers r ON r.id=l.retailer_id
    WHERE l.retailer_id='costco' AND l.source_id='256' AND l.active=TRUE AND r.active=TRUE`,
  );
  const branchStore = branch
    ? `${branch.retailer_name} · ${branch.location_name}`
    : null;
  for (const [name, organizers, kind, searches] of samples) {
    if (!branch) break;
    const previousName = kind === "quick" ? "Split a box of Clif bars" : name;
    let sampleItems: ItemInput[];
    try {
      const matches = await Promise.all(
        searches.map(([query, share]) =>
          catalogueSampleItem(read, branch.id, query, share),
        ),
      );
      sampleItems = matches.filter((item): item is ItemInput => !!item);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "CATALOGUE_OFFLINE")
        throw error;
      console.warn(
        "Skipping sample group refresh while the hosted Costco catalogue is offline.",
      );
      break;
    }
    if (!sampleItems.length) continue;
    for (const who of organizers) {
      const existing = await first(
        db,
        `SELECT id,name,status,deadline,retailer_id,location_id,store,revision FROM orders
         WHERE name IN (?,?) AND organizer_id=? ORDER BY (name=?) DESC,(status='open') DESC,created_at DESC LIMIT 1`,
        [name, previousName, `demo-${who}`, name],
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
      // Keep the sample group and its memberships while it is active; reconcile
      // its sample basket below. Recreate expired or finished groups.
      const stale =
        existing &&
        (["completed", "cancelled", "locked"].includes(existing.status) ||
          (existing.status === "open" &&
            new Date(existing.deadline).getTime() < Date.now() + 6 * 3600000));
      if (existing && !stale) {
        if (["open", "draft"].includes(existing.status)) {
          const currentItems = await rows(
            db,
            `SELECT name,category,pack_label,share_label,shares_per_pack,pack_count,
            price_cents,original_price_cents,reference_share_cents,storage,portioning,
            unit,pack_units,share_units,offer_id,offer_revision
            FROM order_items WHERE order_id=?`,
            [existing.id],
          );
          const itemsChanged = !sameSampleItems(currentItems, sampleItems);
          const branchChanged =
            existing.retailer_id !== "costco" ||
            existing.location_id !== branch.id ||
            existing.store !== branchStore;
          if (itemsChanged || branchChanged || existing.name !== name) {
            const nextRevision = Number(existing.revision) + 1;
            await transaction(db, async (c) => {
              if (itemsChanged) {
                // Requests, claims, and approvals refer to the old sample basket.
                await execute(
                  c,
                  "DELETE FROM product_requests WHERE order_id=?",
                  [existing.id],
                );
                await execute(
                  c,
                  "DELETE FROM notifications WHERE order_id=? AND event_key LIKE 'request:%'",
                  [existing.id],
                );
                await execute(
                  c,
                  "UPDATE payment_approvals SET status='revoked' WHERE order_id=? AND status='approved'",
                  [existing.id],
                );
                await execute(c, "DELETE FROM order_items WHERE order_id=?", [
                  existing.id,
                ]);
                await insertItems(
                  c,
                  existing.id,
                  sampleItems,
                  "costco",
                  branch.id,
                );
                // A group from an older seed can lack its organizer membership.
                await execute(
                  c,
                  "INSERT IGNORE INTO memberships(order_id,user_id) VALUES(?,?)",
                  [existing.id, `demo-${who}`],
                );
                await execute(
                  c,
                  "UPDATE memberships SET packed=FALSE,arrived=FALSE,collected_at=NULL WHERE order_id=?",
                  [existing.id],
                );
                await execute(
                  c,
                  "INSERT INTO share_claims(item_id,user_id,quantity) SELECT id,?,1 FROM order_items WHERE order_id=? ORDER BY name LIMIT 1",
                  [`demo-${who}`, existing.id],
                );
              }
              await execute(
                c,
                "UPDATE orders SET name=?,store=?,retailer_id='costco',location_id=?,revision=? WHERE id=?",
                [name, branchStore, branch.id, nextRevision, existing.id],
              );
              if (itemsChanged)
                await notifyMembers(
                  c,
                  existing.id,
                  "The demo sample items were refreshed. Your previous share claims and requests were reset; please review the group.",
                  `demo-items:${existing.id}:${nextRevision}`,
                );
            });
          }
        }
        continue;
      }
      if (existing) {
        await execute(db, "DELETE FROM collection_tokens WHERE order_id=?", [
          existing.id,
        ]);
        await execute(db, "DELETE FROM orders WHERE id=?", [existing.id]);
      }
      const at = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
      await transaction(db, async (c) => {
        const oid = await insertDraft(
          c,
          {
            name,
            store: branchStore!,
            retailerId: "costco",
            locationId: branch.id,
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
    await seed(db, catalogueReader(db, developmentCatalogueUrl()));
  } finally {
    await db.end();
  }
}
