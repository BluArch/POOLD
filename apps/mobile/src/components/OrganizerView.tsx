import { fundingStatusLabel, PaymentWorkflowPanel } from "./PaymentWorkflow";
import { draftFunding } from "@poold/contracts/funding";
import { DraftFundingNotice } from "./DraftFundingNotice";
import { ScanPickup } from "./PickupQr";
import { GroupPolicy } from "./GroupPolicy";
import React, { useEffect, useState } from "react";
import { View, Text, Share, Pressable, Image, Platform } from "react-native";
import { ImageManipulator, SaveFormat, type ImageRef } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Ionicons } from "@expo/vector-icons";
import * as ExpoLinking from "expo-linking";
import { router } from "expo-router";
import {
  type OrderView,
  type Item,
  type Member,
  type Status,
  type ProductRequest,
  money,
  MAX_PROOF_PHOTO_DATA_LENGTH,
  describeShare,
  REWARD_MIN_CENTS,
} from "@poold/contracts";
import { api, post } from "../api";
import {
  Button,
  Field,
  Check,
  Choice,
  styles,
  ErrorText,
  useAction,
  useResource,
  when,
  CurrencyField,
} from "./ui";
import { ItemIcon } from "./ItemIcon";
import { ReceiptLine } from "./Receipt";
import { palette as P, type, brand, fonts } from "../theme";
import { Badge, ShareBar } from "./Market";
import { RequestCard } from "./RequestList";
import { DirectionsButton } from "./MemberView";
import {
  ItemEditor,
  type ItemDraft,
  emptyDraft,
  draftProblems,
  draftToInput,
  OutOfStockTag,
} from "./ItemEditor";
import { DateTimeField, roundUp } from "./Pickers";
import { useSession } from "../session";
import { Collapsible, ProgressBar } from "./Sections";

const STEPS = ["Shares", "Shop", "Hand out"];

const neededItems = (v: OrderView) =>
  v.items.filter((i) => i.available && i.claimed > 0);
const bagsOf = (v: OrderView) =>
  v.members.filter((m) => m.claims.some((c) => c.available && c.quantity > 0));

/** Which step the order is on. */
function currentStep(v: OrderView) {
  switch (v.order.status) {
    case "open":
      return 0;
    case "locked":
    case "shopping":
      return 1;
    case "ready":
      return 2;
    case "completed":
      return 3;
    default:
      return 0;
  }
}

/** What the organizer sees: one step at a time, with the next action at the bottom. */
export function OrganizerView({
  view: v,
  refresh,
  onMyShare,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
  /** Switch to the My share view so the organizer can add their own share. */
  onMyShare?: () => void;
}) {
  const o = v.order;
  const current = currentStep(v);
  const [viewing, setViewing] = useState(Math.min(current, 2));
  useEffect(() => setViewing(Math.min(current, 2)), [current]);

  if (o.status === "draft") return <DraftReview view={v} refresh={refresh} />;
  if (v.deadlineCancellationReason)
    return (
      <RepeatGroup orderId={o.id} title="Repeat with new shares" />
    );
  if (o.status === "cancelled")
    return (
      <>
        <View style={styles.note}>
          <Text style={styles.h3}>This group was cancelled.</Text>
          <Text style={styles.muted}>Members were notified.</Text>
        </View>
        <PaymentWorkflowPanel view={v} refresh={refresh} />
        <RepeatGroup orderId={o.id} />
      </>
    );

  const readOnly = viewing < Math.min(current, 2);
  return (
    <>
      {(o.status !== "locked" || viewing !== 1) && (
        <PaymentWorkflowPanel view={v} refresh={refresh} />
      )}
      <StepBar current={current} viewing={viewing} onSelect={setViewing} />
      {!readOnly && o.status === "open" && <GroupPolicy stage="collect" />}
      {!readOnly && o.status === "shopping" && <GroupPolicy stage="shop" />}
      {!readOnly && o.status === "ready" && <GroupPolicy stage="handout" />}
      {readOnly && (
        <View style={[styles.note, styles.row, { gap: 10 }]}>
          <Ionicons name="eye-outline" size={20} color={P.ink} />
          <Text style={[styles.text, { flex: 1 }]}>
            Looking back at {STEPS[viewing].toLowerCase()}. Nothing can be
            changed here.
          </Text>
        </View>
      )}
      {o.status === "completed" && viewing === 2 ? (
        <Done view={v} />
      ) : viewing === 0 ? (
        <CollectStep
          view={v}
          refresh={refresh}
          readOnly={readOnly}
          onMyShare={onMyShare}
        />
      ) : viewing === 1 ? (
        <ShopStep view={v} refresh={refresh} readOnly={readOnly} />
      ) : (
        <HandOutStep view={v} refresh={refresh} readOnly={readOnly} />
      )}
      {o.status !== "completed" && (
        <Advance
          view={v}
          to="cancelled"
          label="Cancel group"
          warning="This ends the group for everyone."
          refresh={refresh}
        />
      )}
      <RepeatGroup orderId={o.id} />
    </>
  );
}

/**
 * The three organizer steps as one bar. Finished steps can be tapped to look
 * back at them; the current step is highlighted; later steps are locked.
 */
function StepBar({
  current,
  viewing,
  onSelect,
}: {
  current: number;
  viewing: number;
  onSelect: (i: number) => void;
}) {
  const active = Math.min(current, STEPS.length - 1);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {STEPS.map((label, i) => {
          const done = i < current;
          const isCurrent = i === active && current < STEPS.length;
          const selected = i === viewing;
          const locked = i > active;
          return (
            <Pressable
              key={label}
              accessibilityRole="tab"
              accessibilityState={{ selected, disabled: locked }}
              accessibilityLabel={`Step ${i + 1}, ${label}${done ? ", done" : isCurrent ? ", now" : ", later"}`}
              disabled={locked}
              onPress={() => onSelect(i)}
              style={{
                flex: 1,
                borderRadius: 14,
                paddingVertical: 10,
                paddingHorizontal: 8,
                gap: 4,
                alignItems: "center",
                backgroundColor: selected ? brand.greenDark : P.paper,
                borderWidth: 1.5,
                borderColor: selected ? brand.greenDark : P.line,
                opacity: locked ? 0.5 : 1,
              }}
            >
              <View
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: selected
                    ? P.white
                    : done
                      ? brand.greenSoft
                      : P.track,
                }}
              >
                {done ? (
                  <Ionicons
                    name="checkmark"
                    size={15}
                    color={brand.greenDeep}
                  />
                ) : locked ? (
                  <Ionicons name="lock-closed" size={12} color={P.muted} />
                ) : (
                  <Text style={[type.label, { fontSize: 12 }]}>{i + 1}</Text>
                )}
              </View>
              <Text
                style={[
                  type.label,
                  { fontSize: 13, color: selected ? P.white : P.ink },
                ]}
              >
                {label}
              </Text>
              <Text
                style={[
                  type.mono,
                  { fontSize: 11, color: selected ? brand.greenSoft : P.muted },
                ]}
              >
                {done ? "Done · view" : isCurrent ? "Now" : "Later"}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Confirm-then-run button for moving the order to its next status. */
function Advance({
  view: v,
  to,
  label,
  warning,
  refresh,
  disabled = false,
  blocker,
}: {
  view: OrderView;
  to: Status;
  label: string;
  warning: string;
  refresh: () => Promise<void>;
  disabled?: boolean;
  blocker?: string;
}) {
  const a = useAction(),
    [confirm, setConfirm] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      {!!blocker && <Text style={styles.muted}>{blocker}</Text>}
      {confirm ? (
        <View style={styles.note}>
          <Text style={styles.h3}>{label}?</Text>
          <Text style={styles.muted}>{warning}</Text>
          <ErrorText message={a.error} />
          <Button
            danger={to === "cancelled"}
            disabled={a.busy}
            onPress={() =>
              void a.run(async () => {
                await post(`/orders/${v.order.id}/status`, { status: to });
                setConfirm(false);
                await refresh();
              })
            }
          >
            {a.busy ? "Working…" : `Yes, ${label.toLowerCase()}`}
          </Button>
          <Button secondary onPress={() => setConfirm(false)}>
            Go back
          </Button>
        </View>
      ) : (
        <Button
          secondary={to === "cancelled"}
          danger={to === "cancelled"}
          disabled={disabled}
          onPress={() => setConfirm(true)}
        >
          {label}
        </Button>
      )}
    </View>
  );
}

function StepHeader({ title, detail }: { title: string; detail: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.h2}>{title}</Text>
      <Text style={styles.muted}>{detail}</Text>
    </View>
  );
}

/* ---------- Step 1: collect shares ---------- */
function CollectStep({
  view: v,
  refresh,
  readOnly,
  onMyShare,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
  readOnly: boolean;
  onMyShare?: () => void;
}) {
  const o = v.order;
  const myShare = v.myClaims.some((c) => c.available && c.quantity > 0);
  return (
    <>
      {!readOnly && !myShare && (
        <View style={[styles.card, { gap: 8 }]}>
          <Text style={styles.h3}>Shopping for yourself too?</Text>
          <Text style={styles.text}>
            Your shares are optional. If you choose any, you’ll pay for them at
            the store.
          </Text>
          {onMyShare && (
            <Button secondary icon="add" onPress={onMyShare}>
              Choose my shares
            </Button>
          )}
        </View>
      )}
      <StepHeader
        title="Collecting shares"
        detail={
          readOnly ? "Shares are closed." : `Open until ${when(o.deadline)}`
        }
      />
      <View style={styles.card}>
        <View style={styles.between}>
          <Text style={styles.text}>Members joined</Text>
          <Text style={styles.h3}>
            {o.memberCount} of {o.maxMembers}
          </Text>
        </View>
        <ProgressBar value={o.memberCount} total={o.maxMembers} />
      </View>
      <MoneyCard view={v} />
      <View style={[styles.card, { gap: 16 }]}>
        <Text style={styles.label}>Shares claimed</Text>
        {v.items.map((i) => {
          const capacity = i.packCount * i.sharesPerPack;
          return (
            <View key={i.id} style={{ gap: 6 }}>
              <View style={styles.between}>
                <ItemIcon item={i} size={26} />
                <Text style={[styles.h3, { flex: 1 }]}>{i.name}</Text>
                <Text style={styles.text}>
                  {i.claimed} / {capacity} shares
                </Text>
              </View>
              <Text style={styles.muted}>{describeShare(i).share}</Text>
              <ShareBar
                others={Math.max(0, i.claimed - i.mine)}
                yours={i.mine}
                total={capacity}
              />
              <Text style={styles.muted}>
                {i.claimed === 0
                  ? "No shares yet."
                  : i.shortfall > 0
                    ? `${i.shortfall} more to fill the last pack`
                    : "Packs full"}
              </Text>
            </View>
          );
        })}
      </View>
      <Collapsible
        title="Who’s in"
        summary={`${v.members.length} member${v.members.length === 1 ? "" : "s"}`}
      >
        {v.members.length === 0 && (
          <Text style={styles.muted}>Nobody has joined yet.</Text>
        )}
        {v.members.map((m) => (
          <View key={m.userId} style={{ gap: 2 }}>
            <Text style={styles.text}>
              {m.name}
              {m.university ? " · Verified UVic" : ""}
            </Text>
            <Text style={styles.muted}>
              {m.claims.map((c) => `${c.quantity} × ${c.name}`).join(", ") ||
                "No shares"}{" "}
              · {m.attending ? "Pickup confirmed" : "Pickup not confirmed"}
            </Text>
            {m.userId !== v.order.organizerId && m.estimateCents > 0 && (
              <PaidBadge member={m} />
            )}
          </View>
        ))}
      </Collapsible>
      {!readOnly && o.kind === "community" && (
        <AddItems view={v} refresh={refresh} />
      )}
      {!readOnly && <InviteTools view={v} />}
      {!readOnly && <DemoBuyers view={v} refresh={refresh} />}
      {!readOnly && (
        <Advance
          view={v}
          to="locked"
          label="Lock share selections"
          warning="Members can’t change their shares after this. Only current approved baskets are charged at the scheduled deadline. Grocery funds must be accessible before shopping."
          refresh={refresh}
          disabled={Date.parse(o.deadline) > Date.now()}
          blocker={
            Date.parse(o.deadline) > Date.now()
              ? `Shares close at ${when(o.deadline)}, the time buyers approved.`
              : undefined
          }
        />
      )}
    </>
  );
}

/** Add items while shares are open, including ones members asked for. */
function AddItems({
  view: v,
  refresh,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
}) {
  const r = useResource<ProductRequest[]>(`/orders/${v.order.id}/requests`);
  const waiting = r.data?.filter((q) => q.status === "open") ?? [];
  const answered = r.data?.filter((q) => q.status !== "open") ?? [];
  const [adding, setAdding] = useState<string | null>(null);
  // Open the list by itself once requests arrive and some are waiting.
  const [requestsOpen, setRequestsOpen] = useState(false);
  useEffect(() => {
    if (waiting.length) setRequestsOpen(true);
  }, [waiting.length]);
  const done = async () => {
    setAdding(null);
    await Promise.all([refresh(), r.refresh()]);
  };
  return (
    <>
      <Collapsible
        title="Member requests"
        summary={
          waiting.length
            ? `${waiting.length} waiting for you`
            : "Nothing waiting"
        }
        open={requestsOpen}
        onToggle={setRequestsOpen}
      >
        {r.data?.length === 0 && (
          <Text style={styles.muted}>No requests yet.</Text>
        )}
        {[...waiting, ...answered].map((q) => (
          <RequestCard
            key={q.id}
            request={q}
            refresh={r.refresh}
            showTarget={false}
            canVote={false}
          >
            {q.status === "open" &&
              (adding === q.id ? (
                <AddItemForm
                  view={v}
                  requestId={q.id}
                  initialSearch={q.name}
                  onDone={done}
                  onCancel={() => setAdding(null)}
                />
              ) : (
                <DeclineOrAdd
                  view={v}
                  requestId={q.id}
                  onAdd={() => setAdding(q.id)}
                  onDone={done}
                />
              ))}
          </RequestCard>
        ))}
      </Collapsible>
      <Collapsible
        title="Add an item"
        summary="Members can claim it right away"
        open={adding === "new"}
        onToggle={(o) => setAdding(o ? "new" : null)}
      >
        <AddItemForm view={v} onDone={done} onCancel={() => setAdding(null)} />
      </Collapsible>
    </>
  );
}

function DeclineOrAdd({
  view: v,
  requestId,
  onAdd,
  onDone,
}: {
  view: OrderView;
  requestId: string;
  onAdd: () => void;
  onDone: () => Promise<void>;
}) {
  const a = useAction();
  return (
    <>
      <View style={[styles.row, { gap: 8 }]}>
        <View style={{ flex: 1 }}>
          <Button onPress={onAdd}>Add to group</Button>
        </View>
        <View style={{ flex: 1 }}>
          <Button
            secondary
            disabled={a.busy}
            onPress={() =>
              void a.run(async () => {
                await post(
                  `/orders/${v.order.id}/requests/${requestId}/decline`,
                );
                await onDone();
              })
            }
          >
            Not this time
          </Button>
        </View>
      </View>
      <ErrorText message={a.error} />
    </>
  );
}

function AddItemForm({
  view: v,
  requestId,
  initialSearch,
  onDone,
  onCancel,
}: {
  view: OrderView;
  requestId?: string;
  initialSearch?: string;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const a = useAction(),
    [draft, setDraft] = useState<ItemDraft>(emptyDraft());
  const problems = draftProblems(draft);
  return (
    <View style={[styles.note, { backgroundColor: P.paper, padding: 0 }]}>
      <ItemEditor
        title={requestId ? "Choose the item to add" : "New item"}
        value={draft}
        onChange={setDraft}
        initialSearch={initialSearch}
        retailerId={v.order.retailerId ?? null}
        locationId={v.order.locationId ?? null}
      />
      <ErrorText message={a.error} />
      <Button
        disabled={a.busy || problems.length > 0}
        onPress={() =>
          void a.run(async () => {
            await post(`/orders/${v.order.id}/items`, {
              item: draftToInput(draft),
              ...(requestId ? { requestId } : {}),
            });
            setDraft(emptyDraft());
            await onDone();
          })
        }
      >
        {a.busy ? "Adding…" : "Add to group"}
      </Button>
      {draft.chosen && problems.length > 0 && (
        <Text style={styles.muted}>{problems.join(" ")}</Text>
      )}
      <Button secondary onPress={onCancel}>
        Cancel
      </Button>
    </View>
  );
}

/** Demo account only: sample buyers fill the packs so one person can show a whole run. */
function DemoBuyers({
  view: v,
  refresh,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
}) {
  const s = useSession(),
    a = useAction();
  if (!s.user?.demo || v.order.status !== "open") return null;
  return (
    <View style={[styles.note, { gap: 8 }]}>
      <Text style={styles.label}>Demo</Text>
      <Text style={styles.text}>
        Sample buyers will claim all remaining shares. If you want any for
        yourself, choose them before adding sample buyers.
      </Text>
      <ErrorText message={a.error} />
      <Button
        secondary
        icon="people-outline"
        disabled={a.busy}
        onPress={() =>
          void a.run(async () => {
            await post(`/orders/${v.order.id}/demo-buyers`, {});
            await refresh();
          })
        }
      >
        {a.busy ? "Adding…" : "Add sample buyers"}
      </Button>
    </View>
  );
}

function InviteTools({ view: v }: { view: OrderView }) {
  const a = useAction(),
    [email, setEmail] = useState("");
  if (!v.inviteToken) return null;
  const link = ExpoLinking.createURL(`/order/${v.order.id}`, {
    queryParams: { invite: v.inviteToken },
  });
  return (
    <Collapsible title="Invite people" summary="Link or email">
      <Text selectable style={styles.muted}>
        {link}
      </Text>
      <Button
        secondary
        onPress={() =>
          void a.run(() =>
            Share.share({ message: `Join ${v.order.name}: ${link}` }),
          )
        }
      >
        Share invite link
      </Button>
      <Field
        label="Invite by email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
      />
      <Button
        secondary
        disabled={a.busy || !email.trim()}
        onPress={() =>
          void a.run(async () => {
            await post(`/orders/${v.order.id}/invite`, { email });
            setEmail("");
          })
        }
      >
        Send invitation
      </Button>
      <ErrorText message={a.error} />
    </Collapsible>
  );
}

/* ---------- Step 2: shop ---------- */
function ShopStep({
  view: v,
  refresh,
  readOnly,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
  readOnly: boolean;
}) {
  const o = v.order;
  const needed = neededItems(v);
  const notNeeded = v.items.filter((i) => !(i.available && i.claimed > 0));
  const bought = needed.filter((i) => i.bought).length;
  const pending = needed.filter(
    (i) => i.shortfall > 0 && i.shortfallDecision === "pending",
  ).length;
  const shopping = o.status === "shopping";
  const shortfall = v.payouts?.fundingShortfallCents ?? 0;

  return (
    <>
      <StepHeader
        title="Shopping list"
        detail={
          shopping
            ? "Tick items as they go in the cart."
            : "Start when you’re at the store."
        }
      />
      <MoneyCard view={v} />
      {shopping && (
        <View style={styles.card}>
          <View style={styles.between}>
            <Text style={styles.text}>In the cart</Text>
            <Text style={styles.h3}>
              {bought} of {needed.length}
            </Text>
          </View>
          <ProgressBar value={bought} total={needed.length} />
        </View>
      )}
      {needed.map((i) => (
        <ShopItem
          key={`${i.id}-${i.priceCents}-${i.available}`}
          item={i}
          view={v}
          refresh={refresh}
          readOnly={readOnly}
        />
      ))}
      {notNeeded.length > 0 && (
        <Collapsible
          title="Not on the list"
          summary={`${notNeeded.length} item${notNeeded.length === 1 ? "" : "s"} with no shares or unavailable`}
        >
          {notNeeded.map((i) => (
            <ShopItem
              key={`${i.id}-${i.priceCents}-${i.available}`}
              item={i}
              view={v}
              refresh={refresh}
              readOnly={readOnly}
            />
          ))}
        </Collapsible>
      )}
      {!readOnly && o.status === "locked" && (
        <>
          <PaymentWorkflowPanel view={v} refresh={refresh} />
          <Advance
            view={v}
            to="shopping"
            label="Start shopping"
            warning="The complete grocery payout must already be confirmed. Starting shopping does not charge members again."
            refresh={refresh}
            disabled={
              pending > 0 ||
              needed.length === 0 ||
              v.paymentFundingStatus !== "funded"
            }
            blocker={
              v.paymentFundingStatus === "approval_needed" && shortfall > 0
                ? `Buyers claimed ${money(v.payouts?.groceryCents ?? 0)} in groceries. The markup and service fees fell ${money(shortfall)} short of covering the reward and payment costs. Repeat the list as a draft to give buyers a new deadline to claim enough groceries.`
                : pending > 0
                  ? `Decide what to do with ${pending} unfilled pack${pending === 1 ? "" : "s"} first.`
                  : needed.length === 0
                    ? "Nothing to buy. Select Cancel group to end this run."
                    : undefined
            }
          />
        </>
      )}
      {!readOnly && shopping && (
        <>
          {needed.length > 0 && (
            <Collapsible title="Report a store price difference">
              <StorePriceAdjustment
                orderId={o.id}
                items={needed}
                refresh={refresh}
              />
            </Collapsible>
          )}
          {bought === needed.length && (
            <ProofUpload view={v} refresh={refresh} />
          )}
          <Advance
            view={v}
            to="ready"
            label="Done shopping"
            warning="Pickup opens and members get their codes. They’ll see your receipt and photo."
            refresh={refresh}
            disabled={bought < needed.length || !v.proof}
            blocker={
              bought < needed.length
                ? `${needed.length - bought} item${needed.length - bought === 1 ? "" : "s"} left to buy`
                : !v.proof
                  ? "Upload the receipt and a photo of the items first."
                  : undefined
            }
          />
        </>
      )}
    </>
  );
}

function ShopItem({
  item: i,
  view: v,
  refresh,
  readOnly,
}: {
  item: Item;
  view: OrderView;
  refresh: () => Promise<void>;
  readOnly: boolean;
}) {
  const a = useAction();
  const shopping = v.order.status === "shopping";
  const patch = (change: object) =>
    a.run(async () => {
      await api(`/orders/${v.order.id}/items/${i.id}`, {
        method: "PATCH",
        body: JSON.stringify(change),
      });
      await refresh();
    });
  const onList = i.available && i.claimed > 0;
  const [confirmOut, setConfirmOut] = useState(false);
  const canMarkOut = shopping && onList && !readOnly && !i.bought;
  return (
    <View
      style={{
        borderWidth: 1.5,
        borderColor: shopping && i.bought ? brand.greenDark : P.line,
        borderRadius: 18,
        backgroundColor: shopping && i.bought ? brand.greenSoft : P.paper,
        padding: 14,
        gap: 8,
      }}
    >
      <View style={styles.row}>
        <ItemIcon item={i} size={48} />
        <View style={{ flex: 1 }}>
          {shopping && onList && !readOnly ? (
            <Check
              label={`${i.requiredPacks} × ${i.name}: pack of ${i.packLabel}`}
              value={i.bought}
              onChange={(bought) => void patch({ bought })}
              disabled={a.busy}
            />
          ) : (
            <Text style={styles.h3}>
              {onList ? `${i.requiredPacks} × ` : ""}
              {i.name}
              {onList ? `: pack of ${i.packLabel}` : ""}
            </Text>
          )}
        </View>
      </View>
      <Text style={styles.muted}>
        {i.claimed} share{i.claimed === 1 ? "" : "s"} committed ·{" "}
        {money(i.priceCents)} per pack
        {i.priceSource === "demo" ? " · class-project demo estimate" : ""}
      </Text>
      {!i.available && (
        <View style={{ alignSelf: "flex-start" }}>
          <OutOfStockTag />
        </View>
      )}
      {canMarkOut && !confirmOut && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Mark ${i.name} out of stock`}
          onPress={() => setConfirmOut(true)}
          disabled={a.busy}
          hitSlop={6}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            minHeight: 32,
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Ionicons name="flag-outline" size={14} color={P.muted} />
          <Text
            style={{
              fontFamily: fonts.label,
              fontSize: 13,
              color: P.ink,
              textDecorationLine: "underline",
            }}
          >
            Report out of stock
          </Text>
        </Pressable>
      )}
      {canMarkOut && confirmOut && (
        <View style={styles.note}>
          <Text style={styles.h3}>Mark {i.name} out of stock?</Text>
          <Text style={styles.muted}>
            Everyone with shares of it is told right away and refunded for them.
            You can’t undo this.
          </Text>
          <Button
            danger
            disabled={a.busy}
            onPress={() => void patch({ available: false })}
          >
            {a.busy ? "Working…" : "Yes, it’s out of stock"}
          </Button>
          <Button secondary onPress={() => setConfirmOut(false)}>
            Go back
          </Button>
        </View>
      )}
      {i.shortfall > 0 && i.available && !readOnly && (
        <View style={styles.note}>
          <Text style={styles.text}>
            {i.shortfall} share{i.shortfall === 1 ? "" : "s"} unclaimed in the
            last pack. Buy it anyway (you keep the extra) or skip?
          </Text>
          <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
            <Choice
              label="Buy anyway"
              selected={i.shortfallDecision === "proceed"}
              onPress={() => void patch({ shortfallDecision: "proceed" })}
            />
            <Choice
              label="Skip item"
              selected={i.shortfallDecision === "skip"}
              onPress={() => void patch({ shortfallDecision: "skip" })}
            />
          </View>
        </View>
      )}
      {!!i.storage && <Text style={styles.muted}>{i.storage}</Text>}
      <ErrorText message={a.error} />
    </View>
  );
}

function StorePriceAdjustment({
  orderId,
  items,
  refresh,
}: {
  orderId: string;
  items: Item[];
  refresh: () => Promise<void>;
}) {
  const [itemId, setItemId] = useState("");
  const [priceCents, setPriceCents] = useState<number | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const item = items.find((i) => i.id === itemId);
  const action = useAction();
  const save = async () => {
    if (!item || !priceCents || priceCents === item.priceCents) return;
    if (priceCents > item.priceCents) {
      await post(`/orders/${orderId}/supplement-propose`, {
        itemId,
        priceCents,
      });
      setConfirmation(
        `Buyer approval requested for ${item.name} at ${money(priceCents)} per pack.`,
      );
    } else {
      await api(`/orders/${orderId}/items/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({ priceCents }),
      });
      setConfirmation(`Updated ${item.name} to ${money(priceCents)} per pack.`);
    }
    setItemId("");
    setPriceCents(null);
    await refresh();
  };
  return (
    <>
      <Text style={styles.label}>Which item has a different price?</Text>
      {items.map((i) => (
        <Choice
          key={i.id}
          label={`${i.name} · ${money(i.priceCents)} per pack`}
          selected={i.id === itemId}
          onPress={() => {
            setItemId(i.id);
            setPriceCents(i.priceCents);
            setConfirmation("");
          }}
        />
      ))}
      {item && (
        <>
          <CurrencyField
            label="Store price per pack (CAD)"
            valueCents={priceCents}
            onChangeCents={setPriceCents}
          />
          <Button
            secondary
            disabled={
              action.busy || !priceCents || priceCents === item.priceCents
            }
            onPress={() => void action.run(save)}
          >
            {priceCents && priceCents > item.priceCents
              ? "Request buyer approval for increase"
              : "Update pack price"}
          </Button>
        </>
      )}
      {!!confirmation && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {confirmation}
        </Text>
      )}
      <ErrorText message={action.error} />
    </>
  );
}

/* ---------- Step 3: hand out ---------- */
function HandOutStep({
  view: v,
  refresh,
  readOnly,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
  readOnly: boolean;
}) {
  const o = v.order;
  const bags = bagsOf(v);
  // A no-show counts as dealt with: the organizer keeps that bag.
  const collected = bags.filter((m) => m.collectedAt || m.noShowAt).length;
  return (
    <>
      <StepHeader
        title="Hand out"
        detail={`${o.pickupLocation} · ${when(o.pickupAt)} – ${when(o.pickupEnd)}`}
      />
      <DirectionsButton order={o} />
      <MoneyCard view={v} />
      <View style={styles.card}>
        <View style={styles.between}>
          <Text style={styles.text}>Bags handed out</Text>
          <Text style={styles.h3}>
            {collected} of {bags.length}
          </Text>
        </View>
        <ProgressBar value={collected} total={bags.length} />
      </View>
      {bags.map((m) => (
        <HandOutBag
          key={m.userId}
          member={m}
          view={v}
          refresh={refresh}
          readOnly={readOnly}
        />
      ))}
      {o.status === "ready" && bags.length > 0 && collected === bags.length && (
        <Celebrate
          title="Every bag is handed out"
          body="All pickup codes were confirmed. Finish the group to wrap up."
        />
      )}
      {!readOnly && o.status === "ready" && (
        <Advance
          view={v}
          to="completed"
          label="Finish group"
          warning="This moves the group to Done."
          refresh={refresh}
          disabled={collected < bags.length}
          blocker={
            collected < bags.length
              ? `${bags.length - collected} bag${bags.length - collected === 1 ? "" : "s"} still to hand out.`
              : undefined
          }
        />
      )}
    </>
  );
}

function HandOutBag({
  member: m,
  view: v,
  refresh,
  readOnly,
}: {
  member: Member;
  view: OrderView;
  refresh: () => Promise<void>;
  readOnly: boolean;
}) {
  const a = useAction(),
    [code, setCode] = useState("");
  const holdUntil = Date.parse(v.order.pickupEnd) + 24 * 3600000;
  const missed = Date.now() > Date.parse(v.order.pickupEnd);
  const [confirmNoShow, setConfirmNoShow] = useState(false);
  const status = m.collectedAt
    ? `Collected · ${when(m.collectedAt)}`
    : m.noShowAt
      ? "No-show · bag and payment are yours"
      : missed
        ? "Missed pickup · holding the bag"
        : m.arrived
          ? "Here now · waiting for handoff"
          : m.attending
            ? "Not here yet"
            : "Not here yet · pickup not confirmed";
  return (
    <Collapsible
      title={m.name}
      summary={`${status}${m.userId === v.order.organizerId ? " · Your own bag" : m.dueCents > 0 ? ` · Owes ${money(m.dueCents)}` : " · Paid"}`}
      defaultOpen={!m.collectedAt}
    >
      <View style={styles.row}>
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: P.chalk,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={[type.label, { color: P.chalkText }]}>
            {m.name
              .split(" ")
              .map((n) => n[0])
              .slice(0, 2)
              .join("")}
          </Text>
        </View>
        <Text style={[styles.h3, { flex: 1 }]}>{m.name}</Text>
        {m.userId !== v.order.organizerId && <PaidBadge member={m} />}
      </View>
      {m.claims
        .filter((c) => c.available && c.quantity > 0)
        .map((c) => (
          <ReceiptLine
            key={c.itemId}
            name={`${c.name} ×${c.quantity}`}
            category={v.items.find((i) => i.id === c.itemId)?.category}
            cost={money(c.estimateCents)}
          />
        ))}
      <Text style={styles.muted}>{money(m.estimateCents)} estimated</Text>
      {m.collectedAt ? (
        <Badge tone="good">Handed out</Badge>
      ) : m.noShowAt ? (
        <Badge tone="urgent">No-show</Badge>
      ) : (
        !readOnly && (
          <>
            <Field
              label={`${m.name}’s pickup code`}
              keyboardType="number-pad"
              inputMode="numeric"
              maxLength={7}
              autoCorrect={false}
              value={code}
              onChangeText={(t) => setCode(t.replace(/[^\d ]/g, ""))}
              placeholder="6 digits from their phone"
            />
            <ScanPickup orderId={v.order.id} userId={m.userId} onCode={setCode} />
            {!!m.demoCode && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setCode(m.demoCode!)}
                hitSlop={6}
              >
                <Text style={[type.mono, { color: P.carrot }]}>
                  {`Demo: their code is ${m.demoCode.replace(/^(\d{3})(\d{3})$/, "$1 $2")}. Tap to fill it in.`}
                </Text>
              </Pressable>
            )}
            <Button
              disabled={a.busy || !code.trim()}
              onPress={() =>
                void a.run(async () => {
                  await post(`/orders/${v.order.id}/collect`, {
                    code,
                    userId: m.userId,
                  });
                  setCode("");
                  await refresh();
                })
              }
            >
              Confirm handoff
            </Button>
            {missed && m.userId !== v.order.organizerId && (
              <View style={[styles.note, { gap: 8 }]}>
                {Date.now() < holdUntil ? (
                  <Text style={styles.text}>
                    {m.name.split(" ")[0]} missed the pickup window. Hold their
                    bag until {when(new Date(holdUntil).toISOString())} in case
                    they come late. After that you can mark a no-show.
                  </Text>
                ) : confirmNoShow ? (
                  <>
                    <Text style={styles.text}>
                      Mark {m.name.split(" ")[0]} as a no-show? You keep the
                      items and their payment, and they get a no-show mark.
                    </Text>
                    <Button
                      danger
                      disabled={a.busy}
                      onPress={() =>
                        void a.run(async () => {
                          await post(`/orders/${v.order.id}/no-show`, {
                            userId: m.userId,
                          });
                          await refresh();
                        })
                      }
                    >
                      Yes, mark no-show
                    </Button>
                    <Button secondary onPress={() => setConfirmNoShow(false)}>
                      Not yet
                    </Button>
                  </>
                ) : (
                  <Button
                    secondary
                    danger
                    onPress={() => setConfirmNoShow(true)}
                  >
                    Mark as no-show
                  </Button>
                )}
                <Text
                  accessibilityRole="link"
                  onPress={() => router.push("/policies")}
                  style={[type.label, { color: P.carrot, fontSize: 13 }]}
                >
                  No-show policy
                </Text>
              </View>
            )}
          </>
        )
      )}
      <ErrorText message={a.error} />
    </Collapsible>
  );
}

function Done({ view: v }: { view: OrderView }) {
  const bags = bagsOf(v);
  return (
    <Celebrate
      title="Group complete!"
      body={`${bags.length} bag${bags.length === 1 ? "" : "s"} handed out and every code confirmed. Thanks for organizing.`}
    >
      <View style={[styles.row, { gap: 8, alignSelf: "stretch" }]}>
        {[
          [String(bags.length), "Bags"],
          [String(v.members.length), "Members"],
          [money(v.payouts?.rewardCents ?? 0), "Your reward"],
        ].map(([n, label]) => (
          <View
            key={label}
            style={{
              flex: 1,
              backgroundColor: P.white,
              borderRadius: 14,
              padding: 10,
              alignItems: "center",
            }}
          >
            <Text style={[type.total, { fontSize: 20 }]}>{n}</Text>
            <Text style={type.mono}>{label}</Text>
          </View>
        ))}
      </View>
    </Celebrate>
  );
}

/** Big "you finished this step" frame. */
function Celebrate({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <View
      style={[
        styles.card,
        {
          alignItems: "center",
          gap: 10,
          paddingVertical: 24,
          backgroundColor: brand.greenSoft,
        },
      ]}
    >
      <View
        style={{
          width: 68,
          height: 68,
          borderRadius: 34,
          backgroundColor: brand.greenDark,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Ionicons name="checkmark-done" size={36} color={P.white} />
      </View>
      <Text style={[type.title, { fontSize: 26, textAlign: "center" }]}>
        {title}
      </Text>
      <Text style={[styles.text, { textAlign: "center" }]}>{body}</Text>
      {children}
    </View>
  );
}

/** Money members have paid in, so the organizer knows what they can spend. */
function MoneyCard({ view: v }: { view: OrderView }) {
  const buyers = v.members.filter(
    (m) => m.userId !== v.order.organizerId && m.estimateCents > 0,
  );
  const expected = buyers.reduce((n, m) => n + m.estimateCents + m.feeCents, 0);
  const p = v.payouts;
  const open = v.order.status === "open";
  const locked = v.order.status === "locked";
  return (
    <View style={[styles.card, { gap: 10 }]}>
      <View style={styles.between}>
        <View style={{ flex: 1 }}>
          <Text style={styles.text}>
            {open
              ? "Buyers’ shares"
              : locked
                ? fundingStatusLabel(
                    v.paymentFundingStatus,
                    (p?.fundingShortfallCents ?? 0) > 0,
                  )
                : "Money collected"}
          </Text>
          <Text style={type.mono}>
            {open
              ? "Nothing is charged while shares are open"
              : "Grocery and reward funding are tracked separately"}
          </Text>
        </View>
        <Text style={styles.h3}>
          {open
            ? money(expected)
            : locked
              ? `${money(p?.collectedCents ?? 0)} of ${money(expected)}`
              : money(p?.collectedCents ?? 0)}
        </Text>
      </View>
      {!open && (
        <ProgressBar
          value={locked ? (p?.collectedCents ?? 0) : (p?.collectedCents ?? 0)}
          total={Math.max(expected, 1)}
        />
      )}
      {p && p.groceryCents > 0 && (
        <View style={{ gap: 6 }}>
          <View style={styles.between}>
            <Text style={[type.mono, { flex: 1 }]}>
              For buyers’ groceries (Costco price)
              {!open && !locked ? "" : ", paid before shopping"}
            </Text>
            <Text style={type.label}>{money(p.groceryCents)}</Text>
          </View>
          <View style={styles.between}>
            <Text style={[type.mono, { flex: 1 }]}>
              {v.order.status === "completed"
                ? "Completion reward (see payout status above)"
                : "Your reward, after hand-out"}
            </Text>
            <Text style={[type.label, { color: brand.greenDeep }]}>
              {money(p.rewardCents)}
            </Text>
          </View>
          {!open && !locked && (
            <View style={styles.between}>
              <Text style={type.mono}>Released to you so far</Text>
              <Text style={type.label}>{money(p.releasedCents)}</Text>
            </View>
          )}
          <Text style={[type.mono, { fontSize: 12 }]}>
            {`Reward = ${money(p?.rewardMinimumCents ?? REWARD_MIN_CENTS)} or 10% of buyers’ groceries, whichever is more.`}
          </Text>
        </View>
      )}
      <Text style={[type.mono, { fontSize: 12 }]}>
        You pay for any personal shares at the store.
      </Text>
    </View>
  );
}

function PaidBadge({ member: m }: { member: Member }) {
  if (m.paidCents > 0)
    return m.dueCents > 0 ? (
      <Badge tone="urgent">{`Owes ${money(m.dueCents)}`}</Badge>
    ) : (
      <Badge tone="good">{`Paid ${money(m.paidCents)}`}</Badge>
    );
  return <Badge tone="neutral">Awaiting approved payment</Badge>;
}

/* ---------- Draft review ---------- */
function DraftReview({
  view: v,
  refresh,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
}) {
  const o = v.order,
    a = useAction();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const funding = draftFunding(
    v.items.filter((item) => item.available && !item.offerUnavailable),
    o.maxMembers,
  );
  if (confirmDelete)
    return (
      <View style={styles.note}>
        <Text style={styles.h3}>Delete “{o.name}”?</Text>
        <Text style={styles.muted}>
          This permanently deletes the draft and its items.
        </Text>
        <ErrorText message={a.error} />
        <Button
          secondary
          disabled={a.busy}
          onPress={() => setConfirmDelete(false)}
        >
          Keep draft
        </Button>
        <Button
          danger
          disabled={a.busy}
          onPress={() =>
            void a.run(async () => {
              await api(`/orders/${o.id}`, { method: "DELETE" });
              router.replace("/(tabs)/organize");
            })
          }
        >
          {a.busy ? "Deleting…" : "Delete draft"}
        </Button>
      </View>
    );
  return (
    <>
      <View style={styles.note}>
        <Text style={styles.h3}>Draft review</Text>
        <Text style={styles.muted}>
          {o.visibility === "private"
            ? "Only people with your link can join."
            : "Everyone can find it in Browse."}{" "}
          Shares close {when(o.deadline)}.
        </Text>
      </View>
      <Collapsible
        title="Items"
        summary={`${v.items.length} items`}
        defaultOpen
      >
        {v.items.map((i) => (
          <View key={i.id} style={{ gap: 2 }}>
            <View style={styles.row}>
              <ItemIcon item={i} size={26} />
              <Text style={styles.h3}>{i.name}</Text>
            </View>
            <Text style={styles.muted}>
              {describeShare(i).share} · {money(i.shareCostCents)} at {o.store}
            </Text>
            <Text style={styles.muted}>
              {describeShare(i).pack} · up to {i.packCount * i.sharesPerPack}{" "}
              shares ({i.packCount} pack{i.packCount === 1 ? "" : "s"})
            </Text>
          </View>
        ))}
      </Collapsible>
      <Button
        secondary
        onPress={() =>
          router.push({ pathname: "/(tabs)/create", params: { id: o.id } })
        }
      >
        Edit draft
      </Button>
      <DraftFundingNotice plan={funding} />
      <GroupPolicy stage="publish" />
      <ErrorText message={a.error} />
      <Button
        disabled={a.busy || funding.additionalCents > 0}
        onPress={() =>
          void a.run(async () => {
            await post(`/orders/${o.id}/publish`);
            await refresh();
          })
        }
      >
        Publish group
      </Button>
      <Button
        secondary
        danger
        disabled={a.busy}
        onPress={() => setConfirmDelete(true)}
      >
        Delete draft
      </Button>
    </>
  );
}

/* ---------- Repeat an existing group ---------- */
function RepeatGroup({
  orderId,
  title = "Repeat as a new draft",
}: {
  orderId: string;
  title?: string;
}) {
  return (
    <Collapsible title={title} summary="Copy this list and choose new dates">
      <RepeatOrder orderId={orderId} />
    </Collapsible>
  );
}

function RepeatOrder({ orderId }: { orderId: string }) {
  const HOUR = 3600000;
  const at = (h: number) => roundUp(new Date(Date.now() + h * HOUR));
  const [deadline, setDeadline] = useState(at(168)),
    [purchase, setPurchase] = useState(at(170)),
    [pickup, setPickup] = useState(at(172)),
    [end, setEnd] = useState(at(174)),
    a = useAction();
  // Moving an earlier date pushes the later ones along so they stay in order.
  const push = (d: Date, next: Date, set: (x: Date) => void) =>
    next < d ? (set(new Date(d.getTime() + 2 * HOUR)), true) : false;
  return (
    <View style={styles.note}>
      <DateTimeField
        label="Shares close"
        value={deadline}
        min={new Date()}
        onChange={(d) => {
          setDeadline(d);
          push(d, purchase, setPurchase);
        }}
      />
      <DateTimeField
        label="You go shopping"
        value={purchase}
        min={deadline}
        onChange={(d) => {
          setPurchase(d);
          push(d, pickup, setPickup);
        }}
      />
      <DateTimeField
        label="Pickup starts"
        value={pickup}
        min={purchase}
        onChange={(d) => {
          setPickup(d);
          if (end <= d) setEnd(new Date(d.getTime() + 2 * HOUR));
        }}
      />
      <DateTimeField
        label="Pickup ends"
        value={end}
        min={new Date(pickup.getTime() + 30 * 60000)}
        onChange={setEnd}
      />
      <ErrorText message={a.error} />
      <Button
        disabled={a.busy}
        onPress={() =>
          void a.run(async () => {
            const r = await post<{ id: string }>(`/orders/${orderId}/repeat`, {
              deadline: deadline.toISOString(),
              purchaseAt: purchase.toISOString(),
              pickupAt: pickup.toISOString(),
              pickupEnd: end.toISOString(),
            });
            router.push({
              pathname: "/(tabs)/order/[id]",
              params: { id: r.id, view: "organize" },
            });
          })
        }
      >
        Create repeat draft
      </Button>
    </View>
  );
}

/** Pick a photo and return it as a small data URL. */
async function pickPhoto(camera: boolean) {
  const options = {
    mediaTypes: ["images"] as ImagePicker.MediaType[],
    quality: 1,
    base64: Platform.OS === "web",
  };
  const result = camera
    ? await ImagePicker.launchCameraAsync(options).catch(() =>
        ImagePicker.launchImageLibraryAsync(options),
      )
    : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return null;
  const asset = result.assets[0];
  const source = asset.base64 ? `data:${asset.mimeType};base64,${asset.base64}` : asset.uri;
  try {
    for (const size of [2560, 1920, 1280]) {
      const context = ImageManipulator.manipulate(source, { maxWidth: size, maxHeight: size });
      let image: ImageRef | undefined;
      try {
        image = await context.renderAsync();
        const jpeg = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.78, base64: true });
        if (Platform.OS === "web" && jpeg.uri.startsWith("blob:")) URL.revokeObjectURL(jpeg.uri);
        if (!jpeg.base64) throw new Error("Couldn’t read that photo. Try another.");
        const data = `data:image/jpeg;base64,${jpeg.base64}`;
        if (data.length <= MAX_PROOF_PHOTO_DATA_LENGTH) return data;
      } finally {
        image?.release();
        context.release();
      }
    }
    throw new Error("Couldn’t fit this photo. Try cropping around the receipt or cart.");
  } finally {
    if (Platform.OS === "web" && asset.uri.startsWith("blob:")) URL.revokeObjectURL(asset.uri);
  }
}

/** Proof of purchase: the full receipt and a photo of what was bought. */
function ProofUpload({
  view: v,
  refresh,
}: {
  view: OrderView;
  refresh: () => Promise<void>;
}) {
  const a = useAction();
  const [receipt, setReceipt] = useState(v.proof?.receiptPhoto ?? ""),
    [items, setItems] = useState(v.proof?.itemsPhoto ?? ""),
    [total, setTotal] = useState<number | null>(
      v.proof?.receiptTotalCents ?? null,
    );
  const collected = v.payouts?.collectedCents ?? 0;
  const slot = (
    label: string,
    hint: string,
    value: string,
    set: (s: string) => void,
  ) => (
    <View style={{ gap: 8 }}>
      <Text style={styles.label}>{label}</Text>
      {value ? (
        <Image
          source={{ uri: value }}
          accessibilityLabel={label}
          style={{
            width: "100%",
            height: 180,
            borderRadius: 12,
            backgroundColor: P.track,
          }}
          resizeMode="cover"
        />
      ) : (
        <View
          style={{
            height: 110,
            borderRadius: 12,
            borderWidth: 1.5,
            borderStyle: "dashed",
            borderColor: P.lineStrong,
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
          }}
        >
          <Ionicons name="camera-outline" size={26} color={P.muted} />
          <Text style={type.mono}>{hint}</Text>
        </View>
      )}
      <View style={[styles.row, { gap: 8 }]}>
        <View style={{ flex: 1 }}>
          <Button
            secondary
            icon="camera-outline"
            disabled={a.busy}
            onPress={() =>
              void a.run(async () => {
                const d = await pickPhoto(true);
                if (d) set(d);
              })
            }
          >
            Take photo
          </Button>
        </View>
        <View style={{ flex: 1 }}>
          <Button
            secondary
            icon="image-outline"
            disabled={a.busy}
            onPress={() =>
              void a.run(async () => {
                const d = await pickPhoto(false);
                if (d) set(d);
              })
            }
          >
            Choose
          </Button>
        </View>
      </View>
    </View>
  );
  return (
    <View style={[styles.card, { gap: 14 }]}>
      <View style={styles.between}>
        <Text style={styles.h2}>Proof of purchase</Text>
        {v.proof ? (
          <Badge tone="good">Uploaded</Badge>
        ) : (
          <Badge tone="urgent">Required</Badge>
        )}
      </View>
      <Text style={styles.muted}>
        Members see these so everyone knows what was spent.
      </Text>
      {slot(
        "Full receipt",
        "Show the whole receipt with the total",
        receipt,
        setReceipt,
      )}
      {slot(
        "Photo of the items",
        "Everything you bought, together",
        items,
        setItems,
      )}
      <CurrencyField
        label="Receipt total (CAD)"
        valueCents={total}
        onChangeCents={setTotal}
      />
      {!!total && collected > 0 && (
        <Text style={type.mono}>
          Members paid {money(collected)} including fees.
          {total > collected
            ? " The receipt is higher than what was collected."
            : ""}
        </Text>
      )}
      <ErrorText message={a.error} />
      <Button
        disabled={a.busy || !receipt || !items || !total}
        onPress={() =>
          void a.run(async () => {
            await post(`/orders/${v.order.id}/proof`, {
              receiptPhoto: receipt,
              itemsPhoto: items,
              receiptTotalCents: total,
            });
            await refresh();
          })
        }
      >
        {a.busy ? "Uploading…" : v.proof ? "Update proof" : "Upload proof"}
      </Button>
    </View>
  );
}
