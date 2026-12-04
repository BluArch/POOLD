import { quoteFor } from "./payments/engine.js";
import { ledger, payoutSummary } from "./payments.js";
import type {
  OrderInput,
  OrderSummary,
  OrderView,
  Item,
  Claim,
  Member,
} from "@poold/contracts";
import { shareCost, withMarkup } from "@poold/contracts";
import type { DB } from "./db.js";
import { first, rows, execute, iso } from "./db.js";
import { fail } from "./errors.js";
import { hash, id, token } from "./security.js";
import { resolveItems, validateLocation } from "./catalogue.js";
import { costcoRetailBenchmark } from "./costco-retail-benchmarks.js";
export async function getOrder(
  db: DB,
  oid: string,
  uid: string,
  invite?: string,
  lock = false,
) {
  const o = await first(
    db,
    `SELECT * FROM orders WHERE id=?${lock ? " FOR UPDATE" : ""}`,
    [oid],
  );
  if (!o) fail(404, "NOT_FOUND", "Order not found.");
  const invited = await first(
    db,
    "SELECT user_id FROM order_invitations WHERE order_id=? AND user_id=?",
    [oid, uid],
  );
  const member = await first(
    db,
    "SELECT * FROM memberships WHERE order_id=? AND user_id=?",
    [oid, uid],
  );
  if (
    o.organizer_id !== uid &&
    (o.status === "draft" ||
      (o.visibility === "private" &&
        !member &&
        !invited &&
        (!invite || hash(invite) !== o.invite_hash)))
  )
    fail(
      404,
      "INVITE_REQUIRED",
      "This order requires a valid invite or membership.",
    );
  // Early Costco groups stored only the store name. Resolve the catalogue for
  // their detail screen and subsequent item/suggestion validation together.
  const savedStore = o.store.trim();
  if (!o.retailer_id && !o.location_id && /^costco(?:$| · )/i.test(savedStore)) {
    const branch = await first(
      db,
      `SELECT id FROM store_locations WHERE retailer_id='costco' AND active=TRUE
       AND ((LOWER(?)='costco' AND source_id='256') OR CONCAT('Costco · ',name)=?)`,
      [savedStore, savedStore],
    );
    if (branch) return { ...o, retailer_id: "costco", location_id: branch.id };
  }
  return o;
}
export function owner(o: any, uid: string) {
  if (o.organizer_id !== uid)
    fail(403, "ORGANIZER_ONLY", "Only the organizer can do that.");
}
/** Costco cost of shares; buyers pay withMarkup() of this. */
export const estimate = shareCost;
export async function summary(
  db: DB,
  o: any,
  uid: string,
): Promise<OrderSummary> {
  const stats = await first(
    db,
    `SELECT (SELECT COUNT(*) FROM memberships WHERE order_id=?) AS member_count,(SELECT name FROM users WHERE id=?) AS organizer_name,EXISTS(SELECT 1 FROM memberships WHERE order_id=? AND user_id=?) AS joined,(SELECT COALESCE(SUM(c.quantity),0) FROM share_claims c JOIN order_items i ON i.id=c.item_id WHERE i.order_id=? AND c.user_id=?) AS my_shares,(SELECT GROUP_CONCAT(name ORDER BY name SEPARATOR ' · ') FROM order_items WHERE order_id=? AND available=TRUE) AS preview,EXISTS(SELECT 1 FROM order_items WHERE order_id=? AND price_source='demo') AS demo_prices`,
    [o.id, o.organizer_id, o.id, uid, o.id, uid, o.id, o.id],
  );
  const previews = await rows(
    db,
    `SELECT name,category,price_cents,shares_per_pack,unit,price_source FROM order_items WHERE order_id=? AND available=TRUE ORDER BY name,id LIMIT 4`,
    [o.id],
  );
  return {
    id: o.id,
    name: o.name,
    store: o.store,
    retailerId: o.retailer_id ?? null,
    locationId: o.location_id ?? null,
    kind: o.kind,
    visibility: o.visibility,
    status: o.status,
    deadline: iso(o.deadline),
    purchaseAt: iso(o.purchase_at),
    pickupAt: iso(o.pickup_at),
    pickupEnd: iso(o.pickup_end),
    pickupLocation: o.pickup_location,
    pickupLat: o.pickup_lat,
    pickupLng: o.pickup_lng,
    maxMembers: o.max_members,
    memberCount: Number(stats.member_count),
    organizerName: stats.organizer_name,
    organizerId: o.organizer_id,
    joined: !!stats.joined,
    myShares: Number(stats.my_shares),
    publishedAt: o.published_at ? iso(o.published_at) : null,
    organizerRating: await organizerRating(db, o.organizer_id),
    preview: stats.preview ?? "",
    demoPrices: !!stats.demo_prices,
    previewItems: previews.map((i) => ({
      name: i.name,
      category: i.category,
      priceCents: i.price_cents,
      sharesPerPack: i.shares_per_pack,
      unit: i.unit ?? null,
    })),
    cadence: o.cadence,
    revision: o.revision,
  };
}
export async function orderView(
  db: DB,
  o: any,
  uid: string,
): Promise<OrderView> {
  const its = await rows(
    db,
    `SELECT i.*,COALESCE((SELECT SUM(quantity) FROM share_claims c WHERE c.item_id=i.id),0) AS claimed,COALESCE((SELECT quantity FROM share_claims c WHERE c.item_id=i.id AND c.user_id=?),0) AS mine,
    COALESCE(so.availability='unavailable',FALSE) AS offer_unavailable,
    CASE WHEN s.retailer_id='costco' AND s.access_method='costco-online-reference'
      THEN p.source_product_id END AS benchmark_sku
    FROM order_items i LEFT JOIN store_offers so ON so.id=i.offer_id
    LEFT JOIN catalogue_products p ON p.id=i.catalogue_product_id
    LEFT JOIN catalogue_sources s ON s.id=p.source_id
    WHERE i.order_id=? ORDER BY i.name`,
    [uid, o.id],
  );
  const costcoOrder =
    o.retailer_id === "costco" ||
    (!o.retailer_id && o.store === "Costco");
  const items: Item[] = its.map((i) => {
    const claimed = Number(i.claimed),
      packs = Math.ceil(claimed / i.shares_per_pack);
    return {
      id: i.id,
      name: i.name,
      category: i.category,
      packLabel: i.pack_label,
      shareLabel: i.share_label,
      sharesPerPack: i.shares_per_pack,
      packCount: i.pack_count,
      priceCents: i.price_cents,
      originalPriceCents: i.original_price_cents,
      referenceShareCents: i.reference_share_cents,
      storage: i.storage,
      portioning: i.portioning,
      available: !!i.available,
      bought: !!i.bought,
      shortfallDecision: i.shortfall_decision,
      claimed,
      mine: Number(i.mine),
      remaining: i.pack_count * i.shares_per_pack - claimed,
      shareEstimateCents:
        o.organizer_id === uid
          ? estimate(i.price_cents, 1, i.shares_per_pack)
          : withMarkup(estimate(i.price_cents, 1, i.shares_per_pack)),
      shareCostCents: estimate(i.price_cents, 1, i.shares_per_pack),
      requiredPacks: packs,
      shortfall: packs * i.shares_per_pack - claimed,
      unit: i.unit ?? null,
      packUnits: i.pack_units ?? null,
      shareUnits: i.share_units ?? null,
      catalogKey: i.catalog_key ?? null,
      retailBenchmarkPackCents:
        costcoOrder && i.price_source !== "demo"
          ? costcoRetailBenchmark(
              {
                name: i.name,
                unit: i.unit,
                packUnits: i.pack_units,
                packLabel: i.pack_label,
              },
              i.benchmark_sku,
            )
          : null,
      offerId: i.offer_id ?? null,
      offerRevision:
        i.offer_revision === null ? null : Number(i.offer_revision),
      priceSource: i.price_source,
      offerUnavailable: !!i.offer_unavailable,
    };
  });
  // Buyers pay the marked-up price; the organizer pays Costco's at the store.
  const claimFor = (i: Item, quantity: number, buyer: string): Claim => ({
    itemId: i.id,
    name: i.name,
    shareLabel: i.shareLabel,
    quantity,
    estimateCents: !i.available
      ? 0
      : buyer === o.organizer_id
        ? estimate(i.priceCents, quantity, i.sharesPerPack)
        : withMarkup(estimate(i.priceCents, quantity, i.sharesPerPack)),
    available: i.available,
    portioning: i.portioning,
  });
  const financial = await quoteFor(db, o, uid);
  const myClaims = items
    .filter((i) => i.mine > 0)
    .map((i) => {
      const c = claimFor(i, i.mine, uid);
      const line = financial.details.lines.find((l) => l.itemId === i.id);
      return line
        ? { ...c, estimateCents: line.groceryCents + line.markupCents }
        : c;
    });
  const ms = await rows(
    db,
    `SELECT m.*,u.name,u.photo,(u.verified AND u.email LIKE '%@uvic.ca') AS university,(SELECT COUNT(*) FROM memberships mc JOIN orders oc ON oc.id=mc.order_id WHERE mc.user_id=u.id AND (mc.collected_at IS NOT NULL OR oc.organizer_id=u.id) AND oc.status='completed') AS completed FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.order_id=?`,
    [o.id],
  );
  // Demo account running its own group: show sample buyers' pickup codes so
  // one person can hand out every share.
  const demoOrganizer =
    o.organizer_id === uid &&
    o.status === "ready" &&
    !!(await first(db, "SELECT demo FROM users WHERE id=? AND demo=TRUE", [
      uid,
    ]));
  const members: Member[] = [];
  for (const m of ms) {
    if (o.organizer_id !== uid && m.user_id !== uid) continue;
    const cs = await rows(
      db,
      "SELECT c.item_id,c.quantity FROM share_claims c JOIN order_items i ON i.id=c.item_id WHERE i.order_id=? AND c.user_id=?",
      [o.id, m.user_id],
    );
    const claims = cs.map((c) =>
      claimFor(
        items.find((i) => i.id === c.item_id)!,
        c.quantity,
        m.user_id,
      ),
    );
    const demoCode =
      demoOrganizer && m.user_id !== uid && m.user_id.startsWith("demo-")
        ? (
            await first(
              db,
              "SELECT code FROM collection_tokens WHERE order_id=? AND user_id=? AND used_at IS NULL",
              [o.id, m.user_id],
            )
          )?.code
        : undefined;
    members.push({
      ...(demoCode ? { demoCode } : {}),
      userId: m.user_id,
      name: m.name,
      photo: m.photo,
      university: !!m.university,
      completed: Number(m.completed),
      attending: !!m.attending,
      arrived: !!m.arrived,
      packed: !!m.packed,
      collectedAt: m.collected_at ? iso(m.collected_at) : null,
      claims,
      estimateCents: claims.reduce((n, c) => n + c.estimateCents, 0),
      noShowAt: m.no_show_at ? iso(m.no_show_at) : null,
      ...(await ledger(
        db,
        o.id,
        m.user_id,
        claims.reduce((n, c) => n + c.estimateCents, 0),
        m.user_id === o.organizer_id,
      )),
    });
  }
  const rating = await first(
    db,
    "SELECT stars FROM ratings WHERE order_id=? AND buyer_id=?",
    [o.id, uid],
  );
  const ct = await first(
    db,
    "SELECT code FROM collection_tokens WHERE order_id=? AND user_id=? AND used_at IS NULL",
    [o.id, uid],
  );
  const funding = await first(
    db,
    "SELECT status, snapshot->>'$.cancellationReason' AS cancellationReason FROM funding_batches WHERE order_id=?",
    [o.id],
  );
  return {
    paymentFundingStatus: funding?.status,
    ...(o.status === "cancelled" && funding?.cancellationReason
      ? { deadlineCancellationReason: funding.cancellationReason }
      : {}),
    order: await summary(db, o, uid),
    items,
    myClaims,
    myEstimateCents: myClaims.reduce((n, c) => n + c.estimateCents, 0),
    myFeeCents: financial.mine?.serviceFeeCents ?? 0,
    ...(o.organizer_id === uid ? { payouts: await payoutSummary(db, o) } : {}),
    proof: await proofFor(db, o, uid),
    myRating: rating ? Number(rating.stars) : null,
    canRate:
      !rating &&
      o.organizer_id !== uid &&
      !!members.find((m) => m.userId === uid)?.collectedAt,
    mine: members.find((m) => m.userId === uid) ?? null,
    members: o.organizer_id === uid ? members : [],
    isOrganizer: o.organizer_id === uid,
    ...(o.organizer_id === uid ? { inviteToken: o.invite_token } : {}),
    ...(ct && o.status === "ready" ? { collectionCode: ct.code } : {}),
  };
}
export async function insertDraft(db: DB, b: OrderInput, uid: string) {
  const storeSnapshot = await validateLocation(db, b.retailerId, b.locationId);
  const oid = id(),
    raw = token();
  await execute(
    db,
    `INSERT INTO orders(id,organizer_id,name,store,retailer_id,location_id,kind,visibility,deadline,purchase_at,pickup_at,pickup_end,pickup_location,pickup_lat,pickup_lng,public_pickup,max_members,cadence,invite_hash,invite_token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      oid,
      uid,
      b.name,
      storeSnapshot ?? b.store,
      b.retailerId ?? null,
      b.locationId ?? null,
      b.kind,
      b.visibility,
      new Date(b.deadline),
      new Date(b.purchaseAt),
      new Date(b.pickupAt),
      new Date(b.pickupEnd),
      b.pickupLocation,
      b.pickupLat,
      b.pickupLng,
      true,
      b.maxMembers,
      b.cadence,
      hash(raw),
      raw,
    ],
  );
  await insertItems(db, oid, b.items, b.retailerId, b.locationId);
  await execute(db, "INSERT INTO memberships(order_id,user_id) VALUES(?,?)", [
    oid,
    uid,
  ]);
  return oid;
}
export async function insertItems(
  db: DB,
  oid: string,
  items: OrderInput["items"],
  retailerId: string | null = null,
  locationId: string | null = null,
) {
  for (const i of await resolveItems(db, items, retailerId, locationId))
    await execute(
      db,
      `INSERT INTO order_items(id,order_id,name,category,pack_label,share_label,shares_per_pack,pack_count,price_cents,original_price_cents,reference_share_cents,storage,portioning,unit,pack_units,share_units,catalog_key,catalogue_product_id,offer_id,offer_revision,price_observation_id,price_basis,price_source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id(),
        oid,
        i.name,
        i.category,
        i.packLabel,
        i.shareLabel,
        i.sharesPerPack,
        i.packCount,
        i.priceCents,
        i.priceCents,
        i.referenceShareCents,
        i.storage,
        i.portioning,
        i.unit ?? null,
        i.packUnits ?? null,
        i.shareUnits ?? null,
        i.catalogKey ?? null,
        i.catalogueProductId ?? null,
        i.offerId ?? null,
        i.offerRevision ?? null,
        i.priceObservationId ?? null,
        i.priceBasis ?? null,
        i.priceSource ?? (i.catalogKey ? "legacy" : "manual"),
      ],
    );
}
export function validateFuture(b: OrderInput) {
  if (Date.parse(b.deadline) <= Date.now())
    fail(400, "PAST_DEADLINE", "Choose a deadline in the future.");
}

/** Average buyer rating for an organizer, or null if nobody rated yet. */
export async function organizerRating(db: DB, organizerId: string) {
  const r = await first(
    db,
    "SELECT AVG(stars) AS average, COUNT(*) AS n FROM ratings WHERE organizer_id=?",
    [organizerId],
  );
  return Number(r.n)
    ? { average: Math.round(Number(r.average) * 10) / 10, count: Number(r.n) }
    : null;
}

/** Receipt and items photo, for the organizer and the group's members. */
async function proofFor(db: DB, o: any, uid: string) {
  const member =
    o.organizer_id === uid ||
    (await first(
      db,
      "SELECT 1 FROM memberships WHERE order_id=? AND user_id=?",
      [o.id, uid],
    ));
  if (!member) return null;
  const p = await first(db, "SELECT * FROM shopping_proofs WHERE order_id=?", [
    o.id,
  ]);
  return p
    ? {
        receiptPhoto: p.receipt_photo,
        itemsPhoto: p.items_photo,
        receiptTotalCents: p.receipt_total_cents,
        uploadedAt: iso(p.uploaded_at),
      }
    : null;
}
