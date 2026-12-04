import { fileURLToPath } from "node:url";
import type { Pool } from "mysql2/promise";
import { insertDraft, insertItems } from "./order-model.js";
import { itemFromUnits, type ItemInput } from "@poold/contracts";
import { organizerClaimFunding } from "@poold/contracts/funding";
import { database, execute, first, rows, transaction } from "./db.js";
import {
  catalogueReader,
  developmentCatalogueUrl,
  type ReadCatalogue,
} from "./catalogue.js";
import { AppError } from "./errors.js";
import { notifyMembers } from "./notifications.js";
import { invalidateApprovals } from "./payments/engine.js";
import { passwordHash, token } from "./security.js";

// Grow the basket in whole Costco packs, keeping prices and existing claims intact.
function fundSamplePacks<
  T extends Pick<
    ItemInput,
    "name" | "priceCents" | "packCount" | "sharesPerPack"
  > & { mine?: number },
>(items: T[], maxMembers: number) {
  const packs = items.map((item) => ({ ...item }));
  const byName = [...packs].sort((a, b) => a.name.localeCompare(b.name));
  let missing = organizerClaimFunding(
    packs.map((item) => ({
      ...item,
      mine: item.mine ?? 0,
      selected: item.mine ?? 0,
    })),
    maxMembers,
  ).additionalCents;
  while (missing > 0) {
    const eligible = byName.filter(
      (item) => item.packCount < 100 && item.priceCents > 0,
    );
    if (!eligible.length) return null;
    for (const item of eligible) {
      item.packCount++;
      missing -= item.priceCents;
      if (missing <= 0) break;
    }
  }
  return packs;
}

function sameSampleItems(current: any[], desired: ItemInput[]) {
  const currentKeys = current
    .map((item) =>
      JSON.stringify([
        item.name,
        item.category,
        item.pack_label,
        item.share_label,
        Number(item.shares_per_pack),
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
  await refreshSampleGroups(db, read, "startup");
  console.log("Demo accounts ready: Maya and Jordan.");
}

export async function refreshSampleGroups(
  db: Pool,
  read: ReadCatalogue,
  mode: "startup" | "missing",
) {
  // The seed opened these lists directly. Groups published through the app
  // (including copies made with Repeat) have a publication timestamp.
  const publicSample = `status='open' AND visibility='public' AND published_at IS NULL
    AND pickup_location='UVic SUB main lobby' AND pickup_lat=48.4649 AND pickup_lng=-123.3089`;
  const activeSample = `${publicSample} AND kind='community' AND deadline>UTC_TIMESTAMP(3)`;
  // Search terms and share sizes describe the sample baskets. Names, prices,
  // and pack sizes come from the same branch catalogue as the item picker.
  let samples: [string, string, [string, number][]][] = [
    [
      "Campus pantry run",
      "demo-jordan",
      [
        ["Kraft Dinner Original", 4],
        ["diced tomatoes", 2],
        ["Rice Krispies", 9],
      ],
    ],
    [
      "Saturday essentials",
      "demo-priya",
      [
        ["noodles", 6],
        ["Goldfish", 6],
        ["Coca-Cola", 8],
      ],
    ],
  ];
  if (mode === "missing") {
    const open = await rows(
      db,
      `SELECT organizer_id,name FROM orders WHERE ${activeSample}
      AND organizer_id IN ('demo-jordan','demo-priya')`,
    );
    samples = samples.filter(
      ([name, organizer]) =>
        !open.some(
          (group) => group.organizer_id === organizer && group.name === name,
        ),
    );
    if (!samples.length) return;
  }
  const branch = await first(
    db,
    `SELECT l.id,l.name AS location_name,r.name AS retailer_name
    FROM store_locations l JOIN retailers r ON r.id=l.retailer_id
    WHERE l.retailer_id='costco' AND l.source_id='256' AND l.active=TRUE AND r.active=TRUE`,
  );
  const branchStore = branch
    ? `${branch.retailer_name} · ${branch.location_name}`
    : null;
  // Existing members can still access a retired sample through My groups.
  if (mode === "startup")
    await execute(
      db,
      `UPDATE orders SET visibility='private'
    WHERE ${publicSample} AND organizer_id='demo-jordan' AND
    ((kind='community' AND name IN ('Roommate restock','Saturday essentials')) OR
     (kind='quick' AND name IN ('Split a box of snack bars','Split a box of Clif bars')))`,
    );
  for (const [name, organizerId, searches] of samples) {
    if (!branch) break;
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
    await transaction(db, async (c) => {
      // Serialize concurrent demo startups even when the template has no open run yet.
      await first(c, "SELECT id FROM users WHERE id=? FOR UPDATE", [
        organizerId,
      ]);
      const existing = await first(
        c,
        `SELECT id,retailer_id,location_id,store,revision,max_members
           FROM orders WHERE ${activeSample} AND organizer_id=? AND name=?
           ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [organizerId, name],
      );
      if (existing && mode === "missing") return;
      const hasPaymentHistory =
        existing &&
        (await first(
          c,
          `SELECT 1 WHERE
            EXISTS(SELECT 1 FROM funding_batches WHERE order_id=?) OR
            EXISTS(SELECT 1 FROM payments WHERE order_id=?) OR
            EXISTS(SELECT 1 FROM authorization_quotes WHERE order_id=?)`,
          [existing.id, existing.id, existing.id],
        ));
      if (existing && !hasPaymentHistory) {
        const current = await rows(
          c,
          `SELECT i.*, COALESCE(s.quantity,0) AS organizer_quantity
             FROM order_items i LEFT JOIN share_claims s ON s.item_id=i.id AND s.user_id=?
             WHERE i.order_id=? ORDER BY i.name,i.id`,
          [organizerId, existing.id],
        );
        const activity = await first(
          c,
          `SELECT 1 WHERE
            EXISTS(SELECT 1 FROM share_claims s JOIN order_items i ON i.id=s.item_id WHERE i.order_id=? AND s.quantity>0) OR
            EXISTS(SELECT 1 FROM product_requests WHERE order_id=?)`,
          [existing.id, existing.id],
        );

        // Once buyers use a list, keep their item IDs, saved prices, and requests
        // even if today's catalogue returns different products.
        const replaceItems =
          !activity && !sameSampleItems(current, sampleItems);
        let changed = false;
        if (replaceItems) {
          const packs = fundSamplePacks(sampleItems, existing.max_members);
          if (!packs) return;
          await execute(c, "DELETE FROM order_items WHERE order_id=?", [
            existing.id,
          ]);
          await insertItems(c, existing.id, packs, "costco", branch.id);
          changed = true;
        } else {
          const available = current.filter(
            (i) => i.available && i.shortfall_decision !== "skip",
          );
          const packs = fundSamplePacks(
            available.map((i) => ({
              id: i.id,
              name: i.name,
              priceCents: i.price_cents,
              sharesPerPack: i.shares_per_pack,
              packCount: i.pack_count,
              mine: i.organizer_quantity,
            })),
            existing.max_members,
          );
          if (!packs) return;
          for (const [index, item] of packs.entries()) {
            if (item.packCount === available[index].pack_count) continue;
            await execute(c, "UPDATE order_items SET pack_count=? WHERE id=?", [
              item.packCount,
              item.id,
            ]);
            changed = true;
          }
        }
        await execute(
          c,
          "INSERT IGNORE INTO memberships(order_id,user_id) VALUES(?,?)",
          [existing.id, organizerId],
        );
        if (
          changed ||
          existing.retailer_id !== "costco" ||
          existing.location_id !== branch.id ||
          existing.store !== branchStore
        ) {
          await execute(
            c,
            "UPDATE orders SET store=?,retailer_id='costco',location_id=?,revision=revision+1 WHERE id=?",
            [branchStore, branch.id, existing.id],
          );
          await invalidateApprovals(c, existing.id);
          if (activity)
            await notifyMembers(
              c,
              existing.id,
              "The sample group was updated. Your shares are saved. Please review your basket before closing.",
              `demo-items:${existing.id}:${Number(existing.revision) + 1}`,
            );
        }
        return;
      }
      const maxMembers = 6;
      const packs = fundSamplePacks(sampleItems, maxMembers);
      if (!packs) return;
      // A legacy open sample can already have payment records. Keep that run
      // accessible to its members and open a separate public list for visitors.
      if (existing)
        await execute(c, "UPDATE orders SET visibility='private' WHERE id=?", [
          existing.id,
        ]);
      const at = (h: number) =>
        new Date(Date.now() + h * 3600000).toISOString();
      const oid = await insertDraft(
        c,
        {
          name,
          store: branchStore!,
          retailerId: "costco",
          locationId: branch.id,
          kind: "community",
          visibility: "public",
          maxMembers,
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
          items: packs,
        },
        organizerId,
      );
      await execute(c, "UPDATE orders SET status='open' WHERE id=?", [oid]);
    });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const db = database();
  try {
    await seed(db, catalogueReader(db, developmentCatalogueUrl()));
  } finally {
    await db.end();
  }
}
