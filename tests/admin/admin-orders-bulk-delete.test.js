jest.mock("../../src/config/db", () => {
  const { createFakePrisma } = require("../helpers/fakePrisma");
  return { prisma: createFakePrisma(), connectDatabase: jest.fn() };
});

const request = require("supertest");
const jwt = require("jsonwebtoken");
const { prisma } = require("../../src/config/db");
const { getKeepReason } = require("../../src/modules/orders/order-permanent-delete");
const app = require("../../server");

const URL = "/api/v1/admin/orders/bulk-delete";
const HOUR = 60 * 60 * 1000;

const payment = (data) => ({
  method: "ONLINE",
  status: "CREATED",
  capturedAt: null,
  requiresReview: false,
  refunds: [],
  createdAt: new Date(Date.now() - 48 * HOUR),
  ...data,
});
const keepReason = (...payments) => getKeepReason({ payments, settledEarnings: 0 });

describe("getKeepReason", () => {
  test.each(["AUTHORIZED", "CAPTURED", "REFUND_PENDING", "REFUNDED"])(
    "keeps orders with a %s online payment",
    (status) => expect(keepReason(payment({ status }))).toMatch(/Paid online/)
  );

  test("keeps online payments with a refund or flagged for review", () => {
    expect(keepReason(payment({ status: "FAILED", refunds: [{ id: "r" }] }))).toMatch(/Paid online/);
    expect(keepReason(payment({ status: "FAILED", requiresReview: true }))).toMatch(/Paid online/);
  });

  test("keeps a recent unfinished online payment, but not an abandoned one", () => {
    expect(keepReason(payment({ createdAt: new Date(Date.now() - HOUR) }))).toMatch(/24 hours/);
    expect(keepReason(payment())).toBeNull();
  });

  test("keeps orders in a reseller payout", () => {
    expect(getKeepReason({ payments: [], settledEarnings: 1 })).toMatch(/reseller payout/);
  });

  test("allows cash on delivery orders, collected or not", () => {
    expect(keepReason(payment({ method: "COD", status: "PENDING", createdAt: new Date() }))).toBeNull();
    expect(keepReason(payment({ method: "COD", status: "CAPTURED", capturedAt: new Date() }))).toBeNull();
  });
});

describe("POST /api/v1/admin/orders/bulk-delete", () => {
  let found;

  async function send(role, body) {
    await prisma.user.create({ data: { id: "user-1", email: "a@test.com", role } });
    const token = jwt.sign({ sub: "user-1", role }, process.env.JWT_ACCESS_SECRET, { expiresIn: "15m" });
    return request(app).post(URL).set("Authorization", `Bearer ${token}`).send(body);
  }

  beforeEach(() => {
    prisma._reset();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    found = {};
    const table = () => ({ deleteMany: jest.fn() });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn(),
      order: {
        findUnique: jest.fn(async ({ where }) => found[where.id] || null),
        delete: jest.fn(),
      },
      resellerEarningEvent: table(), resellerEarning: table(), returnRequest: table(),
      payment: table(), review: table(), invoice: table(), orderStatusHistory: table(),
      shipment: table(), orderItem: table(), sellerOrder: table(),
    };
    prisma.$transaction = jest.fn((run) => run(tx));
    prisma.tx = tx;
  });
  afterEach(() => jest.restoreAllMocks());

  const order = (id, payments) => ({
    id, orderNumber: `QO-${id}`, payments,
    orderItems: [], sellerOrders: [], returnRequests: [], resellerEarnings: [],
  });

  test("deletes allowed orders and reports the ones it kept", async () => {
    found.a = order("a", []);
    found.b = order("b", [payment({ status: "CAPTURED" })]);

    const res = await send("ADMIN", { orderIds: ["a", "a", "b", "missing"] });

    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toEqual([{ id: "a", orderNumber: "QO-a" }]);
    expect(res.body.data.skipped.map((s) => s.id)).toEqual(["b", "missing"]);
    expect(prisma.tx.order.delete).toHaveBeenCalledTimes(1);
  });

  test("a database error on one order does not stop the others or leak details", async () => {
    found.a = order("a", []);
    found.c = order("c", []);
    prisma.tx.order.delete.mockRejectedValueOnce(new Error("secret detail"));

    const res = await send("ADMIN", { orderIds: ["a", "c"] });

    expect(res.body.data.deleted.map((d) => d.id)).toEqual(["c"]);
    expect(res.body.data.skipped[0].reason).not.toMatch(/secret/);
  });

  test("rejects an empty list, more than 50 orders, and non-admins", async () => {
    expect((await send("ADMIN", { orderIds: [] })).status).toBe(400);
    prisma._reset();
    expect((await send("ADMIN", { orderIds: Array(51).fill("a") })).status).toBe(400);
    for (const role of ["CUSTOMER", "SELLER"]) {
      prisma._reset();
      expect((await send(role, { orderIds: ["a"] })).status).toBe(403);
    }
    expect((await request(app).post(URL).send({ orderIds: ["a"] })).status).toBe(401);
  });
});
