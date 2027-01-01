// Permanently deletes orders chosen by an admin, with everything linked to them.
// This is different from adminDelete in order-actions.js, which only hides an order.
// Each order has its own transaction, so one order that cannot be deleted never blocks the others.
const { prisma } = require("../../config/db");
const ApiError = require("../../utils/ApiError");
const asyncHandler = require("../../utils/asyncHandler");

const TRANSACTION_OPTIONS = { maxWait: 10000, timeout: 20000 };
const ONLINE_MONEY_MOVED = ["AUTHORIZED", "CAPTURED", "REFUND_PENDING", "REFUNDED"];
const ONLINE_WAITING = ["CREATED", "PENDING"];
const ONLINE_WAIT_MS = 24 * 60 * 60 * 1000;

// Returns why an order must be kept, or null when it can be deleted.
function getKeepReason({ payments, settledEarnings }, now = Date.now()) {
  const online = payments.filter((p) => p.method === "ONLINE");

  if (
    online.some(
      (p) =>
        ONLINE_MONEY_MOVED.includes(p.status) ||
        p.capturedAt ||
        p.requiresReview ||
        p.refunds.length > 0
    )
  ) {
    return "Paid online, so its payment record must be kept";
  }
  // The customer may still be paying. Deleting now would lose track of that money.
  if (
    online.some(
      (p) => ONLINE_WAITING.includes(p.status) && now - new Date(p.createdAt).getTime() < ONLINE_WAIT_MS
    )
  ) {
    return "Online payment started less than 24 hours ago and may still complete";
  }
  if (settledEarnings > 0) return "Part of a reseller payout";
  return null;
}

// Gives back the units this order still holds. Only units that no remaining open order
// needs are released, so orders whose stock was already released (or deducted on
// delivery) change nothing. Call after the order's items are deleted.
async function releaseHeldStock(tx, items) {
  const quantities = new Map();
  for (const { variantId, quantity } of items) {
    if (variantId) quantities.set(variantId, (quantities.get(variantId) || 0) + quantity);
  }

  // Fixed order, so two transactions never lock the same rows in opposite order
  for (const variantId of [...quantities.keys()].sort()) {
    const [stock] = await tx.$queryRaw`
      SELECT "quantityReserved" AS reserved FROM "inventory"
      WHERE "variantId" = ${variantId} FOR UPDATE
    `;
    if (!stock) continue;

    const [open] = await tx.$queryRaw`
      SELECT COALESCE(SUM(oi.quantity), 0)::int AS units
      FROM "order_items" oi
      JOIN "seller_orders" so ON so.id = oi."sellerOrderId"
      WHERE oi."variantId" = ${variantId}
        AND so.status IN ('PENDING_PAYMENT', 'CONFIRMED', 'PROCESSING', 'SHIPPED')
    `;
    const release = Math.min(quantities.get(variantId), Math.max(stock.reserved - open.units, 0));
    if (release === 0) continue;

    await tx.$executeRaw`
      UPDATE "inventory"
      SET "quantityReserved" = "quantityReserved" - ${release}, "updatedAt" = NOW()
      WHERE "variantId" = ${variantId}
    `;
  }
}

async function deleteOrderPermanently(orderId) {
  return prisma.$transaction(async (tx) => {
    // Payments first, the same order the payment webhook uses. This stops a payment
    // from completing while its order is being deleted.
    await tx.$queryRaw`SELECT id FROM "payments" WHERE "orderId" = ${orderId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "orders" WHERE id = ${orderId} FOR UPDATE`;

    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        payments: { include: { refunds: { select: { id: true } } } },
        orderItems: { select: { variantId: true, quantity: true } },
        sellerOrders: { select: { id: true } },
        returnRequests: { select: { id: true } },
        resellerEarnings: { select: { id: true, settlementId: true } },
      },
    });
    if (!order) throw ApiError.notFound("Order not found");

    const reason = getKeepReason({
      payments: order.payments,
      settledEarnings: order.resellerEarnings.filter((e) => e.settlementId).length,
    });
    if (reason) throw ApiError.badRequest(reason);

    const ids = (rows) => rows.map((row) => row.id);
    const sellerOrderIds = ids(order.sellerOrders);
    const where = { orderId };

    // Notifications have no foreign key. They mention the order in their link or dedupeKey.
    const linkedIds = [orderId, ...sellerOrderIds, ...ids(order.payments), ...ids(order.returnRequests)];
    await tx.$executeRaw`
      DELETE FROM "notifications" n
      WHERE EXISTS (
        SELECT 1 FROM unnest(${linkedIds}::text[]) AS linked(id)
        WHERE strpos(COALESCE(n.link, ''), linked.id) > 0 OR strpos(n."dedupeKey", linked.id) > 0
      )
    `;

    await tx.resellerEarningEvent.deleteMany({ where: { earningId: { in: ids(order.resellerEarnings) } } });
    await tx.resellerEarning.deleteMany({ where });
    await tx.returnRequest.deleteMany({ where }); // its items and history cascade
    await tx.payment.deleteMany({ where });
    await tx.review.deleteMany({ where });
    await tx.invoice.deleteMany({ where });
    await tx.orderStatusHistory.deleteMany({ where });
    await tx.shipment.deleteMany({ where: { sellerOrderId: { in: sellerOrderIds } } }); // events cascade
    await tx.orderItem.deleteMany({ where });
    await tx.sellerOrder.deleteMany({ where });
    await tx.order.delete({ where: { id: orderId } });

    await releaseHeldStock(tx, order.orderItems);
    return order.orderNumber;
  }, TRANSACTION_OPTIONS);
}

const adminBulkDelete = asyncHandler(async (req, res) => {
  const deleted = [];
  const skipped = [];

  for (const id of new Set(req.validated.body.orderIds)) {
    try {
      const orderNumber = await deleteOrderPermanently(id);
      deleted.push({ id, orderNumber });
      console.log(`[orders] ${orderNumber} (${id}) permanently deleted by admin ${req.user.id}`);
    } catch (error) {
      if (!error.isOperational) console.error(`[orders] Permanent delete of ${id} failed:`, error);
      skipped.push({
        id,
        reason: error.isOperational ? error.message : "Could not be deleted. Please try again.",
      });
    }
  }

  res.json({
    success: true,
    message: `${deleted.length} deleted, ${skipped.length} kept`,
    data: { deleted, skipped },
  });
});

module.exports = { adminBulkDelete, deleteOrderPermanently, getKeepReason };
