import { palette as P } from "../../theme";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import {
  type CataloguePage,
  type CatalogueResult,
  type OrderSummary,
  PICKUP_PLACES,
  type StoreLocation,
} from "@poold/contracts";
import { TourTarget } from "../../components/Tour";
import {
  Screen,
  Button,
  Check,
  Choice,
  ErrorText,
  Field,
  styles,
  useResource,
  ResourceState,
  EmptyState,
} from "../../components/ui";
import { OrderRow } from "../../components/OrderRow";
import { Chip, ChipRow } from "../../components/Market";
import { Select, DateTimeField } from "../../components/Pickers";
import { useSession } from "../../session";
import { useRole } from "../../role";
import { Ionicons } from "@expo/vector-icons";
import { type as T, brand } from "../../theme";
import { api } from "../../api";

export function SectionTitle({ children }: { children: string }) {
  return (
    <Text style={[T.section, { marginBottom: 10 }]} accessibilityRole="header">
      {children}
    </Text>
  );
}

const HOW = [
  { icon: "people-outline", text: "Join a group going to Costco" },
  { icon: "pie-chart-outline", text: "Take only the share you need" },
  { icon: "bag-check-outline", text: "Pick it up on campus" },
] as const;

/** Short starting point for people who haven't joined anything yet. */
function HowItWorks() {
  // Open at first so new people see it; they can fold it away.
  const [open, setOpen] = useState(true);
  return (
    <View
      style={[styles.card, { backgroundColor: brand.yellowSoft, padding: 0 }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={[styles.row, { minHeight: 52, paddingHorizontal: 16 }]}
      >
        <Ionicons name="help-circle-outline" size={20} color={P.ink} />
        <Text style={[styles.h3, { flex: 1 }]}>How it works</Text>
        <Text style={T.mono}>{open ? "Hide" : "3 steps"}</Text>
        <Ionicons
          name={open ? "chevron-up" : "chevron-down"}
          size={18}
          color={P.muted}
        />
      </Pressable>
      {open && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
          {HOW.map((step, n) => (
            <View key={step.text} style={styles.row}>
              <View
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  backgroundColor: P.paper,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Ionicons name={step.icon} size={17} color={P.ink} />
              </View>
              <Text style={[styles.text, { flex: 1 }]}>
                {n + 1}. {step.text}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

type Frame = "all" | "soon";
type Day = "any" | "today" | "tomorrow" | "pick";
type MatchMode = "any" | "all";
type FilterSelection = {
  subcategories: string[];
  subcategoryMatch: MatchMode;
  place: string;
  day: Day;
  picked: Date;
  selectedItems: CatalogueResult[];
  itemMatch: MatchMode;
};
const MAX_FILTER_ITEMS = 10;

type PickerOption = string | CatalogueResult;
const optionKey = (value: PickerOption) =>
  typeof value === "string" ? value : value.id;
const optionLabel = (value: PickerOption) =>
  typeof value === "string" ? value : value.name;

type PickerControls<T> = {
  selected: T[];
  onToggle: (value: T) => void;
  search: string | null;
  onSearch: (value: string | null) => void;
  match: MatchMode;
  onMatch: (mode: MatchMode) => void;
};

function CostcoFilterPicker<T extends PickerOption>({
  kind,
  options,
  selected,
  onToggle,
  search,
  onSearch,
  match,
  onMatch,
  status,
  showEmpty,
  loadMore,
}: PickerControls<T> & {
  kind: "item" | "subcategory";
  options: T[];
  status: React.ReactNode;
  showEmpty: boolean;
  loadMore?: React.ReactNode;
}) {
  const open = search !== null;
  const plural = kind === "item" ? "items" : "subcategories";
  const selectedKeys = new Set(selected.map(optionKey));
  return (
    <View style={{ gap: 7 }}>
      <Field
        label={`Search Costco ${plural}`}
        placeholder={kind === "item" ? "e.g. Goldfish" : "e.g. Crackers"}
        value={search ?? ""}
        onChangeText={onSearch}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {kind === "item" && (
        <Text style={styles.muted}>Choose up to {MAX_FILTER_ITEMS} items.</Text>
      )}
      <Button secondary onPress={() => onSearch(open ? null : "")}>
        {`${open ? "Hide" : "Browse"} ${plural}`}
      </Button>
      {open && (
        <>
          {status}
          {options.length > 0 ? (
            <ScrollView
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              style={{ maxHeight: 240 }}
            >
              {options.map((option) => {
                const key = optionKey(option);
                const checked = selectedKeys.has(key);
                return (
                  <Check
                    key={key}
                    label={optionLabel(option)}
                    detail={
                      typeof option === "string"
                        ? undefined
                        : `${option.packLabel} · ${option.category}`
                    }
                    value={checked}
                    disabled={
                      kind === "item" &&
                      !checked &&
                      selected.length >= MAX_FILTER_ITEMS
                    }
                    onChange={() => onToggle(option)}
                  />
                );
              })}
            </ScrollView>
          ) : (
            showEmpty && (
              <Text style={styles.muted}>No matching Costco {plural}.</Text>
            )
          )}
          {loadMore}
        </>
      )}
      {selected.length > 0 && (
        <View style={{ gap: 7 }}>
          <Text style={styles.label}>Selected {plural}</Text>
          <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
            {selected.map((option) => (
              <Choice
                key={optionKey(option)}
                label={`${optionLabel(option)} ×`}
                selected
                onPress={() => onToggle(option)}
              />
            ))}
          </View>
        </View>
      )}
      {selected.length > 1 && (
        <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
          <Choice
            label={`Any selected ${kind}`}
            selected={match === "any"}
            onPress={() => onMatch("any")}
          />
          <Choice
            label={`All selected ${plural}`}
            selected={match === "all"}
            onPress={() => onMatch("all")}
          />
        </View>
      )}
    </View>
  );
}

function CostcoSubcategoryFilter(props: PickerControls<string>) {
  const labels = useResource<string[]>("/catalogue/costco/subcategories");
  const term = props.search?.trim().toLowerCase() ?? "";
  return (
    <CostcoFilterPicker
      {...props}
      kind="subcategory"
      options={(labels.data ?? []).filter((label) =>
        label.toLowerCase().includes(term),
      )}
      status={<ResourceState resource={labels} />}
      showEmpty={!labels.loading && !labels.error}
    />
  );
}
const ANY_PLACE = "Anywhere";
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const pickupDate = (day: Day, picked: Date) =>
  day === "today"
    ? ymd(new Date())
    : day === "tomorrow"
      ? ymd(new Date(Date.now() + 86400000))
      : day === "pick"
        ? ymd(picked)
        : "";

function parseOrderLink(value: string) {
  const match =
    /(?:^|\/)(?:order|orders)\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?:[/?#]|$)/i.exec(
      value,
    );
  if (!match) return null;
  const invite = /[?&]invite=([^&#]*)/i.exec(value)?.[1];
  if (invite && !/^[a-f0-9]{64}$/i.test(invite)) return null;
  return { id: match[1], invite: invite?.toLowerCase() };
}

const looksLikeOrderLink = (value: string) =>
  /(?:https?:\/\/|exp:\/\/|\/(?:order|orders)\/)/i.test(value);

export default function Community() {
  const s = useSession(),
    role = useRole();
  const [filtersOpen, setFiltersOpen] = useState(false),
    [searchOpen, setSearchOpen] = useState(false),
    [searchDraft, setSearchDraft] = useState(""),
    [searchTerm, setSearchTerm] = useState(""),
    [searchError, setSearchError] = useState("");
  const [frame, setFrame] = useState<Frame>("all"),
    [subcategories, setSubcategories] = useState<string[]>([]),
    [subcategoryMatch, setSubcategoryMatch] = useState<MatchMode>("any"),
    [subcategorySearch, setSubcategorySearch] = useState<string | null>(null),
    [place, setPlace] = useState(ANY_PLACE),
    [day, setDay] = useState<Day>("any"),
    [picked, setPicked] = useState(new Date()),
    [selectedItems, setSelectedItems] = useState<CatalogueResult[]>([]),
    [itemMatch, setItemMatch] = useState<MatchMode>("any");
  const [appliedFilters, setAppliedFilters] =
    useState<FilterSelection | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null),
    [locationLoading, setLocationLoading] = useState(false),
    [locationError, setLocationError] = useState(""),
    [catalogueSearch, setCatalogueSearch] = useState<string | null>(null),
    [catalogueItems, setCatalogueItems] = useState<CatalogueResult[]>([]),
    [catalogueCursor, setCatalogueCursor] = useState<string | null>(null),
    [catalogueBusy, setCatalogueBusy] = useState(false),
    [catalogueError, setCatalogueError] = useState("");
  const catalogueVersion = useRef(0);
  const activeSubcategories = appliedFilters?.subcategories ?? [];
  const activePlace = appliedFilters?.place ?? ANY_PLACE;
  const activeDate = appliedFilters
    ? pickupDate(appliedFilters.day, appliedFilters.picked)
    : "";
  const activeItems = appliedFilters?.selectedItems ?? [];
  // Passed to each group so the searched items show first.
  const focusTerms = () =>
    appliedFilters?.selectedItems.length
      ? appliedFilters.selectedItems.map((i) => i.name).join("|")
      : searchOpen
        ? searchTerm
        : "";
  const activeMatch = appliedFilters?.itemMatch ?? "any";
  const activeSearch = searchOpen ? searchTerm : "";
  const hasDraftFilters =
    subcategories.length > 0 ||
    place !== ANY_PLACE ||
    day !== "any" ||
    selectedItems.length > 0;
  const query = new URLSearchParams({ scope: "discover" });
  for (const label of activeSubcategories) query.append("subcategory", label);
  if (activeSubcategories.length > 1 && appliedFilters)
    query.set("subcategoryMatch", appliedFilters.subcategoryMatch);
  if (activePlace !== ANY_PLACE) query.set("pickup", activePlace);
  if (activeDate) query.set("date", activeDate);
  if (activeSearch) query.set("search", activeSearch);
  for (const item of activeItems) query.append("item", item.name);
  if (activeItems.length) query.set("itemMatch", activeMatch);
  const r = useResource<OrderSummary[]>(`/orders?${query.toString()}`);
  const filtered =
    activeSubcategories.length > 0 ||
    activePlace !== ANY_PLACE ||
    activeDate !== "" ||
    frame !== "all" ||
    activeSearch !== "" ||
    activeItems.length > 0;

  useEffect(() => {
    if ((!filtersOpen && !searchOpen) || locationId) return;
    let current = true;
    setLocationLoading(true);
    setLocationError("");
    void api<StoreLocation[]>("/retailers/costco/locations")
      .then((locations) => {
        const langford = locations.find(
          (location) => location.name.toLowerCase() === "langford warehouse",
        );
        if (!langford)
          throw new Error("Costco - Langford Warehouse is unavailable.");
        if (current) setLocationId(langford.id);
      })
      .catch((e) => {
        if (current)
          setLocationError(
            e instanceof Error ? e.message : "Could not load Costco locations.",
          );
      })
      .finally(() => {
        if (current) setLocationLoading(false);
      });
    return () => {
      current = false;
    };
  }, [filtersOpen, searchOpen, locationId]);

  // Costco items matching what's typed in Search, like the filter's item list.
  const [searchItems, setSearchItems] = useState<CatalogueResult[]>([]),
    [searchItemsBusy, setSearchItemsBusy] = useState(false);
  useEffect(() => {
    const term = searchDraft.trim();
    setSearchItems([]);
    if (!searchOpen || !locationId || term.length < 2 || looksLikeOrderLink(term))
      return;
    let current = true;
    setSearchItemsBusy(true);
    const timer = setTimeout(() => {
      void api<CataloguePage>(
        `/catalogue/products?retailerId=costco&locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(term)}`,
      )
        .then((page) => {
          if (current) setSearchItems(page.items);
        })
        .catch(() => {
          if (current) setSearchItems([]);
        })
        .finally(() => {
          if (current) setSearchItemsBusy(false);
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
      setSearchItemsBusy(false);
    };
  }, [searchOpen, locationId, searchDraft]);

  /** Show groups that include this Costco item, the same way the filter does. */
  const searchForItem = (item: CatalogueResult) => {
    setSelectedItems([item]);
    setItemMatch("any");
    setAppliedFilters({
      subcategories: appliedFilters?.subcategories ?? [],
      subcategoryMatch: appliedFilters?.subcategoryMatch ?? "any",
      place: appliedFilters?.place ?? ANY_PLACE,
      day: appliedFilters?.day ?? "any",
      picked: appliedFilters?.picked ?? new Date(),
      selectedItems: [item],
      itemMatch: "any",
    });
    setSearchDraft("");
    setSearchTerm("");
    setSearchError("");
    setSearchOpen(false);
  };

  useEffect(() => {
    const version = ++catalogueVersion.current;
    setCatalogueItems([]);
    setCatalogueCursor(null);
    setCatalogueError("");
    if (!filtersOpen || !locationId || catalogueSearch === null) {
      setCatalogueBusy(false);
      return;
    }
    let current = true;
    setCatalogueBusy(true);
    const timer = setTimeout(() => {
      void api<CataloguePage>(
        `/catalogue/products?retailerId=costco&locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(catalogueSearch.trim())}`,
      )
        .then((page) => {
          if (current) {
            setCatalogueItems(page.items);
            setCatalogueCursor(page.nextCursor);
            setCatalogueError("");
          }
        })
        .catch((e) => {
          if (current)
            setCatalogueError(
              e instanceof Error ? e.message : "Could not search Costco items.",
            );
        })
        .finally(() => {
          if (current) setCatalogueBusy(false);
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
      if (catalogueVersion.current === version) catalogueVersion.current++;
    };
  }, [filtersOpen, locationId, catalogueSearch]);

  const loadMoreCatalogue = async () => {
    if (
      !catalogueCursor ||
      catalogueBusy ||
      !locationId ||
      catalogueSearch === null
    )
      return;
    const version = catalogueVersion.current;
    setCatalogueBusy(true);
    try {
      const page = await api<CataloguePage>(
        `/catalogue/products?retailerId=costco&locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(catalogueSearch.trim())}&cursor=${encodeURIComponent(catalogueCursor)}`,
      );
      if (version !== catalogueVersion.current) return;
      setCatalogueItems((current) => [...current, ...page.items]);
      setCatalogueCursor(page.nextCursor);
    } catch (e) {
      if (version === catalogueVersion.current)
        setCatalogueError(
          e instanceof Error ? e.message : "Could not load more Costco items.",
        );
    } finally {
      if (version === catalogueVersion.current) setCatalogueBusy(false);
    }
  };

  const submitSearch = () => {
    const value = searchDraft.trim();
    const link = parseOrderLink(value);
    if (link) {
      setSearchError("");
      setSearchOpen(false);
      router.push({
        pathname: "/(tabs)/order/[id]",
        params: {
          id: link.id,
          ...(link.invite ? { invite: link.invite } : {}),
        },
      });
      return;
    }
    if (looksLikeOrderLink(value)) {
      setSearchError(
        "Paste a valid POOLD group link, or search by group name or item.",
      );
      return;
    }
    if (value.length > 120) {
      setSearchError("Searches can be up to 120 characters.");
      return;
    }
    setSearchError("");
    setSearchTerm(value);
  };

  const resetFilter = () => {
    setSubcategories([]);
    setSubcategoryMatch("any");
    setSubcategorySearch(null);
    setPlace(ANY_PLACE);
    setDay("any");
    setPicked(new Date());
    setSelectedItems([]);
    setItemMatch("any");
    setAppliedFilters(null);
    setCatalogueSearch(null);
    setCatalogueError("");
  };

  const applyFilters = () => {
    setAppliedFilters(
      hasDraftFilters
        ? {
            subcategories: [...subcategories],
            subcategoryMatch,
            place,
            day,
            picked,
            selectedItems: [...selectedItems],
            itemMatch,
          }
        : null,
    );
    setFiltersOpen(false);
    setSubcategorySearch(null);
    setCatalogueSearch(null);
  };

  const clearAll = () => {
    resetFilter();
    setFrame("all");
    setSearchDraft("");
    setSearchTerm("");
    setSearchError("");
    setSearchOpen(false);
    setFiltersOpen(false);
  };

  const toggleItem = (item: CatalogueResult) => {
    const alreadySelected = selectedItems.some(
      (selected) => selected.id === item.id,
    );
    if (!alreadySelected && selectedItems.length >= MAX_FILTER_ITEMS) {
      setCatalogueError(`Choose up to ${MAX_FILTER_ITEMS} items.`);
      return;
    }
    setCatalogueError("");
    setSelectedItems((current) =>
      current.some((selected) => selected.id === item.id)
        ? current.filter((selected) => selected.id !== item.id)
        : [...current, item],
    );
  };

  const toggleSubcategory = (label: string) => {
    setSubcategories((current) =>
      current.includes(label)
        ? current.filter((value) => value !== label)
        : [...current, label],
    );
  };

  const toggleSearch = () => {
    setFiltersOpen(false);
    setSearchOpen((open) => !open);
  };

  const toggleFilters = () => {
    setSearchOpen(false);
    setFiltersOpen((open) => !open);
  };

  const searchSelected = searchOpen;

  const all = r.data ?? [];
  const others = all.filter((o) => o.organizerId !== s.user?.id);
  // Your own open groups, so the buyer side shows what you just published.
  const mine = all.filter((o) => o.organizerId === s.user?.id);
  const inFrame = others.filter(
    (o) =>
      frame === "all" ||
      (Date.parse(o.deadline) > Date.now() &&
        Date.parse(o.deadline) - Date.now() <= 86400000),
  );
  const joined = inFrame.filter((o) => o.joined);
  const open = inFrame
    .filter((o) => !o.joined)
    .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));

  return (
    <Screen
      title="Find a group"
      subtitle={`${others.length} open near UVic`}
      roleSwitch
      onRefresh={() => void r.refresh()}
      refreshing={r.loading}
      header={
        <View style={{ gap: 4 }}>
          <ChipRow>
            <Chip
              dark
              label="All"
              selected={frame === "all"}
              onPress={clearAll}
            />
            <Chip
              dark
              icon="hourglass-outline"
              label="Closes within 24h"
              selected={frame === "soon"}
              onPress={() => setFrame(frame === "soon" ? "all" : "soon")}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Search groups by name, item or invite link"
              accessibilityState={{ selected: searchSelected }}
              onPress={toggleSearch}
              style={{ minHeight: 44, justifyContent: "center" }}
            >
              <View
                style={{
                  minHeight: 36,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 14,
                  borderRadius: 999,
                  backgroundColor: searchSelected ? P.chalk : P.paper,
                }}
              >
                <Ionicons
                  name="search-outline"
                  size={16}
                  color={searchSelected ? P.chalkText : P.ink}
                />
                <Text
                  style={[
                    T.label,
                    {
                      fontSize: 13,
                      color: searchSelected ? P.chalkText : P.ink,
                    },
                  ]}
                >
                  Search
                </Text>
              </View>
            </Pressable>
            <Chip
              dark
              icon="filter-outline"
              label={
                activeSubcategories.length > 1
                  ? `Filter · ${activeSubcategories.length} subcategories`
                  : activeSubcategories.length === 1
                    ? `Filter · ${activeSubcategories[0]}`
                    : appliedFilters
                      ? "Filter · On"
                      : "Filter"
              }
              selected={filtersOpen || appliedFilters !== null}
              onPress={toggleFilters}
            />
          </ChipRow>
          {searchOpen && (
            <View style={{ gap: 8 }}>
              <Field
                label="Search runs"
                value={searchDraft}
                onChangeText={(value) => {
                  setSearchDraft(value);
                  setSearchError("");
                }}
                onSubmitEditing={submitSearch}
                returnKeyType="search"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Group name, item or invite link"
              />
              <ErrorText message={searchError} />
              {(searchItemsBusy || searchItems.length > 0) && (
                <View style={{ gap: 6 }}>
                  <Text style={styles.label}>Costco items</Text>
                  {searchItemsBusy && !searchItems.length ? (
                    <Text style={styles.muted}>Searching Costco items…</Text>
                  ) : (
                    <ScrollView
                      nestedScrollEnabled
                      keyboardShouldPersistTaps="handled"
                      style={{ maxHeight: 240 }}
                    >
                      {searchItems.map((item) => (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityLabel={`Show groups with ${item.name}`}
                          onPress={() => searchForItem(item)}
                          style={({ pressed }) => ({
                            paddingVertical: 10,
                            paddingHorizontal: 4,
                            borderBottomWidth: 1,
                            borderColor: P.line,
                            opacity: pressed ? 0.6 : 1,
                          })}
                        >
                          <Text style={T.label}>{item.name}</Text>
                          <Text style={styles.muted}>
                            {`${item.packLabel} · ${item.category}`}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  )}
                  <Text style={styles.muted}>
                    Tap an item to see groups that include it, or search by group
                    name below.
                  </Text>
                </View>
              )}
              <View style={[styles.row, { flexWrap: "wrap" }]}>
                <Button onPress={submitSearch}>Search</Button>
                {(searchTerm || searchDraft) !== "" && (
                  <Button
                    secondary
                    onPress={() => {
                      setSearchDraft("");
                      setSearchTerm("");
                      setSearchError("");
                    }}
                  >
                    Clear search
                  </Button>
                )}
              </View>
            </View>
          )}
          {filtersOpen && (
            <View style={[styles.section, { gap: 12, padding: 14 }]}>
              <Text style={styles.h3}>Filter groups</Text>
              <CostcoSubcategoryFilter
                selected={subcategories}
                onToggle={toggleSubcategory}
                search={subcategorySearch}
                onSearch={setSubcategorySearch}
                match={subcategoryMatch}
                onMatch={setSubcategoryMatch}
              />
              <CostcoFilterPicker
                kind="item"
                options={catalogueItems}
                selected={selectedItems}
                onToggle={toggleItem}
                search={catalogueSearch}
                onSearch={(value) => {
                  if (value === catalogueSearch) return;
                  setCatalogueSearch(value);
                  setCatalogueBusy(value !== null && !!locationId);
                }}
                match={itemMatch}
                onMatch={setItemMatch}
                status={
                  <>
                    {(locationLoading || catalogueBusy) && (
                      <Text style={styles.muted}>Loading Costco items...</Text>
                    )}
                    <ErrorText message={locationError || catalogueError} />
                  </>
                }
                showEmpty={
                  !!locationId &&
                  !catalogueBusy &&
                  !locationError &&
                  !catalogueError
                }
                loadMore={
                  catalogueCursor && (
                    <Button
                      secondary
                      disabled={catalogueBusy}
                      onPress={() => void loadMoreCatalogue()}
                    >
                      Load more items
                    </Button>
                  )
                }
              />
              <Select
                label="Pickup place"
                value={place}
                options={[ANY_PLACE, ...PICKUP_PLACES.map((p) => p.name)]}
                onChange={setPlace}
              />
              <Text style={styles.label}>Pickup day</Text>
              <View style={[styles.row, { flexWrap: "wrap", gap: 8 }]}>
                {(
                  [
                    ["any", "Any day"],
                    ["today", "Today"],
                    ["tomorrow", "Tomorrow"],
                    ["pick", "Pick a day"],
                  ] as const
                ).map(([v, label]) => (
                  <Choice
                    key={v}
                    label={label}
                    selected={day === v}
                    onPress={() => setDay(v)}
                  />
                ))}
              </View>
              {day === "pick" && (
                <DateTimeField
                  label="Pickup day"
                  value={picked}
                  onChange={setPicked}
                  min={new Date(new Date().setHours(0, 0, 0, 0))}
                />
              )}
              {(hasDraftFilters || appliedFilters !== null) && (
                <Button secondary onPress={resetFilter}>
                  Turn filter off
                </Button>
              )}
              <Button onPress={applyFilters}>Apply Filter</Button>
            </View>
          )}
        </View>
      }
    >
      <ResourceState resource={r} />
      {r.data && joined.length === 0 && !filtered && <HowItWorks />}
      {joined.length > 0 && (
        <View>
          <SectionTitle>You’re in</SectionTitle>
          {joined.map((o) => (
            <OrderRow key={o.id} order={o} join focus={focusTerms()} />
          ))}
        </View>
      )}
      {r.data && (
        <View>
          <SectionTitle>Discover groups</SectionTitle>
          {open.map((o, n) =>
            n === 0 ? (
              <TourTarget key={o.id} id="join-button">
                <OrderRow order={o} join focus={focusTerms()} />
              </TourTarget>
            ) : (
              <OrderRow key={o.id} order={o} join focus={focusTerms()} />
            ),
          )}
          {open.length === 0 && (
            <EmptyState
              icon="search-outline"
              title={filtered ? "No groups match" : "No open groups yet"}
              message={
                filtered
                  ? "Try changing the search or clearing a filter."
                  : "Check back soon, or start one yourself."
              }
            >
              {filtered ? (
                <Button secondary onPress={clearAll}>
                  Clear filters
                </Button>
              ) : (
                <Button
                  secondary
                  onPress={() => {
                    role.setRole("organizing");
                    router.navigate("/(tabs)/create");
                  }}
                >
                  Organize a group
                </Button>
              )}
            </EmptyState>
          )}
        </View>
      )}
      {mine.length > 0 && (
        <View>
          <SectionTitle>Organized by you</SectionTitle>
          {mine.map((o) => (
            <OrderRow key={o.id} order={o} byYou />
          ))}
        </View>
      )}
      <Pressable
        accessibilityRole="link"
        onPress={() => router.push("/(tabs)/invite")}
        style={[styles.section, styles.row]}
      >
        <Ionicons name="key-outline" size={20} color={P.ink} />
        <Text style={[styles.label, { flex: 1 }]}>Have an invite link?</Text>
        <Ionicons name="chevron-forward" size={18} color={P.muted} />
      </Pressable>
    </Screen>
  );
}
