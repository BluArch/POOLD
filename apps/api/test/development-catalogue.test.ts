import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { itemFromUnits, type CatalogueResult } from "@poold/contracts";
import { setup, draft } from "./helpers.js";

test("hosted Costco selections create, suggest and filter groups in the local database", async (t) => {
  const locationId = "00000000-0000-4000-8000-000000000256";
  const product: CatalogueResult = {
    id: randomUUID(),
    offerId: randomUUID(),
    revision: 1,
    retailerId: "costco",
    locationId,
    name: "Hosted test granola",
    brand: null,
    category: "Pantry",
    packLabel: "8 bags",
    unit: "bag",
    packUnits: 8,
    unitDetail: null,
    priceCents: 1599,
    priceBasis: "pack",
    priceSource: "demo",
    availability: "available",
    observedAt: null,
  };
  const requests: string[] = [];
  const upstream = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    requests.push(req.method + " " + url.pathname);
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/catalogue/costco/subcategories/products") {
      res.end(JSON.stringify([{ itemNumber: "123456", name: product.name, subcategory: "Granola & Snack Bars" }]));
    } else if (url.pathname === "/catalogue/products/" + product.id) {
      res.end(JSON.stringify({ name: product.name }));
    } else if (url.pathname === "/catalogue/products") {
      assert.equal(url.searchParams.get("locationId"), locationId);
      res.end(JSON.stringify({ items: [product], nextCursor: null }));
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => upstream.once("listening", resolve));
  t.after(
    () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  );
  const address = upstream.address();
  assert.ok(address && typeof address !== "string");
  const h = await setup(`http://127.0.0.1:${address.port}`);
  t.after(h.close);
  const page = await h.call(
    `/catalogue/products?retailerId=costco&locationId=${locationId}&query=granola`,
  );
  assert.equal(page.status, 200);
  const [picked] = page.body.items;
  assert.deepEqual(picked, { ...product, offerId: null, revision: null });
  const item = itemFromUnits({
    ...picked,
    demoEstimate: picked.priceSource === "demo",
    shareUnits: 2,
    packCount: 25,
    storage: "",
  });
  const group = await h.create(
    draft({ store: "Costco", items: [item] }),
  );
  await h.publish(group);
  const detail = await h.call(`/orders/${group}`, "GET", undefined, h.tokens.maya);
  assert.equal(detail.body.items[0].priceSource, "demo");
  assert.equal(detail.body.order.locationId, locationId);
  const filtered = await h.call(
    "/orders?scope=discover&item=" + encodeURIComponent(product.name),
    "GET",
    undefined,
    h.tokens.jordan,
  );
  assert.ok(filtered.body.some((o: { id: string }) => o.id === group));
  const labels = await h.call("/catalogue/costco/subcategories");
  assert.deepEqual(labels.body, ["Granola & Snack Bars"]);
  const categoryFiltered = await h.call("/orders?scope=discover&subcategory=Granola+%26+Snack+Bars", "GET", undefined, h.tokens.jordan);
  assert.ok(categoryFiltered.body.some((o: { id: string }) => o.id === group));
  const suggest = () =>
    h.call(
      `/orders/${group}/requests`,
      "POST",
      { name: "Client-supplied name", catalogueProductId: product.id },
      h.tokens.jordan,
    );
  assert.equal((await suggest()).status, 201);
  const saved = await h.call(
    `/orders/${group}/requests`,
    "GET",
    undefined,
    h.tokens.maya,
  );
  assert.equal(saved.body[0].name, product.name);
  product.availability = "unavailable";
  assert.equal((await suggest()).body.error.code, "CATALOGUE_ITEM_UNAVAILABLE");
  assert.ok(
    requests.every((path) => path.startsWith("GET /catalogue/products") || path === "GET /catalogue/costco/subcategories/products"),
  );
});
