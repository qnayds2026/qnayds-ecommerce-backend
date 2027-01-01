const { JWT } = require("google-auth-library");

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const TIMEOUT_MS = 20000;

// { value } or { value, format } as the Sheets API expects it.
// stringValue is stored as text, so a customer name such as "=IMPORTXML(...)" never runs as a formula.
function toCellData({ value, format }) {
  return {
    userEnteredValue:
      typeof value === "number" ? { numberValue: value } : { stringValue: String(value) },
    ...(format && { userEnteredFormat: { numberFormat: format } }),
  };
}

// A small client for one tab of one spreadsheet. Rows and columns are counted from 0.
function createSheetClient({ spreadsheetId, tabName, email, privateKey }) {
  const auth = new JWT({
    email,
    key: privateKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  async function request(method, path, data) {
    try {
      const res = await auth.request({
        url: `${API}/${spreadsheetId}${path}`,
        method,
        data,
        timeout: TIMEOUT_MS,
      });
      return res.data;
    } catch (error) {
      // Rethrow only the reason: the original error carries the request, with customer details.
      const status = error.response?.status;
      const reason =
        error.response?.data?.error?.message || error.code || "request failed";
      if (status === 403 || status === 404) {
        throw new Error(
          `Google Sheets refused access (${status}): ${reason}. Share the sheet with ${email} as an Editor.`
        );
      }
      throw new Error(`Google Sheets error${status ? ` (${status})` : ""}: ${reason}`);
    }
  }

  return {
    async read() {
      const info = await request(
        "GET",
        "?fields=sheets.properties(sheetId,title,gridProperties(rowCount))"
      );
      const tab = info.sheets
        .map((s) => s.properties)
        .find((p) => p.title.trim().toLowerCase() === tabName.toLowerCase());
      if (!tab) throw new Error(`The order sheet has no tab named "${tabName}"`);

      const range = `'${tab.title.replace(/'/g, "''")}'`;
      const data = await request("GET", `/values/${encodeURIComponent(range)}`);
      return {
        tab: { sheetId: tab.sheetId, rowCount: tab.gridProperties.rowCount },
        rows: data.values || [],
      };
    },

    // cells: [{ row, column, value, format? }]. All of them are written, or none.
    async write(tab, cells) {
      if (cells.length === 0) return;

      const requests = [];
      const missingRows = Math.max(...cells.map((c) => c.row)) + 1 - tab.rowCount;
      if (missingRows > 0) {
        requests.push({
          appendDimension: { sheetId: tab.sheetId, dimension: "ROWS", length: missingRows },
        });
      }
      for (const cell of cells) {
        requests.push({
          updateCells: {
            start: { sheetId: tab.sheetId, rowIndex: cell.row, columnIndex: cell.column },
            rows: [{ values: [toCellData(cell)] }],
            fields: cell.format
              ? "userEnteredValue,userEnteredFormat.numberFormat"
              : "userEnteredValue",
          },
        });
      }
      await request("POST", ":batchUpdate", { requests });
    },
  };
}

module.exports = { createSheetClient };
