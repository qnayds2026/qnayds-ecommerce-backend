// Runs docs/order-sheet/Code.gs against a small in-memory copy of the Google services it uses.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CODE = fs.readFileSync(path.join(__dirname, "../../docs/order-sheet/Code.gs"), "utf8");

function loadScript({ sheet, orders, secret, fetch, pushSecret = "" }) {
  const env = { sheet: sheet.map((r) => [...r]), orders, sharing: "restricted", sent: [], triggers: [] };
  const store = { QCART_API_URL: "https://api.test/", ORDER_SHEET_SECRET: secret, ORDER_PUSH_SECRET: pushSecret };

  const range = (row, column) => {
    const cell = {
      getDataValidation: () => null,
      getValue: () => (env.beforeWrite?.(), env.sheet[row - 1]?.[column - 1] ?? ""),
      setNumberFormat: () => cell,
      setValue: (value) => {
        if (typeof value === "string" && value.startsWith("=")) throw new Error("wrote a formula");
        while (env.sheet.length < row) env.sheet.push(Array(env.sheet[0].length).fill(""));
        env.sheet[row - 1][column - 1] = value;
        return cell;
      },
    };
    return cell;
  };

  const context = {
    console,
    SpreadsheetApp: {
      flush: () => {},
      openById: () => ({
        getSheetByName: () => ({
          getDataRange: () => ({ getValues: () => env.sheet.map((r) => [...r]) }),
          getMaxRows: () => 1000,
          getRange: range,
        }),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => store[k] ?? null,
        getProperties: () => ({ ...store }),
        setProperty: (k, v) => (store[k] = v),
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => (env.beforeLock?.(), true), releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ setMimeType: () => JSON.parse(text) }),
    },
    DriveApp: {
      Access: { ANYONE: "ANYONE", ANYONE_WITH_LINK: "LINK" },
      Permission: { EDIT: "EDIT" },
      getFileById: () => {
        if (env.sharing === "unknown") throw new Error("no access");
        return { getSharingAccess: () => (env.sharing === "open" ? "LINK" : "PRIVATE"), getSharingPermission: () => "EDIT" };
      },
    },
    ScriptApp: {
      getProjectTriggers: () => [],
      newTrigger: (name) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => env.triggers.push(name) }) }) }),
    },
    Utilities: { formatDate: (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date) },
    UrlFetchApp: {
      fetch: (url, options) => {
        if (fetch) return fetch(url, options);
        let data = env.orders;
        env.afterFetch?.();
        if (options.method === "post") {
          const { updates } = JSON.parse(options.payload);
          env.sent.push(...updates);
          data = updates.map((u) => ({ id: u.id, result: "updated" }));
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ data }) };
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(CODE, context);
  env.run = (name, event) => context[name](event);
  env.saved = store;
  return env;
}

module.exports = { loadScript };
