jest.mock("../../src/config/db", () => ({
  prisma: {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    sellerOrder: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    order: { findUnique: jest.fn(), updateMany: jest.fn() },
    orderItem: { findMany: jest.fn() },
    orderStatusHistory: { create: jest.fn() },
    shipment: { updateMany: jest.fn() },
    shipmentEvent: { create: jest.fn() },
  },
}));

jest.mock("../../src/services/ownership.service", () => ({
  getSellerByUser: jest.fn(),
}));

jest.mock(
  "../../src/modules/notifications/notifications.service",
  () => ({ createManyNotifications: jest.fn() })
);

const { prisma } = require("../../src/config/db");
const { getSellerByUser } = require("../../src/services/ownership.service");
const {
  updateSellerOrderStatus,
} = require("../../src/services/orders.service");

const user = { id: "seller-user-1" };

function givenOrder(status, shipment = null) {
  prisma.sellerOrder.findFirst.mockResolvedValue({
    id: "seller-order-1",
    orderId: "order-1",
    status,
    shipment,
    order: { userId: "customer-1", orderNumber: "QO-1" },
  });
}

// SQL text and values of each stock statement
const stockCalls = () =>
  prisma.$executeRaw.mock.calls.map(([sql, ...values]) => ({
    sql: sql.join("?"),
    values,
  }));

beforeEach(() => {
  jest.clearAllMocks();
  prisma.$transaction.mockImplementation((callback) => callback(prisma));
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.sellerOrder.updateMany.mockResolvedValue({ count: 1 });
  prisma.sellerOrder.findMany.mockResolvedValue([]);
  prisma.shipment.updateMany.mockResolvedValue({ count: 1 });
  prisma.order.findUnique.mockResolvedValue({ status: "CONFIRMED" });
  prisma.orderItem.findMany.mockResolvedValue([
    { variantId: "variant-b", quantity: 1 },
    { variantId: "variant-a", quantity: 2 },
    { variantId: "variant-a", quantity: 3 },
    { variantId: null, quantity: 4 }, // product permanently deleted
  ]);
  getSellerByUser.mockResolvedValue({ id: "seller-1" });
});

describe("updateSellerOrderStatus - stock", () => {
  test("releases the reservation when the seller cancels", async () => {
    givenOrder("CONFIRMED");

    await updateSellerOrderStatus(user, "seller-order-1", {
      status: "CANCELLED",
    });

    const calls = stockCalls();
    expect(calls.map((c) => c.values)).toEqual([
      [5, "variant-a", 5],
      [1, "variant-b", 1],
    ]);
    calls.forEach((c) => expect(c.sql).not.toContain("quantityAvailable"));
  });

  test("fails the cancellation when stock cannot be released", async () => {
    givenOrder("CONFIRMED");
    prisma.$executeRaw.mockResolvedValue(0);

    await expect(
      updateSellerOrderStatus(user, "seller-order-1", { status: "CANCELLED" })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test("removes delivered units from available and reserved stock", async () => {
    givenOrder("SHIPPED");

    await updateSellerOrderStatus(user, "seller-order-1", {
      status: "DELIVERED",
    });

    const calls = stockCalls();
    expect(calls.map((c) => c.values)).toEqual([
      [5, 5, "variant-a"],
      [1, 1, "variant-b"],
    ]);
    calls.forEach((c) => {
      expect(c.sql).toContain('"quantityAvailable" - ?');
      expect(c.sql).toContain('"quantityReserved" - ?');
    });
  });

  test("does not touch stock for other status changes", async () => {
    givenOrder("CONFIRMED");

    await updateSellerOrderStatus(user, "seller-order-1", {
      status: "PROCESSING",
    });

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  test("does not touch stock when another request changed the order first", async () => {
    givenOrder("SHIPPED");
    prisma.sellerOrder.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      updateSellerOrderStatus(user, "seller-order-1", { status: "DELIVERED" })
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe("updateSellerOrderStatus - shipment", () => {
  test("marks the shipment delivered together with the order", async () => {
    givenOrder("SHIPPED", { id: "shipment-1", status: "IN_TRANSIT" });

    await updateSellerOrderStatus(user, "seller-order-1", {
      status: "DELIVERED",
    });

    expect(prisma.shipment.updateMany).toHaveBeenCalledWith({
      where: { id: "shipment-1", status: "IN_TRANSIT" },
      data: { status: "DELIVERED" },
    });
    expect(prisma.shipmentEvent.create).toHaveBeenCalledTimes(1);
  });

  test("rejects delivery of a shipment returned to origin", async () => {
    givenOrder("SHIPPED", { id: "shipment-1", status: "RETURN_TO_ORIGIN" });

    await expect(
      updateSellerOrderStatus(user, "seller-order-1", { status: "DELIVERED" })
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
