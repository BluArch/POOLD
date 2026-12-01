import { palette as P } from "../theme";
import React, { useEffect, useRef, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type {
  CataloguePage,
  CatalogueResult,
  ProductRequest,
} from "@poold/contracts";
import { ItemIcon } from "./ItemIcon";
import { PriceTag } from "./Market";
import { api, post } from "../api";
import { Button, Field, ErrorText, styles, useAction } from "./ui";

const STATUS: Record<ProductRequest["status"], string> = {
  open: "",
  added: "Added to the group",
  declined: "Not added this time",
};

/** A form to suggest a product for the current group order. */
export function RequestForm({
  path,
  onDone,
  retailerId,
  locationId,
  submitLabel = "Suggest product",
  placeholder = "Frozen blueberries",
}: {
  path: string;
  onDone: () => Promise<void>;
  retailerId: string | null;
  locationId: string | null;
  submitLabel?: string;
  placeholder?: string;
}) {
  const a = useAction(),
    [search, setSearch] = useState(""),
    [selected, setSelected] = useState<CatalogueResult | null>(null),
    [note, setNote] = useState(""),
    [results, setResults] = useState<CatalogueResult[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [catalogueBusy, setCatalogueBusy] = useState(false),
    [catalogueError, setCatalogueError] = useState("");
  const searchVersion = useRef(0);

  useEffect(() => {
    const version = ++searchVersion.current;
    setResults([]);
    setCursor(null);
    setCatalogueError("");
    if (!retailerId || !locationId || !search.trim() || selected) {
      setCatalogueBusy(false);
      return;
    }
    let current = true;
    setCatalogueBusy(true);
    const timer = setTimeout(() => {
      void api<CataloguePage>(
        `/catalogue/products?retailerId=${encodeURIComponent(retailerId)}&locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(search.trim())}`,
      )
        .then((page) => {
          if (current) {
            setResults(page.items);
            setCursor(page.nextCursor);
          }
        })
        .catch((e) => {
          if (current)
            setCatalogueError(
              e instanceof Error ? e.message : "Could not search this catalogue.",
            );
        })
        .finally(() => {
          if (current) setCatalogueBusy(false);
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
      if (searchVersion.current === version) searchVersion.current++;
    };
  }, [locationId, retailerId, search, selected]);

  const loadMore = async () => {
    if (!cursor || catalogueBusy || !retailerId || !locationId) return;
    const version = searchVersion.current;
    setCatalogueBusy(true);
    try {
      const page = await api<CataloguePage>(
        `/catalogue/products?retailerId=${encodeURIComponent(retailerId)}&locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(search.trim())}&cursor=${encodeURIComponent(cursor)}`,
      );
      if (version !== searchVersion.current) return;
      setResults((current) => [...current, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      if (version === searchVersion.current)
        setCatalogueError(
          e instanceof Error ? e.message : "Could not load more catalogue items.",
        );
    } finally {
      if (version === searchVersion.current) setCatalogueBusy(false);
    }
  };

  const uniqueResults = [
    ...new Map(results.map((item) => [item.id, item])).values(),
  ];

  return (
    <View style={{ gap: 10 }}>
      {selected ? (
        <View
          style={[
            styles.row,
            {
              alignItems: "center",
              padding: 12,
              borderWidth: 1,
              borderColor: P.line,
              borderRadius: 10,
            },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.h3}>
              {selected.brand ? `${selected.brand} · ` : ""}
              {selected.name}
            </Text>
            <Text style={styles.muted}>
              {selected.packLabel} · {selected.category}
            </Text>
          </View>
          <Button secondary onPress={() => setSelected(null)}>
            Change
          </Button>
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Field
            label="Choose from this store’s catalogue"
            value={search}
            onChangeText={(value) => {
              setSearch(value);
              setCatalogueError("");
            }}
            placeholder={placeholder}
            autoCapitalize="none"
          />
          {(!retailerId || !locationId) && (
            <Text style={styles.muted}>
              This group has no store catalogue available.
            </Text>
          )}
          {uniqueResults.map((item) => {
            const unavailable = item.availability === "unavailable";
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={
                  unavailable
                    ? `${item.name}, unavailable at this store`
                    : `Choose ${item.name}`
                }
                accessibilityState={{
                  disabled: unavailable,
                }}
                disabled={unavailable}
                onPress={() => setSelected(item)}
                style={[
                  styles.row,
                  {
                    minHeight: 54,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderColor: P.line,
                    opacity: unavailable ? 0.55 : 1,
                  },
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.h3}>
                    {item.brand ? `${item.brand} · ` : ""}
                    {item.name}
                  </Text>
                  <Text style={styles.muted}>
                    {item.packLabel} · {item.category}
                    {unavailable ? " · Out of stock" : ""}
                  </Text>
                </View>
                <Ionicons
                  name="add-circle-outline"
                  size={22}
                  color={P.muted}
                />
              </Pressable>
            );
          })}
          {catalogueBusy && (
            <Text style={styles.muted}>Searching the store catalogue...</Text>
          )}
          {!!catalogueError && <ErrorText message={catalogueError} />}
          {!!search.trim() &&
            !catalogueBusy &&
            !catalogueError &&
            uniqueResults.length === 0 && (
              <Text style={styles.muted}>
                No matching items are in this store’s catalogue.
              </Text>
            )}
          {cursor && (
            <Button
              secondary
              disabled={catalogueBusy}
              onPress={() => void loadMore()}
            >
              Load more items
            </Button>
          )}
        </View>
      )}
      <Field
        label="Details (optional)"
        value={note}
        onChangeText={setNote}
        placeholder="Brand, size, how much you’d take"
        multiline
      />
      <ErrorText message={a.error} />
      <Button
        disabled={a.busy || !selected || !retailerId || !locationId}
        onPress={() =>
          void a.run(async () => {
            if (!selected) return;
            await post(path, {
              name: selected.name,
              note,
              catalogueProductId: selected.id,
            });
            setSearch("");
            setSelected(null);
            setNote("");
            await onDone();
          })
        }
      >
        {submitLabel}
      </Button>
    </View>
  );
}

/**
 * One request. The person who made it can edit or delete it until someone
 * responds; everyone else can add their interest.
 */
export function RequestCard({
  request: q,
  refresh,
  showTarget = true,
  canVote = true,
  children,
}: {
  request: ProductRequest;
  refresh: () => Promise<void>;
  showTarget?: boolean;
  /** False for the organizer, who answers requests instead of voting. */
  canVote?: boolean;
  /** Extra actions, e.g. the organizer's Add / Decline buttons. */
  children?: React.ReactNode;
}) {
  const a = useAction(),
    [editing, setEditing] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [name, setName] = useState(q.name),
    [note, setNote] = useState(q.note);
  const open = q.status === "open";
  return (
    <View style={[styles.section, { gap: 8 }]}>
      {editing ? (
        <>
          <Field label="Product" value={name} onChangeText={setName} />
          <Field
            label="Details (optional)"
            value={note}
            onChangeText={setNote}
            multiline
          />
          <ErrorText message={a.error} />
          <View style={[styles.row, { gap: 8 }]}>
            <View style={{ flex: 1 }}>
              <Button
                disabled={a.busy || !name.trim()}
                onPress={() =>
                  void a.run(async () => {
                    await api(`/requests/${q.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ name, note }),
                    });
                    setEditing(false);
                    await refresh();
                  })
                }
              >
                Save
              </Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button
                secondary
                onPress={() => {
                  setEditing(false);
                  setName(q.name);
                  setNote(q.note);
                }}
              >
                Cancel
              </Button>
            </View>
          </View>
        </>
      ) : (
        <>
          <View style={styles.between}>
            <ItemIcon item={{ name: q.name }} size={26} />
            <Text style={[styles.h3, { flex: 1 }]}>{q.name}</Text>
            {q.mine && <Text style={styles.pill}>Yours</Text>}
          </View>
          {!!q.note && <Text style={styles.muted}>{q.note}</Text>}
          <PriceTag>
            {showTarget
              ? `${q.votes} of ${q.target} interested${q.votes >= q.target ? " · Target reached" : ""}`
              : `${q.votes} interested · asked by ${q.mine ? "you" : q.creatorName}`}
          </PriceTag>
          {!open && (
            <Text
              style={[
                styles.muted,
                { color: q.status === "added" ? P.ink : P.muted },
              ]}
            >
              {STATUS[q.status]}
            </Text>
          )}
          <ErrorText message={a.error} />
          {confirmDelete ? (
            <View style={styles.note}>
              <Text style={styles.text}>Delete this request?</Text>
              <Button
                danger
                disabled={a.busy}
                onPress={() =>
                  void a.run(async () => {
                    await api(`/requests/${q.id}`, { method: "DELETE" });
                    await refresh();
                  })
                }
              >
                Delete request
              </Button>
              <Button secondary onPress={() => setConfirmDelete(false)}>
                Keep it
              </Button>
            </View>
          ) : q.mine && open ? (
            <View style={[styles.row, { gap: 8 }]}>
              <View style={{ flex: 1 }}>
                <Button secondary onPress={() => setEditing(true)}>
                  Edit
                </Button>
              </View>
              <View style={{ flex: 1 }}>
                <Button secondary danger onPress={() => setConfirmDelete(true)}>
                  Delete
                </Button>
              </View>
            </View>
          ) : (
            open &&
            !q.mine &&
            canVote && (
              <Button
                variant="secondary"
                disabled={a.busy}
                onPress={() =>
                  void a.run(async () => {
                    await api(`/requests/${q.id}/vote`, {
                      method: "PUT",
                      body: JSON.stringify({ voted: !q.voted }),
                    });
                    await refresh();
                  })
                }
              >
                {q.voted ? "Remove my interest" : "Count me in"}
              </Button>
            )
          )}
          {children}
        </>
      )}
    </View>
  );
}
