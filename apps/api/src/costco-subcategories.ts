import type { Pool } from "mysql2/promise";
import { z } from "zod";
import { rows } from "./db.js";
import { fail } from "./errors.js";

const product = z.object({
  itemNumber: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  subcategory: z.string().min(1).max(160),
});
type Product = z.infer<typeof product>;
export type ReadCostcoSubcategories = () => Promise<Product[]>;

export function costcoSubcategoryReader(
  db: Pool,
  hostedUrl?: string,
): ReadCostcoSubcategories {
  const local = (): Promise<Product[]> =>
    rows(
      db,
      `SELECT item_number AS itemNumber,name,subcategory FROM costco_product_subcategories
     WHERE subcategory IS NOT NULL ORDER BY subcategory,item_number`,
    );
  if (!hostedUrl) return local;
  let cached: Product[] | undefined;
  let expires = 0;
  let pending: Promise<Product[]> | undefined;
  async function load() {
    const response = await fetch(
      hostedUrl + "/catalogue/costco/subcategories/products",
      {
        signal: AbortSignal.timeout(15000),
      },
    );
    // A branch can run locally before the new hosted API is deployed.
    if (response.status === 404) return local();
    if (!response.ok) throw new Error("Costco subcategories unavailable");
    return product.array().parse(await response.json());
  }
  return async () => {
    if (cached && Date.now() < expires) return cached;
    pending ??= load()
      .then((items) => {
        cached = items;
        expires = Date.now() + 300000;
        return items;
      })
      .catch(async () => {
        const fallback = cached ?? (await local());
        if (!fallback.length)
          fail(
            503,
            "CATALOGUE_OFFLINE",
            "Costco subcategories are unavailable.",
          );
        cached = fallback;
        expires = Date.now() + 30000;
        return fallback;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}
