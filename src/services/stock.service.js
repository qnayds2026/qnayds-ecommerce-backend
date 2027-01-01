// Stock changes that follow a seller order's status.
// Checkout reserves the units (quantityReserved). They leave that state once:
//   order cancelled -> reservation released, the units are sellable again
//   order delivered -> units removed from both available and reserved
// Call these inside the transaction that changes the order status, after the
// status-guarded update succeeded, so one order can never move stock twice.
const ApiError = require("../utils/ApiError");

// A status change runs many small queries. The default limit of 5 seconds is too
// short when the API and the database are far apart, so allow the same time as
// order creation.
const STATUS_TRANSACTION_OPTIONS = { maxWait: 10000, timeout: 20000 };

function sumQuantitiesByVariant(items) {
  const quantities = new Map();

  for (const item of items) {
    // variantId is null when the product was permanently deleted
    if (!item.variantId) continue;

    quantities.set(
      item.variantId,
      (quantities.get(item.variantId) || 0) + item.quantity
    );
  }

  // Fixed order, so two transactions never lock the same rows in opposite order
  return [...quantities].sort(([a], [b]) => (a < b ? -1 : 1));
}

async function releaseReservedStock(tx, items) {
  for (const [variantId, quantity] of sumQuantitiesByVariant(items)) {
    const released = await tx.$executeRaw`
      UPDATE "inventory"
      SET "quantityReserved" = "quantityReserved" - ${quantity},
          "updatedAt" = NOW()
      WHERE "variantId" = ${variantId}
        AND "quantityReserved" >= ${quantity}
    `;

    if (released !== 1) {
      throw ApiError.conflict(
        "Unable to release reserved stock. Please contact support."
      );
    }
  }
}

// The goods are already with the customer, so an old stock mismatch must not
// block the delivery update: quantities stop at zero instead of failing.
async function deductDeliveredStock(tx, items) {
  for (const [variantId, quantity] of sumQuantitiesByVariant(items)) {
    await tx.$executeRaw`
      UPDATE "inventory"
      SET "quantityAvailable" = GREATEST("quantityAvailable" - ${quantity}, 0),
          "quantityReserved" = GREATEST("quantityReserved" - ${quantity}, 0),
          "updatedAt" = NOW()
      WHERE "variantId" = ${variantId}
    `;
  }
}

async function applyStockForOrderStatus(tx, sellerOrderId, status) {
  if (status !== "CANCELLED" && status !== "DELIVERED") return;

  const items = await tx.orderItem.findMany({
    where: { sellerOrderId },
    select: { variantId: true, quantity: true },
  });

  if (status === "CANCELLED") await releaseReservedStock(tx, items);
  else await deductDeliveredStock(tx, items);
}

module.exports = {
  STATUS_TRANSACTION_OPTIONS,
  releaseReservedStock,
  deductDeliveredStock,
  applyStockForOrderStatus,
};
