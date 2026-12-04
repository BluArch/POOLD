import { z } from "zod";
const text = (max: number) => z.string().trim().min(1).max(max);
export const itemInput = z
  .object({
    name: text(100),
    category: text(40).default("Pantry"),
    packLabel: text(60),
    shareLabel: text(60),
    sharesPerPack: z.number().int().min(1).max(1000),
    packCount: z.number().int().min(1).max(100),
    priceCents: z.number().int().min(1).max(1000000),
    referenceShareCents: z
      .number()
      .int()
      .min(1)
      .max(1000000)
      .nullable()
      .default(null),
    storage: z.string().trim().max(180).default(""),
    portioning: z.string().trim().max(240).default(""),
    /** Optional structure: a pack of `packUnits` sealed units, `shareUnits` per share. */
    unit: z.string().trim().min(1).max(30).nullable().default(null),
    packUnits: z.number().int().min(1).max(10000).nullable().default(null),
    shareUnits: z.number().int().min(1).max(10000).nullable().default(null),
    catalogKey: z.string().trim().max(60).nullable().default(null),
    offerId: z.string().uuid().nullable().default(null),
    offerRevision: z.number().int().positive().nullable().default(null),
    demoEstimate: z.literal(true).optional(),
  })
  .superRefine((i, ctx) => {
    const given = [i.unit, i.packUnits, i.shareUnits].filter((v) => v !== null);
    if (given.length && given.length !== 3)
      ctx.addIssue({
        code: "custom",
        message: `${i.name}: give the unit, units per pack and units per share together.`,
      });
    if (i.packUnits !== null && i.shareUnits !== null) {
      if (i.shareUnits > i.packUnits)
        ctx.addIssue({
          code: "custom",
          message: `${i.name}: a share can’t be bigger than the whole pack.`,
        });
      else if (i.packUnits % i.shareUnits !== 0)
        ctx.addIssue({
          code: "custom",
          message: `${i.name}: ${i.packUnits} can’t be split evenly into shares of ${i.shareUnits}.`,
        });
      else if (i.sharesPerPack !== i.packUnits / i.shareUnits)
        ctx.addIssue({
          code: "custom",
          message: `${i.name}: shares per pack must be ${i.packUnits / i.shareUnits} (${i.packUnits} ÷ ${i.shareUnits}).`,
        });
    }
  });
export const orderInput = z
  .object({
    name: text(80),
    store: text(80),
    retailerId: z.string().trim().max(40).nullable().default(null),
    locationId: z.string().uuid().nullable().default(null),
    kind: z.enum(["community", "quick"]).default("community"),
    visibility: z.enum(["public", "private"]).default("public"),
    deadline: z.iso.datetime({ offset: true }),
    purchaseAt: z.iso.datetime({ offset: true }),
    pickupAt: z.iso.datetime({ offset: true }),
    pickupEnd: z.iso.datetime({ offset: true }),
    pickupLocation: text(160),
    pickupLat: z.number().min(-90).max(90).nullable().default(null),
    pickupLng: z.number().min(-180).max(180).nullable().default(null),
    publicPickup: z.literal(true),
    maxMembers: z.number().int().min(2).max(10).default(6),
    cadence: z.enum(["once", "weekly", "monthly"]).default("once"),
    items: z.array(itemInput).min(1).max(30),
  })
  .superRefine((b, ctx) => {
    if (!(
      Date.parse(b.deadline) <= Date.parse(b.purchaseAt) &&
      Date.parse(b.purchaseAt) <= Date.parse(b.pickupAt) &&
      Date.parse(b.pickupAt) < Date.parse(b.pickupEnd)
    ))
      ctx.addIssue({
        code: "custom",
        message:
          "Dates must follow deadline → purchase → pickup start → pickup end.",
      });
    if (b.kind === "quick" && b.items.length !== 1)
      ctx.addIssue({
        code: "custom",
        message: "A quick split must contain exactly one item.",
      });
    if ((b.pickupLat === null) !== (b.pickupLng === null))
      ctx.addIssue({
        code: "custom",
        message: "Provide both pickup coordinates or neither.",
      });
    if ((b.retailerId === null) !== (b.locationId === null))
      ctx.addIssue({
        code: "custom",
        message: "Choose both a store and branch.",
      });
  });
export const claimsInput = z
  .object({
    revision: z.number().int().positive(),
    attending: z.boolean(),
    claims: z
      .array(
        z.object({
          itemId: z.string().uuid(),
          quantity: z.number().int().min(0).max(100000),
        }),
      )
      .max(30),
  })
  .superRefine((b, c) => {
    if (b.claims.some((i) => i.quantity > 0) && !b.attending)
      c.addIssue({
        code: "custom",
        message: "Confirm that you can attend pickup.",
      });
    if (new Set(b.claims.map((i) => i.itemId)).size !== b.claims.length)
      c.addIssue({ code: "custom", message: "Choose each item only once." });
  });
export const profileInput = z
  .object({
    name: text(60),
    photo: z.string().max(180000).nullable().default(null),
  })
  .refine(
    (b) =>
      !b.photo ||
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo),
    "Choose a small PNG, JPEG or WebP photo.",
  );
/** Only UVic students can use POOLD. */
export const isUvicEmail = (email: string) =>
  /^[^@\s]+@uvic\.ca$/i.test(email.trim());

/** Buyers pay a 5% service fee to the organizer; organizers pay nothing in the app. */
export const FEE_RATE = 0.05;
export const feeFor = (sharesCents: number, organizer = false) =>
  organizer ? 0 : Math.round(sharesCents * FEE_RATE);

/*
 * POOLD's money model:
 * - Buyers pay the Costco price + 15% markup, then a 5% service fee on that
 *   total (the fee covers card processing).
 * - The organizer is reimbursed the Costco cost of buyers' shares before
 *   shopping, and earns max($50, 10% of that grocery cost) after hand-out.
 * - POOLD keeps the rest. That breaks even at about $333 for four paying members of groceries.
 */
export const MARKUP_RATE = 0.15;
export const REWARD_MIN_CENTS = 5000;
export const REWARD_RATE = 0.1;
export const BREAK_EVEN_CENTS = 33305;
/** Costco cost of some shares of a pack. */
export const shareCost = (
  priceCents: number,
  quantity: number,
  sharesPerPack: number,
) =>
  Math.floor(
    (priceCents * quantity + Math.floor(sharesPerPack / 2)) / sharesPerPack,
  );
/** What a buyer pays for shares that cost this much at Costco (before the fee). */
export const withMarkup = (costCents: number) =>
  Math.round((costCents * (100 + MARKUP_RATE * 100)) / 100);
/** The organizer's reward for a run with this much of buyers' groceries. */
export const organizerReward = (groceryCents: number) =>
  groceryCents > 0
    ? Math.max(REWARD_MIN_CENTS, Math.round(groceryCents * REWARD_RATE))
    : 0;

export const registerInput = z.object({
  name: z
    .string({ error: "Enter your display name." })
    .trim()
    .min(1, "Enter your display name.")
    .max(60, "Your display name must be 60 characters or fewer."),
  email: z
    .email({ error: "Enter your UVic email, like name@uvic.ca." })
    .max(254, "Your email address must be 254 characters or fewer.")
    .transform((s) => s.trim().toLowerCase())
    .refine(
      isUvicEmail,
      "POOLD is for UVic students. Use your @uvic.ca email.",
    ),
  password: z
    .string({ error: "Enter a password with at least 8 characters." })
    .min(8, "Your password must be at least 8 characters long.")
    .max(128, "Your password must be 128 characters or fewer."),
});
export const loginInput = z.object({
  email: z
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  password: z.string().min(1).max(128),
  native: z.boolean().optional(),
});
export type OrderInput = z.infer<typeof orderInput>;
export type ItemInput = z.infer<typeof itemInput>;
export type Status =
  | "draft"
  | "open"
  | "locked"
  | "shopping"
  | "ready"
  | "completed"
  | "cancelled";
export interface User {
  id: string;
  name: string;
  email: string;
  verified: boolean;
  university: boolean;
  photo: string | null;
  demo: boolean;
  completed: number;
  /** Your rating as an organizer. */
  rating: { average: number; count: number } | null;
  /** Missed pickups in the last 90 days. 3 blocks joining for 30 days. */
  noShows: number;
  /** When set, you can't join new groups until this time. */
  blockedUntil: string | null;
}
export interface AccountProfile extends User {
  organizerEarnings: {
    totalCents: number;
    recent: {
      orderId: string;
      orderName: string;
      amountCents: number;
      paidAt: string | null;
    }[];
  };
}
export interface OrderSummary {
  id: string;
  name: string;
  store: string;
  retailerId?: string | null;
  locationId?: string | null;
  kind: "community" | "quick";
  visibility: "public" | "private";
  status: Status;
  deadline: string;
  purchaseAt: string;
  pickupAt: string;
  pickupEnd: string;
  pickupLocation: string;
  pickupLat: number | null;
  pickupLng: number | null;
  maxMembers: number;
  memberCount: number;
  organizerName: string;
  organizerId: string;
  joined: boolean;
  /** Shares the signed-in user has claimed in this group. */
  myShares: number;
  /** When the group was published. */
  publishedAt: string | null;
  /** Organizer's average rating from buyers, and how many ratings. */
  organizerRating: { average: number; count: number } | null;
  preview: string;
  previewItems?: {
    name: string;
    category: string;
    priceCents: number;
    sharesPerPack: number;
    unit: string | null;
    priceSource?: "legacy" | "manual" | "demo" | "retailer";
  }[];
  demoPrices?: boolean;
  cadence: "once" | "weekly" | "monthly";
  revision: number;
}
export interface OrganizerProfile {
  id: string;
  name: string;
  photo: string | null;
  rating: User["rating"];
  reviews: { stars: number; comment: string; createdAt: string }[];
  page: number;
  hasMore: boolean;
}
export interface Item {
  id: string;
  name: string;
  category: string;
  packLabel: string;
  shareLabel: string;
  sharesPerPack: number;
  packCount: number;
  priceCents: number;
  originalPriceCents: number;
  referenceShareCents: number | null;
  storage: string;
  portioning: string;
  available: boolean;
  bought: boolean;
  shortfallDecision: "pending" | "proceed" | "skip";
  claimed: number;
  mine: number;
  remaining: number;
  /** Price of one share for the viewer: buyers see the marked-up price,
   * the organizer sees the Costco price (they pay for theirs at the store). */
  shareEstimateCents: number;
  /** Costco price of one share. */
  shareCostCents: number;
  shortfall: number;
  requiredPacks: number;
  unit: string | null;
  packUnits: number | null;
  shareUnits: number | null;
  catalogKey: string | null;
  /** Report's average retailer cost for the same quantity as one full pack, in fractional CAD cents. */
  retailBenchmarkPackCents?: number | null;
  offerId: string | null;
  offerRevision: number | null;
  priceSource?: "legacy" | "manual" | "demo" | "retailer";
  /** The linked catalogue offer is out of stock at the group's branch. */
  offerUnavailable?: boolean;
}
export interface Retailer {
  id: string;
  name: string;
  country: string;
  locationCount: number;
}
export interface StoreLocation {
  id: string;
  retailerId: string;
  name: string;
  address: string;
  city: string;
  region: string;
  channel: string;
  verifiedAt: string | null;
}
export interface CatalogueResult {
  id: string;
  offerId: string | null;
  revision: number | null;
  retailerId: string;
  locationId: string;
  name: string;
  brand: string | null;
  category: string;
  packLabel: string;
  unit: string | null;
  packUnits: number | null;
  unitDetail: string | null;
  priceCents: number;
  priceBasis: "pack" | "each" | "100g" | "kg" | "100ml" | "litre";
  availability: "unknown" | "available" | "unavailable";
  observedAt: string | null;
  priceSource: "demo" | "retailer" | "online-reference";
}
export interface CataloguePage {
  items: CatalogueResult[];
  nextCursor: string | null;
}
export interface Claim {
  itemId: string;
  name: string;
  shareLabel: string;
  quantity: number;
  estimateCents: number;
  available: boolean;
  portioning: string;
}
export interface Member {
  userId: string;
  /** Demo only: a sample buyer's pickup code, so one account can run a group. */
  demoCode?: string;
  name: string;
  university: boolean;
  photo: string | null;
  completed: number;
  attending: boolean;
  arrived: boolean;
  packed: boolean;
  collectedAt: string | null;
  claims: Claim[];
  /** Cost of the shares themselves. */
  estimateCents: number;
  /** 5% service fee for the organizer (0 for the organizer's own shares). */
  feeCents: number;
  /** Set when the member missed pickup and the grace period ended. */
  noShowAt: string | null;
  /** Test-mode money paid for these shares, minus refunds. No real money moves. */
  paidCents: number;
  /** Still to pay (estimate minus what's paid); 0 when settled. */
  dueCents: number;
  /** Payments and refunds, newest first. */
  payments: Payment[];
  /** Legacy hold summary; scheduled payments always return null. */
  hold: Hold | null;
}
/** Money held on a buyer's card when shares close, charged when shopping starts. */
export interface Hold {
  status: "authorized" | "failed" | "captured" | "released";
  amountCents: number;
  cardBrand: string | null;
  cardLast4: string | null;
  /** Why it failed, e.g. "Card declined". */
  reason: string | null;
  /** A failed hold must be fixed before this time, or the shares drop. */
  retryUntil: string | null;
}
/** The buyer's saved test card. Only brand and last four digits are kept. */
export interface SavedCard {
  brand: string;
  last4: string;
}
export interface Payment {
  id: string;
  kind: "payment" | "refund";
  amountCents: number;
  createdAt: string;
  ref: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  note: string | null;
}
export interface OrderView {
  paymentFundingStatus?: string;
  /** Shared explanation recorded when the deadline passes without a fundable run. */
  deadlineCancellationReason?: string;
  order: OrderSummary;
  items: Item[];
  myClaims: Claim[];
  myEstimateCents: number;
  mine: Member | null;
  members: Member[];
  inviteToken?: string;
  collectionCode?: string;
  isOrganizer: boolean;
  /** Service fee on your shares (0 if you organize this group). */
  myFeeCents: number;
  /** Organizer only: money held by POOLD and what's been released to them. */
  payouts?: PayoutSummary;
  /** Receipt and items photo, uploaded after shopping. */
  proof: ShoppingProof | null;
  /** Your rating for this group's organizer, if you gave one. */
  myRating: number | null;
  /** True if you can still rate (picked up, not rated). */
  canRate: boolean;
}
export interface PayoutSummary {
  /** Amount missing after markup and service fees are applied to reward and payment costs. */
  fundingShortfallCents?: number;
  /** Minimum promised by this run's frozen reward policy. */
  rewardMinimumCents?: number;
  /** Held on buyers' cards, not charged yet. */
  authorizedCents: number;
  /** Charged to buyers, minus refunds. */
  collectedCents: number;
  releasedCents: number;
  heldCents: number;
  /** Member grocery funding, paid before shopping. */
  groceryCents: number;
  /** max($50, 10% of groceryCents), paid after hand-out. */
  rewardCents: number;
  releases: {
    /** "fees" is the organizer's reward. */
    kind: "shopping" | "fees";
    amountCents: number;
    createdAt: string;
  }[];
}
export interface ShoppingProof {
  receiptPhoto: string;
  itemsPhoto: string;
  receiptTotalCents: number;
  uploadedAt: string;
}
export const MAX_PROOF_PHOTO_DATA_LENGTH = 1_400_000;
export const photoData = z
  .string()
  .regex(
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/,
    "Choose a PNG, JPEG or WebP photo.",
  )
  .max(MAX_PROOF_PHOTO_DATA_LENGTH, "That photo is too large. Choose a smaller one.");
export const proofInput = z.object({
  receiptPhoto: photoData,
  itemsPhoto: photoData,
  receiptTotalCents: z
    .number()
    .int()
    .min(1, "Enter the receipt total.")
    .max(1_000_000),
});
export const ratingInput = z.object({
  stars: z.number().int().min(1, "Choose 1 to 5 stars.").max(5),
  comment: z.string().trim().max(280).default(""),
});
export interface ProductRequest {
  id: string;
  name: string;
  note: string;
  votes: number;
  voted: boolean;
  target: number;
  /** True when the signed-in user created this request. */
  mine: boolean;
  /** Group the request belongs to, or null for a community-wide suggestion. */
  orderId: string | null;
  status: "open" | "added" | "declined";
  creatorName: string;
}
export interface Update {
  id: string;
  orderId: string | null;
  message: string;
  seen: boolean;
  createdAt: string;
}
export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}
export const money = (cents: number) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(
    cents / 100,
  );
export const STATUS_LABELS: Record<Status, string> = {
  draft: "Draft",
  open: "Open",
  locked: "Shares locked",
  shopping: "Shopping",
  ready: "Ready for pickup",
  completed: "Completed",
  cancelled: "Cancelled",
};
export const PICKUP_PLACES = [
  { name: "UVic SUB main lobby", lat: 48.4649, lng: -123.3089 },
  { name: "McPherson Library entrance", lat: 48.4635, lng: -123.3096 },
  { name: "CARSA main entrance", lat: 48.4683, lng: -123.3106 },
];

export const emailCodeInput = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the six-digit verification code."),
  native: z.boolean().optional(),
});
export interface EmailVerification {
  delivery: "none" | "pending" | "smtp" | "outbox" | "failed";
  expiresAt: string | null;
  resendAt: string | null;
  remainingAttempts: number;
  message: string;
}

/* ---------- Item categories, units and the shared-item catalog ---------- */

export const CATEGORIES = [
  "Pantry",
  "Canned goods",
  "Noodles & pasta",
  "Snacks",
  "Drinks & coffee",
  "Breakfast",
  "Household",
  "Personal care",
] as const;

/** "1 box", "6 boxes": units are stored in the singular. */
export const plural = (n: number, unit: string): string => {
  if (["g", "kg", "mL", "L"].includes(unit)) return `${n} ${unit}`;
  if (n === 1) return `${n} ${unit}`;
  if (/(s|x|ch|sh)$/.test(unit)) return `${n} ${unit}es`;
  if (/[^aeiou]y$/.test(unit)) return `${n} ${unit.slice(0, -1)}ies`;
  return `${n} ${unit}s`;
};

/** Every whole share size that splits a pack evenly, e.g. 24 → 1, 2, 3, 4, 6, 8, 12, 24. */
export const shareSizes = (packUnits: number) =>
  Array.from({ length: packUnits }, (_, i) => i + 1).filter(
    (n) => packUnits % n === 0,
  );

export interface CatalogItem {
  key: string;
  name: string;
  category: (typeof CATEGORIES)[number];
  /** Singular name of one sealed unit inside the pack, e.g. "can". */
  unit: string;
  /** How many sealed units are in one Costco pack. */
  packUnits: number;
  /** Extra detail about each unit, e.g. "796 mL each". */
  unitDetail: string;
  priceCents: number;
  /** Walmart Victoria price for one unit, used as the comparison price. */
  walmartUnitCents: number;
  storage: string;
  /** Suggested share size when the item is picked. */
  suggestedShare: number;
}

const DRY = "Store at room temperature. Keep sealed until opened.";

/**
 * Sealed multipacks that can be split without opening anything.
 * Prices: Costco.ca (Langford warehouse) and Walmart.ca (Victoria Hillside),
 * checked October 29, 2026. Organizers can update a price if it changed.
 */
export const CATALOG: CatalogItem[] = [
  {
    key: "kd-24",
    name: "Kraft Dinner Original",
    category: "Pantry",
    unit: "box",
    packUnits: 24,
    unitDetail: "200 g each",
    priceCents: 2099,
    walmartUnitCents: 167,
    storage: DRY,
    suggestedShare: 4,
  },
  {
    key: "kd-cups-12",
    name: "Kraft Dinner snack cups",
    category: "Pantry",
    unit: "cup",
    packUnits: 12,
    unitDetail: "58 g each",
    priceCents: 1999,
    walmartUnitCents: 197,
    storage: DRY,
    suggestedShare: 3,
  },
  {
    key: "oats-2",
    name: "Quaker Quick Oats",
    category: "Breakfast",
    unit: "bag",
    packUnits: 2,
    unitDetail: "2.58 kg each",
    priceCents: 1099,
    walmartUnitCents: 1024,
    storage: DRY,
    suggestedShare: 1,
  },
  {
    key: "aylmer-tomatoes-8",
    name: "Aylmer diced tomatoes",
    category: "Canned goods",
    unit: "can",
    packUnits: 8,
    unitDetail: "796 mL each",
    priceCents: 1799,
    walmartUnitCents: 298,
    storage: DRY,
    suggestedShare: 2,
  },
  {
    key: "green-giant-corn-12",
    name: "Green Giant Niblets corn",
    category: "Canned goods",
    unit: "can",
    packUnits: 12,
    unitDetail: "341 mL each",
    priceCents: 2099,
    walmartUnitCents: 188,
    storage: DRY,
    suggestedShare: 3,
  },
  {
    key: "sapporo-24",
    name: "Sapporo Ichiban noodles",
    category: "Noodles & pasta",
    unit: "pack",
    packUnits: 24,
    unitDetail: "100 g each",
    priceCents: 2799,
    walmartUnitCents: 99,
    storage: DRY,
    suggestedShare: 6,
  },
  {
    key: "rice-krispies-54",
    name: "Rice Krispies Squares",
    category: "Snacks",
    unit: "bar",
    packUnits: 54,
    unitDetail: "22 g each, individually wrapped",
    priceCents: 1299,
    walmartUnitCents: 43,
    storage: DRY,
    suggestedShare: 9,
  },
  {
    key: "welchs-60",
    name: "Welch’s Fruit Snacks",
    category: "Snacks",
    unit: "pouch",
    packUnits: 60,
    unitDetail: "22 g each",
    priceCents: 1899,
    walmartUnitCents: 40,
    storage: DRY,
    suggestedShare: 10,
  },
  {
    key: "motts-74",
    name: "Mott’s Fruitsations",
    category: "Snacks",
    unit: "pouch",
    packUnits: 74,
    unitDetail: "23 g each",
    priceCents: 1699,
    walmartUnitCents: 35,
    storage: DRY,
    suggestedShare: 37,
  },
  {
    key: "goldfish-24",
    name: "Goldfish Cheddar snack packs",
    category: "Snacks",
    unit: "bag",
    packUnits: 24,
    unitDetail: "43 g each",
    priceCents: 1399,
    walmartUnitCents: 76,
    storage: DRY,
    suggestedShare: 6,
  },
  {
    key: "dole-peach-20",
    name: "Dole diced peach cups",
    category: "Snacks",
    unit: "cup",
    packUnits: 20,
    unitDetail: "107 mL each",
    priceCents: 1699,
    walmartUnitCents: 99,
    storage: DRY,
    suggestedShare: 4,
  },
  {
    key: "quaker-yogourt-40",
    name: "Quaker Yogourt granola bars",
    category: "Snacks",
    unit: "bar",
    packUnits: 40,
    unitDetail: "35 g each, individually wrapped",
    priceCents: 1499,
    walmartUnitCents: 57,
    storage: DRY,
    suggestedShare: 10,
  },
  {
    key: "nutri-grain-40",
    name: "Kellogg’s Nutri-Grain bars",
    category: "Snacks",
    unit: "bar",
    packUnits: 40,
    unitDetail: "37 g each, individually wrapped",
    priceCents: 1799,
    walmartUnitCents: 43,
    storage: DRY,
    suggestedShare: 10,
  },
  {
    key: "clif-10",
    name: "Clif Bar, Crunchy Peanut Butter",
    category: "Snacks",
    unit: "bar",
    packUnits: 10,
    unitDetail: "68 g each, individually wrapped",
    priceCents: 1499,
    walmartUnitCents: 148,
    storage: DRY,
    suggestedShare: 5,
  },
  {
    key: "coke-32",
    name: "Coca-Cola",
    category: "Drinks & coffee",
    unit: "can",
    packUnits: 32,
    unitDetail: "355 mL each",
    priceCents: 2499,
    walmartUnitCents: 69,
    storage: DRY,
    suggestedShare: 8,
  },
  {
    key: "mccafe-4",
    name: "McCafé Premium Roast ground coffee",
    category: "Drinks & coffee",
    unit: "bag",
    packUnits: 4,
    unitDetail: "340 g each",
    priceCents: 3999,
    walmartUnitCents: 1165,
    storage: "Store in a cool, dry place. Keep sealed until opened.",
    suggestedShare: 1,
  },
  {
    key: "ziploc-large-3",
    name: "Ziploc large freezer bags",
    category: "Household",
    unit: "box",
    packUnits: 3,
    unitDetail: "50 bags each",
    priceCents: 2399,
    walmartUnitCents: 1558,
    storage: "Keep dry.",
    suggestedShare: 1,
  },
  {
    key: "ziploc-sandwich-4",
    name: "Ziploc sandwich bags",
    category: "Household",
    unit: "box",
    packUnits: 4,
    unitDetail: "150 bags each",
    priceCents: 2099,
    walmartUnitCents: 972,
    storage: "Keep dry.",
    suggestedShare: 1,
  },
  {
    key: "lysol-toilet-4",
    name: "Lysol toilet bowl cleaner",
    category: "Household",
    unit: "bottle",
    packUnits: 4,
    unitDetail: "946 mL each",
    priceCents: 1999,
    walmartUnitCents: 729,
    storage: "Keep upright, away from children.",
    suggestedShare: 1,
  },
  {
    key: "dove-16",
    name: "Dove Original bar soap",
    category: "Personal care",
    unit: "bar",
    packUnits: 16,
    unitDetail: "106 g each",
    priceCents: 1999,
    walmartUnitCents: 199,
    storage: "Keep dry.",
    suggestedShare: 4,
  },
  {
    key: "sensodyne-4",
    name: "Sensodyne whitening toothpaste",
    category: "Personal care",
    unit: "tube",
    packUnits: 4,
    unitDetail: "145 mL each",
    priceCents: 2299,
    walmartUnitCents: 750,
    storage: "Room temperature.",
    suggestedShare: 1,
  },
  {
    key: "crest-scope-5",
    name: "Crest + Scope toothpaste",
    category: "Personal care",
    unit: "tube",
    packUnits: 5,
    unitDetail: "170 mL each",
    priceCents: 1549,
    walmartUnitCents: 704,
    storage: "Room temperature.",
    suggestedShare: 1,
  },
  {
    key: "listerine-2",
    name: "Listerine Total Care Zero mouthwash",
    category: "Personal care",
    unit: "bottle",
    packUnits: 2,
    unitDetail: "1.5 L each",
    priceCents: 1499,
    walmartUnitCents: 1198,
    storage: "Room temperature.",
    suggestedShare: 1,
  },
  {
    key: "head-shoulders-2",
    name: "Head & Shoulders Classic Clean shampoo",
    category: "Personal care",
    unit: "bottle",
    packUnits: 2,
    unitDetail: "950 mL each",
    priceCents: 1749,
    walmartUnitCents: 1790,
    storage: "Room temperature.",
    suggestedShare: 1,
  },
];

/** Default member instructions for handing out sealed units. */
export const portioningFor = (shareUnits: number, unit: string) =>
  unit === "g" || unit === "mL"
    ? `Measure ${plural(shareUnits, unit)} per share into clean containers. Confirm the purchased quantity.`
    : `Give ${plural(shareUnits, unit)} per share. Don’t open the packaging.`;

/** Builds the item fields the API needs from a pack and share size. */
export const itemFromUnits = (b: {
  name: string;
  category: string;
  unit: string;
  packUnits: number;
  shareUnits: number;
  unitDetail?: string;
  priceCents: number;
  walmartUnitCents?: number | null;
  packCount: number;
  storage: string;
  catalogKey?: string | null;
  offerId?: string | null;
  offerRevision?: number | null;
  demoEstimate?: boolean;
}): ItemInput => ({
  name: b.name,
  category: b.category,
  unit: b.unit,
  packUnits: b.packUnits,
  shareUnits: b.shareUnits,
  catalogKey: b.catalogKey ?? null,
  offerId: b.offerId ?? null,
  offerRevision: b.offerRevision ?? null,
  ...(b.demoEstimate ? { demoEstimate: true as const } : {}),
  packLabel:
    `${plural(b.packUnits, b.unit)}${b.unitDetail ? ` (${b.unitDetail})` : ""}`.slice(
      0,
      60,
    ),
  shareLabel: plural(b.shareUnits, b.unit).slice(0, 60),
  sharesPerPack: b.packUnits / b.shareUnits,
  packCount: b.packCount,
  priceCents: b.priceCents,
  referenceShareCents: b.walmartUnitCents
    ? b.walmartUnitCents * b.shareUnits
    : null,
  storage: b.storage,
  portioning: portioningFor(b.shareUnits, b.unit),
});

/* ---------- Product requests ---------- */
export const requestInput = z.object({
  name: z.string().trim().min(1).max(100),
  note: z.string().trim().max(300).default(""),
  catalogueProductId: z.string().uuid().optional(),
});

/**
 * Plain-language description of what one share holds, for any item:
 * { share: "1 share = 4 boxes (200 g each)", pack: "6 shares from each pack of 24 boxes" }.
 */
export const describeShare = (i: {
  shareLabel: string;
  packLabel: string;
  sharesPerPack: number;
  unit?: string | null;
  packUnits?: number | null;
  shareUnits?: number | null;
}) => {
  const detail = i.packLabel.match(/\((.*)\)/)?.[1];
  const packName = i.packLabel.replace(/\s*\(.*\)\s*$/, "");
  return {
    share: `1 share = ${i.shareLabel}${detail ? ` (${detail})` : ""}`,
    pack: `${i.sharesPerPack} share${i.sharesPerPack === 1 ? "" : "s"} from each pack of ${packName}`,
  };
};

/** "2 shares = 8 boxes" when the unit is known, otherwise "2 × 6 eggs". */
export const claimText = (
  quantity: number,
  i: { shareLabel: string; unit?: string | null; shareUnits?: number | null },
) =>
  i.unit && i.shareUnits
    ? `${quantity} share${quantity === 1 ? "" : "s"} = ${plural(quantity * i.shareUnits, i.unit)}`
    : `${quantity} share${quantity === 1 ? "" : "s"} × ${i.shareLabel}`;

const emailField = z
  .email({ error: "Enter a valid email address, like name@example.com." })
  .max(254)
  .transform((s) => s.toLowerCase());
export const forgotPasswordInput = z.object({ email: emailField });
export const resetPasswordInput = z.object({
  email: emailField,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the six-digit code from your email."),
  password: z
    .string({ error: "Enter a password with at least 8 characters." })
    .min(8, "Your password must be at least 8 characters long.")
    .max(128, "Your password must be 128 characters or fewer."),
  native: z.boolean().optional(),
});

/** Shared scheduled-payment state for the demo and Stripe sandbox. No card holds. */
export interface PaymentWorkflow {
  provider: "demo" | "stripe_test";
  livePaymentsEnabled: false;
  policyVersion: string;
  cardReady: boolean;
  approval: string;
  status: string;
  viable: boolean;
  issues: string[];
  warnings: string[];
  quote: null | {
    groceryCents: number;
    markupCents: number;
    serviceFeeCents: number;
    feeTaxCents: number;
    totalCents: number;
    fingerprint: string;
    deadline: string;
    lines: {
      itemId: string;
      name: string;
      quantity: number;
      groceryCents: number;
      markupCents: number;
      totalCents: number;
    }[];
  };
  retry: null | {
    id: string;
    status: string;
    amountCents: number;
    fingerprint: string;
    until: string;
  };
  instructions: {
    id: string;
    status: string;
    total_cents: number;
    refunded_cents: number;
    purpose: string;
  }[];
  offers: { id: string; name: string; itemId: string; remaining: number }[];
  takeoverUntil: string | null;
  supplements: {
    id: string;
    name: string;
    quantity: number;
    amountCents: number;
    fingerprint: string;
    groceryCents: number;
    markupCents: number;
    serviceFeeCents: number;
    status: string;
  }[];
  supplementProposals: {
    id: string;
    item_id: string;
    new_price_cents: number;
    status: string;
  }[];
  organizer: null | {
    outstandingAdvances?: {
      orderId: string;
      name: string;
      canSimulateReturn: boolean;
      remainingCents: number;
    }[];
    advanceRecovery?: null | {
      amount_cents: number;
      recovered_cents: number;
      status: string;
    };
    groceryCents: number;
    rewardCents: number;
    revision: number;
    confirmationNeeded: boolean;
    payouts: { purpose: string; amount_cents: number; status: string }[];
  };
}
