// Reject and delete actions for admin and seller.
// Reject = status CANCELLED + "Rejected: <reason>" in status history.
// Delete = hide from that panel only. The database record is kept.
const { prisma } = require("../../config/db");
const ApiError = require("../../utils/ApiError");
const asyncHandler = require("../../utils/asyncHandler");
const { getSellerByUser } = require("../../services/ownership.service");
const { createManyNotifications } = require("../notifications/notifications.service");

const { confirmOrder } = require("../payments/order-confirmation");
const { pushOrderSheet } = require("../order-sheet/order-sheet.push");

const REJECTABLE = ["PENDING_PAYMENT", "CONFIRMED", "PROCESSING"];
const DELETABLE = ["CANCELLED", "DELIVERED", "REFUNDED"];
const PAID = ["AUTHORIZED", "CAPTURED", "REFUND_PENDING"];
const CONFLICT = "Order changed. Please refresh and try again.";

async function rejectOrder({ orderId, sellerId, userId, reason }) {
  const note = `Rejected: ${reason}`;

  const order = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { sellerOrders: true, orderItems: true, payments: true },
    });
    if (!order) throw ApiError.notFound("Order not found");

    const active = order.sellerOrders.filter((so) => so.status !== "CANCELLED");

    // Total amount is for the whole order, so one seller cannot reject a part of it.
    if (sellerId && active.some((so) => so.sellerId !== sellerId)) {
      throw ApiError.badRequest(
        "This order has products from other sellers. Ask the admin to reject it."
      );
    }
    if (
      !REJECTABLE.includes(order.status) ||
      active.length === 0 ||
      active.some((so) => !REJECTABLE.includes(so.status))
    ) {
      throw ApiError.badRequest("This order cannot be rejected now");
    }
    if (order.payments.some((p) => PAID.includes(p.status))) {
      throw ApiError.badRequest(
        "This order is already paid online. Refund it before rejecting."
      );
    }

    const changed = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: "CANCELLED" },
    });
    if (changed.count !== 1) throw ApiError.conflict(CONFLICT);

    for (const so of active) {
      const result = await tx.sellerOrder.updateMany({
        where: { id: so.id, status: so.status },
        data: { status: "CANCELLED" },
      });
      if (result.count !== 1) throw ApiError.conflict(CONFLICT);
    }

    // Release reserved stock.
    const activeIds = new Set(active.map((so) => so.id));
    const items = order.orderItems.filter((i) => activeIds.has(i.sellerOrderId));
    for (const item of items) {
      if (!item.variantId) continue;
      const released = await tx.$executeRaw`
        UPDATE "inventory"
        SET "quantityReserved" = "quantityReserved" - ${item.quantity},
            "updatedAt" = NOW()
        WHERE "variantId" = ${item.variantId}
          AND "quantityReserved" >= ${item.quantity}
      `;
      if (released !== 1) throw ApiError.conflict("Unable to release reserved stock");
    }

    // Reseller earnings of a rejected order are cancelled.
    const earnings = await tx.resellerEarning.findMany({
      where: { orderId: order.id, status: "PENDING" },
    });
    if (earnings.length) {
      await tx.resellerEarning.updateMany({
        where: { id: { in: earnings.map((e) => e.id) }, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
      await tx.resellerEarningEvent.createMany({
        data: earnings.map((e) => ({
          earningId: e.id,
          type: "CANCELLED",
          amountDelta: e.amount.negated(),
          reason: note,
          actorId: userId,
        })),
      });
    }

    await tx.orderStatusHistory.createMany({
      data: [
        { orderId: order.id, oldStatus: order.status, newStatus: "CANCELLED", changedBy: userId, note },
        ...active.map((so) => ({
          orderId: order.id,
          sellerOrderId: so.id,
          oldStatus: so.status,
          newStatus: "CANCELLED",
          changedBy: userId,
          note,
        })),
      ],
    });

    return order;
  });

  // A notification failure must not fail the rejection.
  try {
    await createManyNotifications([
      {
        userId: order.userId,
        type: "ORDER_CANCELLED",
        title: "Order rejected",
        message: `Your order ${order.orderNumber} was rejected. ${reason}`,
        link: `/orders/${order.id}`,
        dedupeKey: `ORDER_CANCELLED:${order.userId}:${order.id}`,
      },
    ]);
  } catch (error) {
    console.error("[notifications] Order rejection notification failed:", error.message);
  }
}

async function findSellerOrder(user, sellerOrderId) {
  const seller = await getSellerByUser(user.id);
  if (!seller) throw ApiError.forbidden("Seller profile required");

  const sellerOrder = await prisma.sellerOrder.findFirst({
    where: { id: sellerOrderId, sellerId: seller.id },
  });
  if (!sellerOrder) throw ApiError.notFound("Order not found");
  return sellerOrder;
}

const adminReject = asyncHandler(async (req, res) => {
  await rejectOrder({
    orderId: req.validated.params.orderId,
    userId: req.user.id,
    reason: req.validated.body.reason,
  });
  res.json({ success: true, message: "Order rejected" });
});

const sellerReject = asyncHandler(async (req, res) => {
  const sellerOrder = await findSellerOrder(req.user, req.validated.params.orderId);
  await rejectOrder({
    orderId: sellerOrder.orderId,
    sellerId: sellerOrder.sellerId,
    userId: req.user.id,
    reason: req.validated.body.reason,
  });
  res.json({ success: true, message: "Order rejected" });
});

const adminDelete = asyncHandler(async (req, res) => {
  const order = await prisma.order.findUnique({
    where: { id: req.validated.params.orderId },
    include: { payments: true },
  });
  if (!order) throw ApiError.notFound("Order not found");
  if (!DELETABLE.includes(order.status)) {
    throw ApiError.badRequest("Reject the order before deleting it");
  }
  if (
    order.status === "DELIVERED" &&
    order.payments.some((p) => p.method === "COD" && p.status === "PENDING")
  ) {
    throw ApiError.badRequest("Mark the cash as collected before deleting");
  }

  await prisma.order.update({
    where: { id: order.id },
    data: { hiddenByAdminAt: new Date() },
  });
  res.json({ success: true, message: "Order deleted" });
});

const sellerDelete = asyncHandler(async (req, res) => {
  const sellerOrder = await findSellerOrder(req.user, req.validated.params.orderId);
  if (!DELETABLE.includes(sellerOrder.status)) {
    throw ApiError.badRequest("Reject the order before deleting it");
  }

  await prisma.sellerOrder.update({
    where: { id: sellerOrder.id },
    data: { hiddenBySellerAt: new Date() },
  });
  res.json({ success: true, message: "Order deleted" });
});

// Admin confirms a pending COD order. Unpaid online orders are not allowed.
const adminConfirm = asyncHandler(async (req, res) => {
  const { orderId } = req.validated.params;

  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { payments: true },
    });
    if (!order) throw ApiError.notFound("Order not found");
    if (order.status !== "PENDING_PAYMENT") {
      throw ApiError.badRequest("Only pending orders can be confirmed");
    }
    if (!order.payments.some((p) => p.method === "COD")) {
      throw ApiError.badRequest("Online payment is not completed for this order");
    }
    await confirmOrder(tx, orderId, { changedBy: req.user.id, note: "Confirmed by admin" });
  });
  pushOrderSheet();

  res.json({ success: true, message: "Order confirmed" });
});

module.exports = {
  adminConfirm, adminReject, sellerReject, adminDelete, sellerDelete, rejectOrder };
