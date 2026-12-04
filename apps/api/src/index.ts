import { assertPaymentSchema } from "./payments/schema.js";
import { database } from "./db.js";
import { catalogueReader, developmentCatalogueUrl } from "./catalogue.js";
import { runJobs } from "./jobs.js";
import { dispatchPush, firebaseSender } from "./push.js";
import { createApp } from "./app.js";
import { refreshSampleGroups, seed } from "./seed.js";
const db = database();
const hostedCatalogueUrl = developmentCatalogueUrl();
const readCatalogue = catalogueReader(db, hostedCatalogueUrl);
await db.query("SELECT 1");
await assertPaymentSchema(db);
// Refresh sample groups only when demo mode is explicitly enabled. Hosted demos
// require a separate opt-in while retaining production cookies, TLS, and mail.
const demo = process.env.DEMO_ENABLED === "true";
const hostedDemo =
  demo &&
  process.env.NODE_ENV === "production" &&
  process.env.HOSTED_DEMO_ENABLED === "true";
if (demo && (process.env.NODE_ENV !== "production" || hostedDemo))
  await seed(db, readCatalogue);
const app = createApp(db, { readCatalogue, hostedCatalogueUrl });
const server = app.listen(Number(process.env.PORT ?? 4000), "0.0.0.0", () =>
  console.log(`POOLD API ready on port ${process.env.PORT ?? 4000}`),
);
let running = false;
const sender = firebaseSender();
const tick = async () => {
  if (running) return;
  running = true;
  try {
    await runJobs(db);
    await dispatchPush(db, sender);
    if (hostedDemo) await refreshSampleGroups(db, readCatalogue, "missing");
  } catch (e) {
    console.error("Order job failed:", e);
  } finally {
    running = false;
  }
};
const timer = setInterval(() => void tick(), 60_000);
void tick();
async function shutdown() {
  clearInterval(timer);
  server.close();
  await db.end();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
