const { getOrderSheetConfig } = require("../../src/modules/order-sheet/order-sheet.config");
const { toSheetDate } = require("../../src/modules/order-sheet/order-sheet.columns");
const { planChanges, syncOrderSheet } = require("../../src/modules/order-sheet/order-sheet.service");

// The heading row of the team's ORDER tab, with its own spacing and the unnamed COD column.
const HEADER = [
  "SL.NO", "PRODUCT NAME", "        QTY", "WHOLE SALE PRICE", "DELIVERY+COD", "PACKING CHARGE",
  "QNAYDS PROFIT", "RESELLER PRICE", "RESELLERS PROFIT", " ", "CUSTOMER NAME", "ADDRESS FORM",
  "PHONE NUMBER", " TRACKING ID", "DISPATCHED DATE", "DELIVERY STATUS", "RESELLER NAME",
  "PAYMENT SETTELED", "COD CREDITTED FROM POST OFFICE", "REPLACEMENT", "FOLLOW UP BY RINSHA",
  "    EXPENSE ACCOUNT", "", "", "", "QCART ORDER NO",
];
const COL = { serial: 0, product: 1, qty: 2, price: 7, margin: 8, cod: 9, customer: 10, address: 11, phone: 12, tracking: 13, dispatched: 14, status: 15, reseller: 16, prepaid: 18, order: 25 };

const typedRow = (serial) => {
  const row = Array(25).fill("");
  Object.assign(row, { 0: String(serial), 1: "HOOK", 2: "1", 10: "TYPED BY HAND", 12: "9000000000" });
  return row;
};
const expenseRow = () => {
  const row = Array(25).fill("");
  Object.assign(row, { 21: "1/12/2026", 22: "POST OFFICE", 23: "500", 24: "SW" });
  return row;
};

const makeOrder = (over = {}) => ({
  orderNumber: "ORD-1",
  status: "CONFIRMED",
  hiddenByAdminAt: null,
  shippingCharge: "0",
  deliveryName: "Test Customer",
  deliveryPhone: "9876543210",
  deliveryAddressLine1: "1 Test Street",
  deliveryAddressLine2: null,
  deliveryCity: "Kochi",
  deliveryState: "Kerala",
  deliveryPostalCode: "682001",
  reseller: { displayName: "Niyas" },
  payments: [{ method: "COD" }],
  orderItems: [
    { sellerOrderId: "so-1", productName: "Solar Wall Lamp", variantName: "Standard", quantity: 1, subtotal: "279", resellerMargin: "120" },
  ],
  sellerOrders: [{ id: "so-1", status: "CONFIRMED", shipment: null }],
  ...over,
});
const shipped = (shipment, status = "SHIPPED") => ({
  status,
  sellerOrders: [{ id: "so-1", status, shipment: { trackingNumber: "CL1IN", status, shippedAt: new Date("2026-12-31T20:00:00Z"), ...shipment } }],
});

// Applies the planned cells, as the real sheet would.
function apply(rows, cells) {
  const next = rows.map((r) => [...r]);
  for (const { row, column, value } of cells) {
    while (next.length <= row) next.push([]);
    while (next[row].length <= column) next[row].push("");
    next[row][column] = String(value);
  }
  return next;
}

describe("planChanges", () => {
  const sheet = [HEADER, typedRow(2), typedRow(1), expenseRow()];

  test("adds a confirmed order below the last order, leaving typed rows and expenses alone", () => {
    const { cells, added } = planChanges(sheet, [makeOrder()]);
    expect(added).toBe(1);
    expect(new Set(cells.map((c) => c.row))).toEqual(new Set([3]));

    const row = apply(sheet, cells)[3];
    expect(row[COL.order]).toBe("ORD-1");
    expect(row[COL.serial]).toBe("3");
    expect(row[COL.product]).toBe("SOLAR WALL LAMP");
    expect(row[COL.price]).toBe("279");
    expect(row[COL.margin]).toBe("120");
    expect(row[COL.cod]).toBe("399");
    expect(row[COL.customer]).toBe("Test Customer");
    expect(row[COL.address]).toBe("1 Test Street, Kochi, Kerala, 682001");
    expect(row[COL.phone]).toBe("9876543210");
    expect(row[COL.reseller]).toBe("NIYAS");
    expect(row[COL.status]).toBe("");
    expect(row[22]).toBe("POST OFFICE");
  });

  test("running again adds and changes nothing", () => {
    const order = makeOrder(shipped());
    const rows = apply(sheet, planChanges(sheet, [order]).cells);
    expect(planChanges(rows, [order])).toEqual({ cells: [], added: 0, updated: 0 });
  });

  test("fills tracking, dispatch date (IST) and status when the order ships", () => {
    const rows = apply(sheet, planChanges(sheet, [makeOrder()]).cells);
    const { cells, updated } = planChanges(rows, [makeOrder(shipped())]);
    expect(updated).toBe(1);
    expect(cells.map((c) => [c.column, c.value])).toEqual([
      [COL.tracking, "CL1IN"],
      [COL.dispatched, 46388], // 1 January 2027: 20:00 UTC on the 31st is already the next day in India
      [COL.status, "ON THE WAY"],
    ]);
  });

  test("never overwrites what the team typed or moves a status back", () => {
    const rows = apply(sheet, planChanges(sheet, [makeOrder()]).cells);
    rows[3][COL.tracking] = "TYPED";
    rows[3][COL.dispatched] = "30/12/2026";
    rows[3][COL.status] = "DELIVERED";
    rows[3][COL.customer] = "Corrected Name";
    expect(planChanges(rows, [makeOrder(shipped())]).cells).toEqual([]);
  });

  test("marks a listed order cancelled, but never adds cancelled, unpaid or hidden orders", () => {
    const cancelled = makeOrder({ status: "CANCELLED", sellerOrders: [{ id: "so-1", status: "CANCELLED", shipment: null }] });
    const rows = apply(sheet, planChanges(sheet, [makeOrder()]).cells);
    expect(planChanges(rows, [cancelled]).cells.map((c) => c.value)).toEqual(["CANCELLED"]);

    for (const order of [cancelled, makeOrder({ status: "PENDING_PAYMENT" }), makeOrder({ hiddenByAdminAt: new Date() })]) {
      expect(planChanges(sheet, [order]).cells).toEqual([]);
    }
  });

  test("writes one row per product, and the COD amounts add up to the order total", () => {
    const order = makeOrder({
      shippingCharge: "40",
      payments: [{ method: "ONLINE" }],
      orderItems: [
        { sellerOrderId: "so-1", productName: "Portable Mesh Nebulizer", variantName: "Standard", quantity: 2, subtotal: "498", resellerMargin: "150" },
        { sellerOrderId: "so-1", productName: "T-Shirt", variantName: "Red", quantity: 1, subtotal: "100", resellerMargin: null },
      ],
    });
    const rows = apply(sheet, planChanges(sheet, [order]).cells);
    expect(rows[3][COL.product]).toBe("MESH NEBULIZER");
    expect(rows[4][COL.product]).toBe("T-SHIRT - RED");
    expect(Number(rows[3][COL.cod]) + Number(rows[4][COL.cod])).toBe(498 + 300 + 100 + 40);
    expect(rows[3][COL.prepaid]).toBe("PREPAID");
    expect([rows[3][COL.serial], rows[4][COL.serial]]).toEqual(["3", "4"]);
  });

  test("skips a row whose phone number belongs to someone else", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const rows = apply(sheet, planChanges(sheet, [makeOrder()]).cells);
    rows[3][COL.phone] = "9000000000";
    expect(planChanges(rows, [makeOrder(shipped())]).cells).toEqual([]);
    warn.mockRestore();
  });

  test("refuses a sheet without the order number heading", () => {
    expect(() => planChanges([HEADER.slice(0, 25)], [makeOrder()])).toThrow("QCART ORDER NO");
  });
});

test("does not contact Google when no order changed", async () => {
  const client = { read: jest.fn(), write: jest.fn() };
  const db = { order: { findMany: jest.fn().mockResolvedValue([]) } };
  await syncOrderSheet({ db, client, since: new Date() });
  expect(client.read).not.toHaveBeenCalled();
});

describe("settings", () => {
  const key = JSON.stringify({ client_email: "a@b.iam.gserviceaccount.com", private_key: "secret-key" });
  const url = "https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz/edit?usp=sharing";

  test("is off when not configured", () => {
    expect(getOrderSheetConfig({})).toBeNull();
    expect(getOrderSheetConfig({ ORDERS_SHEET_URL: url })).toBeNull();
  });

  test("reads the link and the key as JSON or base64", () => {
    for (const value of [key, Buffer.from(key).toString("base64")]) {
      expect(getOrderSheetConfig({ ORDERS_SHEET_URL: url, GOOGLE_SERVICE_ACCOUNT_JSON: value })).toEqual({
        spreadsheetId: "1abcdefghijklmnopqrstuvwxyz",
        tabName: "ORDER",
        email: "a@b.iam.gserviceaccount.com",
        privateKey: "secret-key",
      });
    }
  });

  test("never repeats the key in an error", () => {
    expect(() => getOrderSheetConfig({ ORDERS_SHEET_URL: url, GOOGLE_SERVICE_ACCOUNT_JSON: "{secret-key" })).toThrow(/^(?!.*secret-key)/);
  });
});

test("toSheetDate matches the serial Google Sheets uses", () => {
  expect(toSheetDate(new Date("2026-11-25T06:00:00Z"))).toBe(46351); // 25/11/2026 in the team's sheet
});
