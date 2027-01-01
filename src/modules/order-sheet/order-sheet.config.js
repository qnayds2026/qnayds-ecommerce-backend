// Settings for copying confirmed orders to the team's Google Sheet.
// The feature is off until ORDERS_SHEET_URL and GOOGLE_SERVICE_ACCOUNT_JSON are both set.

const DEFAULT_TAB = "ORDER";

// Accepts the link copied from the browser, or just the spreadsheet id.
function parseSheetUrl(value) {
  const text = String(value || "").trim();
  if (!text) return null;

  const id = text.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || text;
  if (!/^[\w-]{20,}$/.test(id)) {
    throw new Error("ORDERS_SHEET_URL is not a Google Sheet link");
  }
  return id;
}

// The content of the service account key file, as plain JSON or base64.
function parseServiceAccount(value) {
  const text = String(value || "").trim();
  if (!text) return null;

  let key;
  try {
    key = JSON.parse(
      text.startsWith("{") ? text : Buffer.from(text, "base64").toString("utf8")
    );
  } catch {
    // Never include the value: it holds a private key.
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON");
  }

  if (!key?.client_email || !key?.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key");
  }
  return { email: key.client_email, privateKey: key.private_key };
}

function getOrderSheetConfig(env = process.env) {
  const spreadsheetId = parseSheetUrl(env.ORDERS_SHEET_URL);
  const account = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (!spreadsheetId || !account) return null;

  return {
    spreadsheetId,
    tabName: (env.ORDERS_SHEET_TAB || "").trim() || DEFAULT_TAB,
    ...account,
  };
}

module.exports = { getOrderSheetConfig };
