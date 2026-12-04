import React from "react";
import { View, Text } from "react-native";
import {
  type Item,
  type OrderView,
  money,
  describeShare,
  shareCost,
  withMarkup,
} from "@poold/contracts";
import { organizerClaimFunding } from "@poold/contracts/funding";
import { palette as P, type, shadow } from "../theme";
import { styles } from "./ui";
import { ItemIcon } from "./ItemIcon";
import { QuantityStepper } from "./Sections";
import { ShareBar, Badge } from "./Market";
/** Buyers pay Costco's price + 15%; the organizer pays Costco's at the store. */
export const estimateFor = (i: Item, quantity: number, organizer = false) => {
  if (!i.available) return 0;
  const cost = shareCost(i.priceCents, quantity, i.sharesPerPack);
  return organizer ? cost : withMarkup(cost);
};
export function selectionFunding(
  view: OrderView,
  quantity?: (id: string) => number,
) {
  if (!view.isOrganizer) return null;
  return organizerClaimFunding(
    view.items
      .filter((i) => i.available && i.shortfallDecision !== "skip")
      .map((i) => ({ ...i, selected: quantity?.(i.id) ?? i.mine })),
    view.order.maxMembers,
  );
}

export interface SavingsSummary {
  savingsCents: number;
  comparedShares: number;
  selectedShares: number;
}

/** Saving on one share vs. the retailer average, when the item has a real match. */
export const shareSaving = (i: Item) =>
  i.available && i.retailBenchmarkPackCents != null
    ? Math.round(i.retailBenchmarkPackCents / i.sharesPerPack - i.shareEstimateCents)
    : 0;

export function basketSavings(
  items: Item[],
  lines: { itemId: string; quantity: number; goodsCents: number }[],
): SavingsSummary {
  let savings = 0;
  let comparedShares = 0;
  let selectedShares = 0;
  const itemsById = new Map(items.map((item) => [item.id, item]));
  for (const { itemId, quantity, goodsCents } of lines) {
    const item = itemsById.get(itemId);
    if (!item?.available || item.shortfallDecision === "skip" || quantity <= 0)
      continue;
    selectedShares += quantity;
    if (item.retailBenchmarkPackCents == null) continue;
    comparedShares += quantity;
    const equivalentRetailCost =
      (item.retailBenchmarkPackCents * quantity) / item.sharesPerPack;
    savings += equivalentRetailCost - goodsCents;
  }
  return {
    savingsCents: Math.sign(savings) * Math.round(Math.abs(savings)),
    comparedShares,
    selectedShares,
  };
}

export function ReceiptSavings({ summary }: { summary?: SavingsSummary }) {
  if (!summary?.selectedShares) return null;
  const { savingsCents, comparedShares, selectedShares } = summary;
  if (!comparedShares)
    return (
      <Text style={styles.muted}>Retailer comparison unavailable for these shares.</Text>
    );
  const amount = money(Math.abs(savingsCents));
  return (
    <View style={{ gap: 2 }} accessibilityLiveRegion="polite">
      <View style={[styles.between, { gap: 8 }]}>
        <Text style={[styles.label, { flex: 1 }]}>
          {savingsCents < 0 ? "Estimated extra cost" : "Estimated savings"}{" "}
          before service fee
        </Text>
        {savingsCents > 0 ? (
          <Badge tone="good">{amount}</Badge>
        ) : (
          <Text style={styles.label}>{amount}</Text>
        )}
      </View>
      <Text style={styles.muted}>
        {comparedShares === selectedShares
          ? "Compared with the November 2026 retailer average."
          : `November 2026 retailer comparison covers ${comparedShares} of ${selectedShares} shares.`}
      </Text>
    </View>
  );
}

export function ReceiptLine({
  name,
  category,
  cost,
}: {
  name: string;
  category?: string;
  cost: string;
  dark?: boolean;
}) {
  return (
    <View style={[styles.row, { gap: 10 }]}>
      <ItemIcon item={{ name, category }} size={26} />
      <Text style={[type.body, { flex: 1 }]} numberOfLines={2}>
        {name}
      </Text>
      <Text style={type.label}>{cost}</Text>
    </View>
  );
}
export function ShareItemCard({
  item: i,
  quantity,
  onChange,
  organizer = false,
}: {
  item: Item;
  organizer?: boolean;
  quantity: number;
  onChange: (q: number) => void;
}) {
  const others = Math.max(0, i.claimed - i.mine),
    total = i.packCount * i.sharesPerPack,
    left = Math.max(0, total - others - quantity);
  const saving = organizer ? 0 : shareSaving(i);
  return (
    <View style={[styles.card, { gap: 12, opacity: i.available ? 1 : 0.55 }]}>
      <View style={[styles.row, { alignItems: "flex-start" }]}>
        <ItemIcon item={i} size={52} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={type.item}>{i.name}</Text>
          <Text style={type.mono}>{describeShare(i).share}</Text>
          <View
            style={[styles.row, { gap: 6, flexWrap: "wrap", marginTop: 2 }]}
          >
            <Text style={[type.label, { fontSize: 16 }]}>
              {money(i.shareEstimateCents)}
              <Text style={type.mono}> /share</Text>
            </Text>
            {saving > 0 && <Badge tone="good">{`Save ${money(saving)}`}</Badge>}
          </View>
          <Text style={type.mono}>
            {money(organizer ? i.priceCents : withMarkup(i.priceCents))} /pack
            {organizer
              ? " · store cost"
              : " · includes 15% markup; 5% service fee at approval"}
          </Text>
          {i.priceSource === "demo" && (
            <Text style={styles.muted}>Class-project demo estimate</Text>
          )}
        </View>
      </View>
      <ShareBar others={others} yours={quantity} total={total} />
      <View style={styles.between}>
        <Text style={[type.mono, { flex: 1 }]}>
          {!i.available
            ? "Unavailable"
            : left === 0
              ? "All shares taken"
              : `${left} of ${total} left`}
          {i.priceCents !== i.originalPriceCents ? " · Price changed" : ""}
        </Text>
        <QuantityStepper
          label={i.name}
          value={quantity}
          max={i.available ? i.remaining + i.mine : 0}
          onChange={onChange}
        />
      </View>
    </View>
  );
}
/** Sticky cart at the bottom of the screen while choosing shares. */
export function ReceiptPanel({
  items,
  quantity,
  total,
  fee = 0,
  organizerFunding,
  savings,
  action,
  children,
}: {
  items: Item[];
  quantity: (id: string) => number;
  total: number;
  fee?: number;
  organizerFunding: ReturnType<typeof selectionFunding>;
  savings?: SavingsSummary;
  action: React.ReactNode;
  children?: React.ReactNode;
}) {
  const shares = items.reduce((n, i) => n + quantity(i.id), 0);
  return (
    <View
      style={{
        backgroundColor: P.paper,
        borderRadius: 24,
        padding: 14,
        gap: 10,
        borderWidth: 1,
        borderColor: P.line,
        ...shadow,
        shadowOpacity: 0.14,
      }}
    >
      <View style={styles.between}>
        <View style={{ flex: 1 }}>
          <Text style={type.mono}>
            {shares
              ? `${shares} ${shares === 1 ? "share" : "shares"}${fee ? ` + ${money(fee)} fee (5%)` : ""} · ${organizerFunding ? "you pay at the store" : "review and approve for group closure"}`
              : "Tap + to add a share"}
          </Text>
          <Text accessibilityLiveRegion="polite" style={type.total}>
            {money(total + fee)}
          </Text>
        </View>
      </View>
      {organizerFunding && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {organizerFunding.additionalCents > 0
            ? `Leave ${money(organizerFunding.additionalCents)} more for buyers to reach the ${money(organizerFunding.targetCents)} target. Choose fewer shares for yourself or add items to the group.`
            : `Your selection leaves about ${money(organizerFunding.buyerCents)} for buyers to claim. The group target is ${money(organizerFunding.targetCents)}.`}
        </Text>
      )}
      <ReceiptSavings summary={savings} />
      {children}
      {action}
    </View>
  );
}
