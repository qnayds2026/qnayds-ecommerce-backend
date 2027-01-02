jest.mock("../../src/config/db", () => ({ prisma: { orderItem: { findUnique: jest.fn() }, order: { findMany: jest.fn() } } }));
jest.mock("../../src/services/shipping.service", () => ({ createShipment: jest.fn(), updateShipmentStatus: jest.fn() }));

const request = require("supertest");
const { prisma } = require("../../src/config/db");
const shipping = require("../../src/services/shipping.service");
const { applyUpdates, stepsTo } = require("../../src/modules/order-sheet/order-sheet.service");
const { toRows } = require("../../src/modules/order-sheet/order-sheet.rows");
const { loadScript } = require("./apps-script");

const SECRET = "x".repeat(32);

const dbItem = (shipment, status = "CONFIRMED") => ({
  order: { deliveryPhone: "+91 98765 43210" },
  sellerOrder: { id: "so-1", status, seller: { userId: "seller-user" }, shipment },
});
const update = (over) => ({ id: "item-1", phone: "9876543210", status: "ON THE WAY", tracking: "CL1IN", ...over });
const steps = () => shipping.updateShipmentStatus.mock.calls.map((c) => c[2].status);

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

describe("sheet status to QCart", () => {
  const apply = async (shipment, over, status) => {
    prisma.orderItem.findUnique.mockResolvedValue(dbItem(shipment, status));
    return (await applyUpdates([update(over)]))[0].result;
  };

  test("creates the shipment from the tracking ID and ships it through the normal steps", async () => {
    shipping.createShipment.mockResolvedValue({ id: "sh-1", status: "READY_TO_SHIP" });
    expect(await apply(null, {})).toBe("updated");
    expect(shipping.createShipment).toHaveBeenCalledWith(
      { id: "seller-user" },
      { sellerOrderId: "so-1", carrierName: "India Post", trackingNumber: "CL1IN" }
    );
    expect(steps()).toEqual(["PACKED", "SHIPPED"]);
  });

  test("does not ship without a tracking ID", async () => {
    expect(await apply(null, { tracking: "" })).toBe("tracking ID is missing");
    expect(shipping.createShipment).not.toHaveBeenCalled();
  });

  test.each([
    ["SHIPPED", "READY TO DELIVER", ["IN_TRANSIT"]],
    ["SHIPPED", "OUT FOR DELIVERY", ["IN_TRANSIT", "OUT_FOR_DELIVERY"]],
    ["SHIPPED", "DELIVERED", ["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"]],
    ["SHIPPED", "RETURNED", ["IN_TRANSIT", "RETURN_TO_ORIGIN"]],
  ])("%s to %s", async (from, to, expected) => {
    expect(await apply({ id: "sh-1", status: from }, { status: to }, "SHIPPED")).toBe("updated");
    expect(steps()).toEqual(expected);
  });

  test.each([
    ["moving back", { id: "sh-1", status: "OUT_FOR_DELIVERY" }, { status: "ON THE WAY" }, "SHIPPED", "unchanged"],
    ["a hold", { id: "sh-1", status: "SHIPPED" }, { status: "KEPT ON HOLD" }, "SHIPPED", "unchanged"],
    ["a delivered order", { id: "sh-1", status: "SHIPPED" }, { status: "RETURNED" }, "DELIVERED", "unchanged"],
    ["a cancelled order", null, {}, "CANCELLED", "order is CANCELLED"],
    ["an unconfirmed order", null, {}, "PENDING_PAYMENT", "order is PENDING_PAYMENT"],
    ["another customer's row", null, { phone: "9000000000" }, "CONFIRMED", "phone number does not match the order"],
  ])("changes nothing for %s", async (_name, shipment, over, status, expected) => {
    expect(await apply(shipment, over, status)).toBe(expected);
    expect(shipping.createShipment).not.toHaveBeenCalled();
    expect(shipping.updateShipmentStatus).not.toHaveBeenCalled();
  });

  test("one failing row does not stop the next, and hides internal errors", async () => {
    prisma.orderItem.findUnique.mockRejectedValueOnce(new Error("db password")).mockResolvedValueOnce(null);
    expect((await applyUpdates([update(), update()])).map((r) => r.result)).toEqual(["failed, will retry", "order not found"]);
  });

  test("never invents a failed delivery", () => {
    expect(stepsTo("READY_TO_SHIP", "RETURN_TO_ORIGIN")).not.toContain("DELIVERY_FAILED");
    expect(stepsTo("DELIVERED", "RETURN_TO_ORIGIN")).toBeNull();
  });
});

describe("access", () => {
  const app = require("../../server");
  const get = (secret) => request(app).get("/api/v1/order-sheet/rows").set("Authorization", `Bearer ${secret}`);
  afterEach(() => delete process.env.ORDER_SHEET_SECRET);

  test("is off without a long enough secret", async () => {
    expect((await get("")).status).toBe(404);
    process.env.ORDER_SHEET_SECRET = "short";
    expect((await get("short")).status).toBe(404);
  });

  test("needs the right secret", async () => {
    process.env.ORDER_SHEET_SECRET = SECRET;
    prisma.order.findMany.mockResolvedValue([]);
    expect((await get("wrong")).status).toBe(401);
    expect((await get(SECRET)).body).toEqual({ success: true, data: [] });
  });
});

describe("rows", () => {
  const order = {
    status: "CONFIRMED", hiddenByAdminAt: null, shippingCharge: "40",
    deliveryName: "Test", deliveryPhone: "9876543210", deliveryAddressLine1: "1 Test St,", deliveryAddressLine2: null,
    deliveryCity: "Kochi", deliveryState: "Kerala", deliveryPostalCode: "682001",
    reseller: { displayName: "Niyas" }, payments: [{ method: "ONLINE" }],
    orderItems: [
      { id: "a", sellerOrderId: "so", productName: "Portable Mesh Nebulizer", variantName: "Standard", quantity: 2, subtotal: "498", resellerMargin: "150" },
      { id: "b", sellerOrderId: "so", productName: "T-Shirt", variantName: "Red", quantity: 1, subtotal: "100", resellerMargin: null },
    ],
    sellerOrders: [{ id: "so", status: "CONFIRMED", shipment: null }],
  };

  test("one row per product, and the COD values add up to the order total", () => {
    const [a, b] = toRows(order);
    expect(a).toMatchObject({ product: "MESH NEBULIZER", quantity: 2, price: 498, margin: 300, cod: 838, prepaid: "PREPAID", reseller: "NIYAS", address: "1 Test St, Kochi, Kerala, 682001", status: "", canAdd: true });
    expect(b).toMatchObject({ product: "T-SHIRT - RED", cod: 100 });
  });

  test("cancelled and hidden orders are never added", () => {
    expect(toRows({ ...order, status: "CANCELLED" })[0].canAdd).toBe(false);
    expect(toRows({ ...order, hiddenByAdminAt: new Date() })[0].canAdd).toBe(false);
  });
});

describe("Apps Script", () => {
  const HEADER = ["SL.NO", "PRODUCT NAME", "        QTY", "WHOLE SALE PRICE", "RESELLER PRICE", "RESELLERS PROFIT", " ", "CUSTOMER NAME", "ADDRESS FORM", "PHONE NUMBER", " TRACKING ID", "DISPATCHED DATE", "DELIVERY STATUS", "RESELLER NAME", "COD CREDITTED FROM POST OFFICE", "EXPENSE ACCOUNT"];
  const typed = [1, "HOOK", 1, 90, "", "", 250, "Typed", "Addr", 9000000000, "", "", "ON THE WAY", "NIYAS", "", "x"];
  const expense = [...Array(15).fill(""), "500"];
  const qcart = (over = {}) => ({
    id: "item-1", canAdd: true, product: "HOOK", quantity: 2, price: 200, margin: 100, cod: 300, customer: "=1+1", address: "A", phone: "9876543210",
    reseller: "NEW NAME", prepaid: "", tracking: "", shippedAt: null, status: "", ...over,
  });
  const STATUS = 12;

  const start = (orders, sheet = [HEADER, typed, expense, expense]) => loadScript({ sheet, orders, secret: SECRET });

  test("adds an order once, below the last order, beside the expense list", () => {
    const env = start([qcart()]);
    env.run("sync");
    env.run("sync");
    expect(env.sheet).toHaveLength(4);
    expect(env.sheet[1]).toEqual(typed);
    expect(env.sheet[2]).toEqual([2, "HOOK", 2, "", 200, 100, 300, "1+1", "A", "9876543210", "", "", "", "NEW NAME", "", "500"]);
  });

  test("setup connects an order that is already in the sheet instead of adding it", () => {
    const row = [2, "HOOK", 2, "", 200, 100, 300, "Name", "A", 9876543210, "", "", "", "", "", ""];
    const env = start([qcart()], [HEADER, typed, row]);
    env.run("setup");
    expect(env.sheet).toHaveLength(3);
    expect(env.triggers).toEqual(["sync"]);
  });

  const HOURLY = [2, "HOOK", 2, "", 200, 100, 300, "Name", "A", 9876543210, "", "", "", "", "", ""];

  test("does not add an order that the hourly check already entered, and still updates it", () => {
    const env = start([qcart()], [HEADER, typed, HOURLY]);
    env.run("sync");
    expect(env.sheet).toHaveLength(3);
    env.orders = [qcart({ tracking: "CL1IN", status: "ON THE WAY" })];
    env.run("sync");
    expect(env.sheet).toHaveLength(3);
    expect(env.sheet[2][10]).toBe("CL1IN");
    expect(env.sheet[2][STATUS]).toBe("ON THE WAY");
  });

  test("never writes over a row that another system filled during the run", () => {
    const other = [2, "HOOK", 1, "", "", "", 199, "Shop order", "B", 9222222222, "", "", "", "", "", ""];
    const env = start([qcart()], [HEADER, typed]);
    env.beforeWrite = () => {
      env.beforeWrite = null;
      env.sheet.push([...other]);
    };
    expect(() => env.run("sync")).toThrow("just filled");
    expect(env.sheet[2]).toEqual(other);
    env.run("sync");
    expect(env.sheet.map((r) => r[7])).toEqual(["CUSTOMER NAME", "Typed", "Shop order", "1+1"]);
  });

  test("the same customer ordering the same product again gets a second row", () => {
    const env = start([qcart(), qcart({ id: "item-2" })], [HEADER, typed, HOURLY]);
    env.run("sync");
    env.run("sync");
    expect(env.sheet.map((r) => r[0])).toEqual(["SL.NO", 1, 2, 3]);
  });

  test("an older, already dispatched order of the same customer does not hide a new one", () => {
    const sent = [...HOURLY];
    sent[STATUS] = "DELIVERED";
    const env = start([qcart()], [HEADER, typed, sent]);
    env.run("sync");
    expect(env.sheet).toHaveLength(4);
    expect(env.sheet[2][STATUS]).toBe("DELIVERED");
    expect(env.sent).toEqual([]);
  });

  test("keeps the headings and the expense list, and leaves unknown values blank", () => {
    const env = start([qcart()]);
    env.run("sync");
    expect(env.sheet[0]).toEqual(HEADER);
    expect(env.sheet.slice(2).map((r) => r[15])).toEqual(["500", "500"]);
    expect(env.sheet[2][3]).toBe("");
  });

  test("sends a status changed in the sheet, but not rows the team typed", () => {
    const env = start([qcart()]);
    env.run("sync");
    env.sheet[2][10] = "CL1IN";
    env.sheet[2][STATUS] = "ON THE WAY";
    env.run("sync");
    expect(env.sent).toEqual([{ id: "item-1", phone: "9876543210", status: "ON THE WAY", tracking: "CL1IN" }]);
  });

  test("DELIVERED is sent only when it is still there on the next run", () => {
    const env = start([qcart()]);
    env.run("sync");
    env.sheet[2][STATUS] = "DELIVERED";
    env.run("sync");
    expect(env.sent).toEqual([]);
    env.sheet[2][STATUS] = "RETURNED"; // corrected, so the wait starts again
    env.run("sync");
    expect(env.sent).toEqual([]);
    env.run("sync");
    expect(env.sent.map((u) => u.status)).toEqual(["RETURNED"]);
  });

  test.each(["open", "unknown"])("sends nothing while the sharing is %s", (sharing) => {
    const env = start([qcart()]);
    env.run("sync");
    env.sharing = sharing;
    env.sheet[2][STATUS] = "ON THE WAY";
    env.run("sync");
    expect(env.sent).toEqual([]);
  });

  test("fills gaps from QCart, without overwriting the team or moving a status back", () => {
    const env = start([qcart()]);
    env.run("sync");
    env.sheet[2][10] = "TYPED";
    env.orders = [qcart({ tracking: "CL1IN", shippedAt: "2026-12-31T20:00:00Z", status: "ON THE WAY" })];
    env.run("sync");
    expect(env.sheet[2][10]).toBe("TYPED");
    expect(env.sheet[2][11].getDate()).toBe(1); // 20:00 UTC is already the next day in India
    expect(env.sheet[2][STATUS]).toBe("ON THE WAY");
    env.sheet[2][STATUS] = "OUT FOR DELIVERY";
    env.run("sync");
    expect(env.sheet[2][STATUS]).toBe("OUT FOR DELIVERY");
    expect(env.sent.map((u) => u.status)).toEqual(["OUT FOR DELIVERY"]);
  });

  test("does not touch a row that now holds another customer", () => {
    const env = start([qcart()]);
    env.run("sync");
    env.sheet[2][9] = 9111111111;
    env.orders = [qcart({ status: "CANCELLED", canAdd: false })];
    env.run("sync");
    expect(env.sheet[2][STATUS]).toBe("");
  });

  describe("push from QCart", () => {
    const PUSH = "p".repeat(32);
    const load = (orders, pushSecret = PUSH) => loadScript({ sheet: [HEADER, typed], orders, secret: SECRET, pushSecret });
    const body = (secret) => ({ postData: { contents: JSON.stringify({ secret }) } });
    const push = (env) => env.run("doPost", body(PUSH));

    test("adds the confirmed order straight away, once", () => {
      const env = load([qcart()]);
      expect(push(env)).toEqual({ ok: true });
      push(env);
      env.run("sync");
      expect(env.sheet.map((r) => r[7])).toEqual(["CUSTOMER NAME", "Typed", "1+1"]);
    });

    test.each([
      ["a wrong secret", body("x".repeat(32)), PUSH],
      ["no secret", body(undefined), PUSH],
      ["no body", {}, PUSH],
      ["a body that is not JSON", { postData: { contents: "secret" } }, PUSH],
      ["no secret set in the script", body(""), ""],
      ["a short secret set in the script", body("short"), "short"],
    ])("refuses %s without reading anything", (name, event, pushSecret) => {
      const env = load([qcart()], pushSecret);
      env.afterFetch = () => { throw new Error("read QCart"); };
      expect(env.run("doPost", event)).toEqual({ ok: false, error: "not allowed" });
      expect(env.sheet).toHaveLength(2);
    });

    test("never sends a status, and does not shorten the wait for DELIVERED", () => {
      const env = load([qcart()]);
      push(env);
      env.sheet[2][STATUS] = "DELIVERED";
      push(env);
      push(env);
      expect(env.saved.waiting).toBeUndefined();
      env.run("sync");
      push(env);
      expect(env.sent).toEqual([]);
      env.run("sync");
      expect(env.sent.map((u) => u.status)).toEqual(["DELIVERED"]);
    });

    test("a push between a scheduled run's reading and writing adds no second row", () => {
      const env = load([qcart()]);
      env.afterFetch = () => {
        env.afterFetch = null;
        push(env);
      };
      env.run("sync");
      expect(env.sheet).toHaveLength(3);
    });

    test("a push that waited for a scheduled run adds no second row, and still adds a newer order", () => {
      const env = load([qcart()]);
      env.beforeLock = () => {
        env.beforeLock = null;
        env.run("sync");
        env.orders = [qcart(), qcart({ id: "item-2", phone: "9123456780", customer: "Newer" })];
      };
      push(env);
      expect(env.sheet.map((r) => r[7])).toEqual(["CUSTOMER NAME", "Typed", "1+1", "Newer"]);
    });

    test("a failure is reported without details, and the next scheduled run adds the order", () => {
      const env = load([qcart()]);
      env.afterFetch = () => { throw new Error("QCart answered 500"); };
      expect(push(env)).toEqual({ ok: false, error: "failed, see the script executions" });
      env.afterFetch = null;
      env.run("sync");
      expect(env.sheet).toHaveLength(3);
    });
  });
});
