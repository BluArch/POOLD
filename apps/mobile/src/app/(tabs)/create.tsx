import { palette as P, type, brand, fonts } from "../../theme";
import React, { useState, useEffect } from "react";
import { View, Text } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import {
  type OrderInput,
  type OrderView,
  type StoreLocation,
  PICKUP_PLACES,
  money,
  plural,
} from "@poold/contracts";
import { api, post } from "../../api";
import { draftFunding } from "@poold/contracts/funding";
import { DraftFundingNotice } from "../../components/DraftFundingNotice";
import { GroupPolicy } from "../../components/GroupPolicy";
import {
  Screen,
  Field,
  Button,
  Choice,
  styles,
  ErrorText,
  useAction,
  ScreenFooter,
  Loading,
} from "../../components/ui";
import { Collapsible, QuantityStepper } from "../../components/Sections";
import { DateTimeField, Select, roundUp } from "../../components/Pickers";
import {
  ItemEditor,
  type ItemDraft,
  emptyDraft,
  draftFromItem,
  draftProblems,
  draftToInput,
} from "../../components/ItemEditor";

const HOUR = 3600000;
const later = (h: number) => roundUp(new Date(Date.now() + h * HOUR));
const COSTCO_OPTION = "Costco - Langford Warehouse";
const LANGFORD_WAREHOUSE = "langford warehouse";
const STORES = [COSTCO_OPTION] as const;
const STORE_IDS: Record<string, string> = {
  [COSTCO_OPTION]: "costco",
};

export default function Create() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return <DraftForm key={id ?? "new"} id={id} />;
}
function DraftForm({ id }: { id?: string }) {
  const a = useAction();
  const [loaded, setLoaded] = useState(!id);
  const [name, setName] = useState(""),
    [store, setStore] = useState(COSTCO_OPTION),
    [retailerId, setRetailerId] = useState<string | null>("costco"),
    [locationId, setLocationId] = useState<string | null>(null),
    [branches, setBranches] = useState<StoreLocation[]>([]),
    [visibility, setVisibility] = useState<"public" | "private">("public"),
    [max, setMax] = useState(6),
    [cadence, setCadence] = useState<"once" | "weekly" | "monthly">("once"),
    [deadline, setDeadline] = useState(later(24)),
    [purchase, setPurchase] = useState(later(26)),
    [pickup, setPickup] = useState(later(28)),
    [end, setEnd] = useState(later(30)),
    [location, setLocation] = useState(PICKUP_PLACES[0].name),
    [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
      PICKUP_PLACES[0],
    ),
    [items, setItems] = useState(() => [{ ...emptyDraft(), key: 0 }]),
    [editingItem, setEditingItem] = useState<number | null>(id ? null : 0);

  const load = () =>
    a.run(async () => {
      if (id) {
        const v = await api<OrderView>(`/orders/${id}`),
          o = v.order;
        setName(o.name);
        setStore(COSTCO_OPTION);
        setRetailerId("costco");
        setVisibility(o.visibility);
        setMax(o.maxMembers);
        setCadence(o.cadence);
        setDeadline(new Date(o.deadline));
        setPurchase(new Date(o.purchaseAt));
        setPickup(new Date(o.pickupAt));
        setEnd(new Date(o.pickupEnd));
        setLocation(o.pickupLocation);
        setCoords(
          o.pickupLat !== null ? { lat: o.pickupLat, lng: o.pickupLng! } : null,
        );
        setItems(
          v.items.map((item, key) => ({ ...draftFromItem(item), key })),
        );
        setLoaded(true);
      }
    });
  useEffect(() => {
    if (id) void load();
  }, [id]);
  useEffect(() => {
    if (!retailerId) {
      setBranches([]);
      return;
    }
    let current = true;
    void api<StoreLocation[]>(
      `/retailers/${encodeURIComponent(retailerId)}/locations`,
    )
      .then((data) => {
        if (current) {
          setBranches(data);
          setLocationId(
            data.find(
              (branch) => branch.name.toLowerCase() === LANGFORD_WAREHOUSE,
            )?.id ?? null,
          );
        }
      })
      .catch(() => {
        if (current) {
          setBranches([]);
          setLocationId(null);
        }
      });
    return () => {
      current = false;
    };
  }, [retailerId]);

  // Keep the dates in order: changing an earlier date pushes later ones along.
  const changeDeadline = (d: Date) => {
    setDeadline(d);
    if (purchase < d) {
      const p = new Date(d.getTime() + 2 * HOUR);
      setPurchase(p);
      if (pickup < p) {
        const s = new Date(p.getTime() + 2 * HOUR);
        setPickup(s);
        if (end <= s) setEnd(new Date(s.getTime() + 2 * HOUR));
      }
    }
  };
  const changePurchase = (d: Date) => {
    setPurchase(d);
    if (pickup < d) {
      const s = new Date(d.getTime() + 2 * HOUR);
      setPickup(s);
      if (end <= s) setEnd(new Date(s.getTime() + 2 * HOUR));
    }
  };
  const changePickup = (d: Date) => {
    setPickup(d);
    if (end <= d) setEnd(new Date(d.getTime() + 2 * HOUR));
  };

  const nextItemKey = (items.at(-1)?.key ?? -1) + 1;
  const addItem = () => {
    setItems([...items, { ...emptyDraft(), key: nextItemKey }]);
    setEditingItem(nextItemKey);
  };
  const removeItem = (key: number) => {
    const remaining = items.filter((item) => item.key !== key);
    setItems(
      remaining.length ? remaining : [{ ...emptyDraft(), key: nextItemKey }],
    );
    setEditingItem(remaining.length ? null : nextItemKey);
  };
  const update = (key: number, draft: ItemDraft) =>
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...draft, key } : item)),
    );
  const resetCatalogueItems = () =>
    setItems((current) =>
      current.map((item) =>
        item.offerId ||
        item.catalogKey ||
        item.priceSource === "online-reference"
          ? { ...emptyDraft(), key: item.key }
          : item,
      ),
    );
  const outOfStock = items.filter((d) => d.outOfStock).length;
  const itemProblems = items.map(draftProblems);
  const problems = itemProblems.flatMap((messages, n) =>
    messages.map((p) => `Item ${n + 1}: ${p}`),
  );
  const funding = draftFunding(
    items.filter((_, i) => !itemProblems[i].length).map(draftToInput),
    max,
  );

  const save = () =>
    a.run(async () => {
      if (!name.trim()) throw new Error("Give the group a name.");
      if (!locationId)
        throw new Error(
          "Costco - Langford Warehouse is not available. Check your connection and try again.",
        );
      if (problems.length) {
        const firstInvalid = itemProblems.findIndex((messages) => messages.length > 0);
        setEditingItem(items[firstInvalid].key);
        throw new Error(problems.join(" "));
      }
      const b: OrderInput = {
        name,
        store,
        retailerId,
        locationId,
        kind: "community",
        visibility,
        maxMembers: max,
        cadence,
        deadline: deadline.toISOString(),
        purchaseAt: purchase.toISOString(),
        pickupAt: pickup.toISOString(),
        pickupEnd: end.toISOString(),
        pickupLocation: location,
        pickupLat: coords?.lat ?? null,
        pickupLng: coords?.lng ?? null,
        publicPickup: true,
        items: items.map(draftToInput),
      };
      let oid = id;
      if (id)
        await api(`/orders/${id}`, { method: "PUT", body: JSON.stringify(b) });
      else oid = (await post<{ id: string }>("/orders", b)).id;
      router.replace({
        pathname: "/(tabs)/order/[id]",
        params: { id: oid!, view: "organize" },
      });
    });

  if (!loaded)
    return (
      <Screen title="Edit draft" back>
        <Loading />
        <ErrorText message={a.error} />
        {!!a.error && (
          <Button secondary disabled={a.busy} onPress={() => void load()}>
            Retry
          </Button>
        )}
      </Screen>
    );
  return (
    <Screen
      title={id ? "Edit draft" : "New group"}
      subtitle={
        id ? undefined : "Save a draft, then publish when the list covers the reward and fees."
      }
      role="organizing"
      back
    >
      {!id && (
        <View style={[styles.note, { gap: 4 }]}>
          <Text style={styles.label}>Before you start</Text>
          <Text style={styles.text}>
            You can shop just for the buyers. If you’d like groceries for
            yourself too, choose your shares after publishing.
          </Text>
        </View>
      )}
      <View style={styles.card}>
        <Step n={1} title="The group" />
        <Field
          label="Group name"
          value={name}
          onChangeText={setName}
          placeholder="Campus pantry run"
        />
        <Select
          label="Choose a store"
          value={store}
          options={STORES}
          onChange={(next) => {
            setStore(next);
            setRetailerId(STORE_IDS[next] ?? null);
            setLocationId(
              branches.find(
                (branch) => branch.name.toLowerCase() === LANGFORD_WAREHOUSE,
              )?.id ?? null,
            );
            resetCatalogueItems();
          }}
        />
        {!!retailerId && !locationId && (
          <Text style={styles.muted}>
            Costco - Langford Warehouse is not available.
          </Text>
        )}
        <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
          <Choice
            label="Public group"
            selected={visibility === "public"}
            onPress={() => setVisibility("public")}
          />
          <Choice
            label="Private (invite only)"
            selected={visibility === "private"}
            onPress={() => setVisibility("private")}
          />
        </View>
        <View style={styles.between}>
          <View style={{ flex: 1 }}>
            <Text style={styles.label}>Maximum people</Text>
            <Text style={styles.muted}>Including you</Text>
          </View>
          <QuantityStepper
            label="people"
            value={max}
            max={10}
            onChange={(n) => setMax(Math.max(2, n))}
          />
        </View>
      </View>

      <View style={styles.card}>
        <Step n={2} title="When" />
        <DateTimeField
          label="Shares close"
          value={deadline}
          onChange={changeDeadline}
          min={new Date()}
        />
        <DateTimeField
          label="You go shopping"
          value={purchase}
          onChange={changePurchase}
          min={deadline}
        />
        <DateTimeField
          label="Pickup starts"
          value={pickup}
          onChange={changePickup}
          min={purchase}
        />
        <DateTimeField
          label="Pickup ends"
          value={end}
          onChange={setEnd}
          min={new Date(pickup.getTime() + 30 * 60000)}
        />
        <Text style={styles.label}>Repeats</Text>
        <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
          {(
            [
              ["once", "Just once"],
              ["weekly", "Weekly"],
              ["monthly", "Monthly"],
            ] as const
          ).map(([c, label]) => (
            <Choice
              key={c}
              label={label}
              selected={cadence === c}
              onPress={() => setCadence(c)}
            />
          ))}
        </View>
      </View>

      <View style={styles.card}>
        <Step n={3} title="Pickup place" />
        <View style={{ gap: 8 }}>
          {PICKUP_PLACES.map((p) => (
            <Choice
              key={p.name}
              label={p.name}
              selected={location === p.name}
              onPress={() => {
                setLocation(p.name);
                setCoords(p);
              }}
            />
          ))}
        </View>
        <Field
          label="Or type another public place"
          value={PICKUP_PLACES.some((p) => p.name === location) ? "" : location}
          onChangeText={(v) => {
            setLocation(v);
            setCoords(null);
          }}
          placeholder="Clearihue Building entrance"
        />
      </View>

      <View style={{ gap: 2, paddingHorizontal: 4 }}>
        <Step n={4} title="Items" />
        <Text style={styles.muted}>We work out the shares and price.</Text>
      </View>
      {items.map((d, n) => (
        <Collapsible
          key={d.key}
          title={d.name.trim() || `Item ${n + 1}`}
          summary={
            d.outOfStock
              ? "Out of stock at this branch"
              : itemProblems[n][0] ??
                `${plural(d.packCount, "pack")} · ${money(d.priceCents)} per pack`
          }
          open={editingItem === d.key}
          onToggle={(open) => setEditingItem(open ? d.key : null)}
        >
          <ItemEditor
            value={d}
            onChange={(next) => update(d.key, next)}
            onRemove={() => removeItem(d.key)}
            retailerId={retailerId}
            locationId={locationId}
          />
          {items.length > 1 && (
            <Button secondary danger onPress={() => removeItem(d.key)}>
              Remove this item
            </Button>
          )}
        </Collapsible>
      ))}
      {items.length < 30 && (
        <Button secondary icon="add" onPress={addItem}>
          Add another item
        </Button>
      )}
      <ErrorText message={a.error} />
      <ScreenFooter>
        <View style={{ gap: 6 }}>
          <DraftFundingNotice plan={funding} />
          <GroupPolicy stage="publish" />
          <ErrorText message={a.error} />
          {outOfStock > 0 && (
            <Text
              style={[
                styles.muted,
                {
                  color: P.stockOutText,
                  textAlign: "center",
                  fontFamily: fonts.medium,
                  fontSize: 13,
                },
              ]}
            >
              {outOfStock === 1
                ? "1 item is out of stock"
                : `${outOfStock} items are out of stock`}
            </Text>
          )}
          <Button disabled={a.busy} onPress={() => void save()}>
            {a.busy ? "Saving…" : "Save draft"}
          </Button>
        </View>
      </ScreenFooter>
    </Screen>
  );
}

function Step({ n, title }: { n: number; title: string }) {
  return (
    <View style={[styles.row, { gap: 10 }]}>
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          backgroundColor: brand.greenDark,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={[type.label, { color: P.white, fontSize: 13 }]}>{n}</Text>
      </View>
      <Text style={styles.h2}>{title}</Text>
    </View>
  );
}
