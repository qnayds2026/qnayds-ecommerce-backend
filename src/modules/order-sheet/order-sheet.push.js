// Tells the Google Apps Script in docs/order-sheet that an order was confirmed, so that its row is
// in the sheet within seconds. The script's own 15-minute run is the backup, so nothing is retried.
// Off until ORDER_SHEET_PUSH_URL and ORDER_PUSH_SECRET are both set.
const TIMEOUT_MS = 60 * 1000; // the script may wait up to 30 seconds for a run that is still working

let sending = false;
let sendAgain = false;

async function send(url, secret) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Apps Script answers 200 for refused calls too, and with a web page when its access is wrong.
    const answer = await response.json().catch(() => null);
    if (!answer?.ok) {
      console.error(`Order sheet push was not accepted: HTTP ${response.status} ${answer?.error || ""}`.trim());
    }
  } catch (error) {
    // Only the name: a message can contain the address.
    console.error("Order sheet push failed:", error.name);
  }
}

// Call this after the confirmation is committed, and do not await it. It never throws.
// The script reads every confirmed order, so confirmations during a push share one more push.
async function pushOrderSheet() {
  const url = (process.env.ORDER_SHEET_PUSH_URL || "").trim();
  const secret = (process.env.ORDER_PUSH_SECRET || "").trim();
  if (!url || !secret) return;

  if (sending) {
    sendAgain = true;
    return;
  }
  sending = true;
  do {
    sendAgain = false;
    await send(url, secret);
  } while (sendAgain);
  sending = false;
}

module.exports = { pushOrderSheet };
