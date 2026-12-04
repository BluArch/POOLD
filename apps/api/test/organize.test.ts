import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { draftFunding } from "@poold/contracts/funding";
import { execute } from "../src/db.js";
import { setup, draft } from "./helpers.js";
test("Phase B: drafts, validation, publish and private invite privacy", async () => {
  const h = await setup();
  const { tokens: t, call } = h;
  try {
    for (const userId of ["demo-alex", "demo-priya"]) {
      assert.equal(
        (await call("/auth/demo", "POST", { userId, native: true })).status,
        400,
      );
    }
    assert.equal(
      (await call("/orders", "POST", draft({ maxMembers: 11 }), t.maya)).status,
      400,
    );
    assert.equal(
      (
        await call(
          "/orders",
          "POST",
          draft({ pickupAt: new Date().toISOString() }),
          t.maya,
        )
      ).status,
      400,
    );
    const id = await h.create();
    assert.equal(
      (await call(`/orders/${id}`, "GET", undefined, t.jordan)).status,
      404,
    );
    assert.equal(
      (
        await call(
          `/orders/${id}`,
          "PUT",
          draft({ name: "Edited draft" }),
          t.maya,
        )
      ).status,
      200,
    );
    assert.equal(
      (await call(`/orders/${id}/publish`, "POST", {}, t.jordan)).status,
      404,
    );
    await h.publish(id);
    assert.ok(
      (await call("/orders", "GET", undefined, t.jordan)).body.some(
        (o: any) => o.id === id,
      ),
    );
    assert.equal(
      (await call(`/orders/${id}`, "PUT", draft(), t.maya)).status,
      409,
    );
    const p = await h.create(draft({ visibility: "private" }));
    await h.publish(p);
    const view = (await call(`/orders/${p}`, "GET", undefined, t.maya)).body;
    assert.equal(
      (await call(`/orders/${p}`, "GET", undefined, t.jordan)).status,
      404,
    );
    const invited = await call(
      `/orders/${p}?invite=${view.inviteToken}`,
      "GET",
      undefined,
      t.jordan,
    );
    assert.equal(invited.status, 200);
    assert.equal(invited.body.inviteToken, undefined);
    assert.deepEqual(invited.body.members, []);
    assert.ok(
      !(await call("/orders", "GET", undefined, t.jordan)).body.some(
        (o: any) => o.id === p,
      ),
    );
  } finally {
    await h.close();
  }
});

test("an underfunded draft can be saved and edited, and publishes at the funding target", async () => {
  const h = await setup();
  try {
    const input = draft({ kind: "quick", maxMembers: 2 });
    const { targetCents } = draftFunding([], input.maxMembers);
    Object.assign(input.items[0], {
      packCount: 1,
      sharesPerPack: 1,
      priceCents: targetCents - 1,
    });
    const id = await h.create(input);
    const path = `/orders/${id}`;
    const blocked = await h.call(path + "/publish", "POST", {}, h.tokens.maya);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, "UNDERFUNDED_DRAFT");
    assert.match(blocked.body.error.message, /Add \$0\.01 more in buyer groceries/);
    const status = async () =>
      (await h.call(path, "GET", undefined, h.tokens.maya)).body.order.status;
    assert.equal(await status(), "draft");
    input.items[0].priceCents++;
    assert.equal((await h.call(path, "PUT", input, h.tokens.maya)).status, 200);
    await h.publish(id);
    assert.equal(await status(), "open");
    await h.claim(id, h.tokens.jordan);
    await h.closeFunding(id);
    const closed = (await h.call(path, "GET", undefined, h.tokens.maya)).body;
    assert.equal(closed.order.myShares, 0);
    assert.equal(closed.order.status, "locked");
    assert.equal(closed.paymentFundingStatus, "funded");
  } finally {
    await h.close();
  }
});

test("organizers can delete their saved drafts, including expired drafts", async () => {
  const h = await setup();
  const { call, tokens } = h;
  try {
    const id = await h.create();
    const path = `/orders/${id}`;
    await execute(
      h.db,
      "UPDATE orders SET deadline=UTC_TIMESTAMP(3) WHERE id=?",
      [id],
    );
    assert.equal((await call(path, "DELETE")).status, 401);
    const remove = (token: string) => call(path, "DELETE", undefined, token);
    assert.equal((await remove(tokens.jordan)).status, 404);
    assert.equal((await remove(tokens.maya)).status, 200);
    assert.equal((await call(path, "GET", undefined, tokens.maya)).status, 404);
    const list = await call(
      "/orders?scope=organizing", "GET", undefined, tokens.maya,
    );
    assert.equal(list.status, 200);
    assert.ok(!list.body.some((group: { id: string }) => group.id === id));

    const publishedId = await h.create();
    await h.publish(publishedId);
    const published = `/orders/${publishedId}`;
    const rejected = await call(published, "DELETE", undefined, tokens.maya);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.error.code, "NOT_DRAFT");
    assert.equal((await call(published, "GET", undefined, tokens.maya)).status, 200);
  } finally {
    await h.close();
  }
});

test("Receipt previews: ordered first four available items and unchanged full legacy preview", async () => {
  const h = await setup();
  try {
    const names = ["Zucchini", "Rice", "Beans", "Apples", "Coffee", "Noodles"];
    const id = await h.create(
      draft({
        items: names.map((name) => ({
          ...draft().items[0],
          name,
          category: "Pantry",
        })),
      }),
    );
    await execute(
      h.db,
      "UPDATE order_items SET available=FALSE WHERE order_id=? AND name=?",
      [id, "Apples"],
    );
    await h.publish(id);
    const result = await h.call(
      "/orders?scope=discover",
      "GET",
      undefined,
      h.tokens.jordan,
    );
    assert.equal(result.status, 200);
    const order = result.body.find((o: { id: string }) => o.id === id);
    assert.equal(order.preview, "Beans · Coffee · Noodles · Rice · Zucchini");
    assert.deepEqual(
      order.previewItems,
      ["Beans", "Coffee", "Noodles", "Rice"].map((name) => ({
        name,
        category: "Pantry",
        priceCents: 1001,
        sharesPerPack: 5,
        unit: null,
      })),
    );
    await execute(
      h.db,
      "UPDATE order_items SET available=FALSE WHERE order_id=?",
      [id],
    );
    const empty = (
      await h.call(`/orders/${id}`, "GET", undefined, h.tokens.maya)
    ).body.order;
    assert.equal(empty.preview, "");
    assert.deepEqual(empty.previewItems, []);
  } finally {
    await h.close();
  }
});

test("Discover groups search by name and match any or all selected items", async () => {
  const h = await setup();
  try {
    const alpha = "Filter Alpha Item";
    const beta = "Filter Beta Item";
    const gamma = "Filter Gamma Item";
    const makeItem = (name: string) => ({
      ...draft().items[0],
      name,
      category: "Pantry",
    });
    const both = await h.create(
      draft({
        name: "Saturday pantry restock",
        items: [makeItem(alpha), makeItem(beta)],
      }),
    );
    const onlyAlpha = await h.create(
      draft({ name: "Weekend groceries", items: [makeItem(alpha)] }),
    );
    const onlyGamma = await h.create(
      draft({ name: "Saturday snacks", items: [makeItem(gamma)] }),
    );
    await h.publish(both);
    await h.publish(onlyAlpha);
    await h.publish(onlyGamma);

    const search = await h.call(
      "/orders?scope=discover&search=SATURDAY",
      "GET",
      undefined,
      h.tokens.jordan,
    );
    assert.deepEqual(
      search.body
        .filter((order: { id: string }) =>
          [both, onlyAlpha, onlyGamma].includes(order.id),
        )
        .map((order: { id: string }) => order.id)
        .sort(),
      [both, onlyGamma].sort(),
    );

    // Search also matches item names, case-insensitively.
    const byItem = await h.call(
      `/orders?scope=discover&search=${encodeURIComponent(alpha.toUpperCase())}`,
      "GET",
      undefined,
      h.tokens.jordan,
    );
    assert.deepEqual(
      byItem.body
        .filter((order: { id: string }) =>
          [both, onlyAlpha, onlyGamma].includes(order.id),
        )
        .map((order: { id: string }) => order.id)
        .sort(),
      [both, onlyAlpha].sort(),
    );

    // Part of a word, and words in any order, still match.
    for (const partial of ["alph", "ITEM alpha", "satur pantry"]) {
      const found = await h.call(
        `/orders?scope=discover&search=${encodeURIComponent(partial)}`,
        "GET",
        undefined,
        h.tokens.jordan,
      );
      const ids = found.body.map((order: { id: string }) => order.id);
      assert.ok(ids.includes(both), partial);
    }

    const query = new URLSearchParams();
    query.append("item", alpha);
    query.append("item", beta);
    const any = await h.call(
      `/orders?scope=discover&${query.toString()}`,
      "GET",
      undefined,
      h.tokens.jordan,
    );
    const all = await h.call(
      `/orders?scope=discover&${query.toString()}&itemMatch=all`,
      "GET",
      undefined,
      h.tokens.jordan,
    );
    assert.deepEqual(
      any.body
        .filter((order: { id: string }) =>
          [both, onlyAlpha, onlyGamma].includes(order.id),
        )
        .map((order: { id: string }) => order.id)
        .sort(),
      [both, onlyAlpha].sort(),
    );
    assert.deepEqual(
      all.body
        .filter((order: { id: string }) =>
          [both, onlyAlpha, onlyGamma].includes(order.id),
        )
        .map((order: { id: string }) => order.id),
      [both],
    );
  } finally {
    await h.close();
  }
});

test("Discover matches Costco's exact subcategory across the whole available basket", async () => {
  const h = await setup();
  const sourceId = randomUUID();
  const productId = randomUUID();
  try {
    const item = (name: string, category: string) => ({
      ...draft().items[0],
      name,
      category,
    });
    const snacks = item("Milk chocolate", "Snacks");
    const milk = item("Fixture UHT milk", "Drinks & coffee");
    const canned = item("Fixture evaporated milk", "Pantry");
    const ambiguous = item("Fixture ambiguous product name", "Pantry");
    await execute(
      h.db,
      `INSERT INTO costco_product_subcategories(item_number,name,subcategory,checked_at)
      VALUES ('test-uht',?,'Shelf Stable Drinks',NOW()),('test-canned',?,'Baking',NOW()),
        ('test-ambiguous-a',?,'Shelf Stable Drinks',NOW()),('test-ambiguous-b',?,'Baking',NOW())`,
      [milk.name, canned.name, ambiguous.name, ambiguous.name],
    );
    const groups = [
      draft({ store: "Costco", items: [snacks, canned] }),
      draft({
        store: "Costco",
        items: [
          ...["Apples", "Black beans", "Brown rice", "Coffee"].map((name) =>
            item(name, "Pantry"),
          ),
          milk,
        ],
      }),
      draft({
        store: "Costco",
        items: [
          snacks,
          ambiguous,
          item("Unverified milk", "Shelf Stable Drinks"),
          milk,
        ],
      }),
      draft({ store: "Costco", items: [milk], visibility: "private" }),
      draft({ store: "Another store", items: [milk] }),
      draft({ store: "Costco", items: [milk, canned] }),
    ];
    const ids: string[] = [];
    for (const group of groups) {
      const id = await h.create(group);
      await h.publish(id);
      ids.push(id);
    }
    const [
      bakingGroup,
      costcoMilkGroup,
      snacksGroup,
      ,
      otherStore,
      mixedGroup,
    ] = ids;
    await execute(
      h.db,
      "UPDATE order_items SET available=FALSE WHERE order_id=? AND name=?",
      [snacksGroup, milk.name],
    );
    await execute(
      h.db,
      `INSERT INTO catalogue_sources(id,retailer_id,name,channel,access_method,coverage_note,rights_note)
      VALUES(?,'costco',?,'warehouse','test fixture','one product','test only')`,
      [sourceId, sourceId],
    );
    await execute(
      h.db,
      `INSERT INTO catalogue_products(id,source_id,source_product_id,name,source_category,category)
      VALUES(?,?,'test-uht','Updated UHT milk title','Milk','Drinks & coffee')`,
      [productId, sourceId],
    );
    await execute(
      h.db,
      "UPDATE order_items SET catalogue_product_id=?, name='Previous UHT milk title' WHERE order_id=? AND name=?",
      [productId, mixedGroup, milk.name],
    );

    const matches = async (query: string) => {
      const result = await h.call(
        `/orders?scope=discover&${query}`,
        "GET",
        undefined,
        h.tokens.jordan,
      );
      assert.equal(result.status, 200);
      return ids.filter((id) =>
        result.body.some((group: { id: string }) => group.id === id),
      );
    };
    assert.deepEqual(await matches("subcategory=Shelf+Stable+Drinks"), [
      costcoMilkGroup,
      mixedGroup,
    ]);
    assert.deepEqual(await matches("subcategory=Baking&item=Milk+chocolate"), [
      bakingGroup,
    ]);
    assert.deepEqual(await matches("subcategory=unknown"), []);
    const both = "subcategory=Baking&subcategory=Shelf+Stable+Drinks";
    assert.deepEqual(await matches(both), [
      bakingGroup,
      costcoMilkGroup,
      mixedGroup,
    ]);
    assert.deepEqual(await matches(both + "&subcategoryMatch=all"), [
      mixedGroup,
    ]);
    assert.deepEqual(
      await matches(both + "&subcategory=Baking&subcategoryMatch=all"),
      [mixedGroup],
    );
    assert.deepEqual(
      await matches(both + "&subcategory=unknown&subcategoryMatch=all"),
      [],
    );
    assert.deepEqual(await matches("subcategory=unknown&subcategory=Baking"), [
      bakingGroup,
      mixedGroup,
    ]);
    const exactItems = "&item=Milk+chocolate&item=Fixture+evaporated+milk";
    assert.deepEqual(
      await matches(
        both + "&subcategoryMatch=all" + exactItems + "&itemMatch=any",
      ),
      [mixedGroup],
    );
    assert.deepEqual(
      await matches(
        both + "&subcategoryMatch=any" + exactItems + "&itemMatch=all",
      ),
      [bakingGroup],
    );
    assert.deepEqual(await matches(""), [
      bakingGroup,
      costcoMilkGroup,
      snacksGroup,
      otherStore,
      mixedGroup,
    ]);
  } finally {
    await execute(
      h.db,
      "UPDATE order_items SET catalogue_product_id=NULL WHERE catalogue_product_id=?",
      [productId],
    );
    await execute(h.db, "DELETE FROM catalogue_products WHERE id=?", [
      productId,
    ]);
    await execute(h.db, "DELETE FROM catalogue_sources WHERE id=?", [sourceId]);
    await execute(
      h.db,
      "DELETE FROM costco_product_subcategories WHERE item_number IN ('test-uht','test-canned','test-ambiguous-a','test-ambiguous-b')",
    );
    await h.close();
  }
});
