const cron = require("node-cron");
const { prisma } = require("../config/db");
const { getOrderSheetConfig } = require("../modules/order-sheet/order-sheet.config");
const { createSheetClient } = require("../modules/order-sheet/google-sheets.client");
const { syncOrderSheet } = require("../modules/order-sheet/order-sheet.service");

const DELAY_MS = 3000; // groups several quick changes into one update
const RETRY_MS = 60 * 1000;
const MAX_RETRIES = 5; // after that, the hourly run tries again
const OVERLAP_MS = 2 * 60 * 1000; // re-check changes that were still being saved last time
const LOCK_ID = 7411902; // any fixed number, used only by this job

// Order changes all come through these routes, so the order code itself needs no changes.
const ORDER_ROUTES =
  /\/(orders|seller-orders|checkout|payments|webhooks|reseller|shipments?|returns|products)(\/|$)/;

let config = null;
let client = null;
let timer = null;
let dueAt = 0;
let isRunning = false;
let runAgain = false;
let failures = 0;
let lastSyncAt = null;

async function runOrderSheetJob() {
  if (!config) return;
  if (isRunning) {
    runAgain = true;
    return;
  }

  isRunning = true;
  const startedAt = Date.now();

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // Two copies of the server overlap during a deploy. Only one may add rows at a time.
        const [{ locked }] =
          await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${LOCK_ID}::bigint) AS locked`;
        if (!locked) throw new Error("another server is updating the sheet");

        return syncOrderSheet({
          db: tx,
          client,
          since: lastSyncAt && new Date(lastSyncAt - OVERLAP_MS),
        });
      },
      { maxWait: 10000, timeout: 120000 }
    );

    lastSyncAt = startedAt;
    failures = 0;
    if (result.added || result.updated) {
      console.log(`Order sheet: ${result.added} added, ${result.updated} updated.`);
    }
  } catch (error) {
    // lastSyncAt is unchanged, so the next run picks up everything this one missed.
    failures += 1;
    console.error("Order sheet update failed:", error.message);
    if (failures <= MAX_RETRIES) schedule(RETRY_MS);
  } finally {
    isRunning = false;
    if (runAgain) {
      runAgain = false;
      schedule(DELAY_MS);
    }
  }
}

function schedule(delay) {
  const at = Date.now() + delay;
  if (timer && dueAt <= at) return; // already due sooner
  clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(() => {
    timer = null;
    runOrderSheetJob();
  }, delay);
  timer.unref();
}

// Updates the sheet shortly after a request that may have changed an order.
// It runs after the response is sent, so a slow or failing sheet never affects a customer.
function orderSheetMiddleware(req, res, next) {
  if (config && req.method !== "GET" && ORDER_ROUTES.test(req.path)) {
    res.on("finish", () => {
      if (res.statusCode < 400) {
        failures = 0;
        schedule(DELAY_MS);
      }
    });
  }
  next();
}

function startOrderSheetJob() {
  try {
    config = getOrderSheetConfig();
  } catch (error) {
    // A mistake in these settings must not stop the shop from starting.
    console.error("Order sheet is off:", error.message);
    return;
  }

  if (!config) {
    console.log("Order sheet is off: it is not configured.");
    return;
  }

  client = createSheetClient(config);
  // Hourly, with the return escalation job, so an idle database is not woken more often.
  cron.schedule("0 * * * *", runOrderSheetJob);
  schedule(DELAY_MS); // the first run checks every order, including existing ones
  console.log("Order sheet is on.");
}

module.exports = { startOrderSheetJob, runOrderSheetJob, orderSheetMiddleware };
