const order = { id: "o1", userId: "u1", orderNumber: "ORD-1", status: "PENDING_PAYMENT", payments: [{ method: "COD" }] };
const mockLog = [];

jest.mock("../../src/config/db", () => ({ prisma: { $transaction: jest.fn(), sellerOrder: { findFirst: jest.fn() } } }));
jest.mock("../../src/modules/payments/order-confirmation", () => ({ confirmOrder: jest.fn() }));
jest.mock("../../src/modules/notifications/notifications.service", () => ({ createManyNotifications: jest.fn() }));
jest.mock("../../src/services/ownership.service", () => ({ getSellerByUser: jest.fn() }));
jest.mock("../../src/services/stock.service", () => ({ applyStockForOrderStatus: jest.fn(), STATUS_TRANSACTION_OPTIONS: {} }));
jest.mock("../../src/modules/webhooks/razorpay.events", () => ({ handlers: { "payment.captured": jest.fn() } }));

const { prisma } = require("../../src/config/db");
const { confirmOrder } = require("../../src/modules/payments/order-confirmation");
const { getSellerByUser } = require("../../src/services/ownership.service");
const { handlers } = require("../../src/modules/webhooks/razorpay.events");
const { onPaymentCaptured } = jest.requireActual("../../src/modules/webhooks/webhooks.hooks");
const { adminConfirm } = require("../../src/modules/orders/order-actions");
const { processEvent } = require("../../src/modules/webhooks/webhooks.service");
const { updateSellerOrderStatus } = require("../../src/services/orders.service");
const { pushOrderSheet } = require("../../src/modules/order-sheet/order-sheet.push");

const URL = "https://script.test/exec";
const SECRET = "push-secret-push-secret-push-secret";
const reply = (answer, status = 200) => ({ status, json: async () => answer });
const settle = () => new Promise((resolve) => setImmediate(resolve));
const realFetch = global.fetch;
let errors;

beforeEach(() => {
  jest.clearAllMocks();
  mockLog.length = 0;
  process.env.ORDER_SHEET_PUSH_URL = URL;
  process.env.ORDER_PUSH_SECRET = SECRET;
  errors = jest.spyOn(console, "error").mockImplementation(() => {});
  global.fetch = jest.fn(async () => (mockLog.push("push"), reply({ ok: true })));
  prisma.$transaction.mockImplementation(async (work) => {
    const result = await work(tx);
    mockLog.push("commit");
    return result;
  });
  confirmOrder.mockResolvedValue("CONFIRMED");
});
afterAll(() => {
  global.fetch = realFetch;
  delete process.env.ORDER_SHEET_PUSH_URL;
  delete process.env.ORDER_PUSH_SECRET;
});

const tx = {
  order: { findUnique: jest.fn(async () => order) },
  sellerOrder: { updateMany: jest.fn(async () => ({ count: 1 })), findMany: jest.fn(async () => []), findUnique: jest.fn(async () => ({ id: "so1" })) },
  orderStatusHistory: { create: jest.fn() },
  webhookEvent: { create: jest.fn(async () => ({ id: "w1" })), update: jest.fn() },
};

const confirmAsAdmin = async () => {
  const res = { json: jest.fn() };
  const next = jest.fn();
  await adminConfirm({ validated: { params: { orderId: "o1" } }, user: { id: "admin" } }, res, next);
  await settle();
  return { res, next };
};
const payOnline = async () => {
  handlers["payment.captured"].mockImplementation(async (t, { notifications }) => {
    await onPaymentCaptured(t, { id: "p1", orderId: "o1" }, notifications);
    return "APPLIED";
  });
  const outcome = await processEvent({ eventId: "e1", event: { event: "payment.captured" } });
  await settle();
  return outcome;
};
const sellerSets = async (from, status) => {
  getSellerByUser.mockResolvedValue({ id: "s1" });
  prisma.sellerOrder.findFirst.mockResolvedValue({ id: "so1", orderId: "o1", status: from, shipment: null });
  await updateSellerOrderStatus({ id: "u2" }, "so1", { status });
  await settle();
};

describe("a push follows each way an order is confirmed, after the commit", () => {
  test("COD, confirmed by the admin", async () => {
    const { res } = await confirmAsAdmin();
    expect(mockLog).toEqual(["commit", "push"]);
    expect(res.json).toHaveBeenCalledWith({ success: true, message: "Order confirmed" });
  });

  test("prepaid, confirmed by the payment webhook", async () => {
    expect(await payOnline()).toBe("APPLIED");
    expect(mockLog).toEqual(["commit", "push"]);
  });

  test("confirmed by the seller, but not for the seller's other statuses", async () => {
    await sellerSets("PENDING_PAYMENT", "CONFIRMED");
    expect(mockLog).toEqual(["commit", "push"]);
    await sellerSets("CONFIRMED", "PROCESSING");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("no push when the confirmation is rolled back or the payment confirmed nothing", async () => {
    confirmOrder.mockRejectedValueOnce(new Error("rolled back"));
    await confirmAsAdmin();
    confirmOrder.mockResolvedValueOnce("CANCELLED");
    await payOnline();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the push", () => {
  test("sends the secret in the body, with a timeout", async () => {
    await pushOrderSheet();
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(URL);
    expect(JSON.parse(options.body)).toEqual({ secret: SECRET });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  test.each(["ORDER_SHEET_PUSH_URL", "ORDER_PUSH_SECRET"])("does nothing without %s", async (name) => {
    delete process.env[name];
    await pushOrderSheet();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("the confirmation does not wait for a push that hangs", async () => {
    let finish;
    fetch.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { res } = await confirmAsAdmin();
    expect(res.json).toHaveBeenCalled();
    finish(reply({ ok: true }));
    await settle();
  });

  test.each([
    ["network error", () => Promise.reject(new Error(`bad ${SECRET} ${URL}`))],
    ["refused", () => Promise.resolve(reply({ ok: false, error: "not allowed" }))],
    ["web page instead of an answer", () => Promise.resolve({ status: 200, json: async () => { throw new SyntaxError("<"); } })],
  ])("%s: the order is still confirmed, and the log has no secret or address", async (name, answer) => {
    fetch.mockImplementationOnce(answer);
    const { res, next } = await confirmAsAdmin();
    expect(res.json).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(new RegExp(`${SECRET}|script.test`));
  });

  test("confirmations during a push share one more push, and a later one pushes again", async () => {
    let finish;
    fetch.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = pushOrderSheet();
    pushOrderSheet();
    pushOrderSheet();
    expect(fetch).toHaveBeenCalledTimes(1);
    finish(reply({ ok: true }));
    await first;
    expect(fetch).toHaveBeenCalledTimes(2);
    await pushOrderSheet();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
