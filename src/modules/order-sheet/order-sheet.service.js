const { prisma } = require("../../config/db");
const shippingService = require("../../services/shipping.service");
const { SHIPPING_STATUS_TRANSITIONS } = require("../shipping/shipping-status");
const { toRows } = require("./order-sheet.rows");

const DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const CARRIER = "India Post"; // the sheet has no courier column, and the team ships by post

const LISTED_STATUSES = ["CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "REFUNDED", "CANCELLED"];

// What each DELIVERY STATUS in the sheet means in QCart. KEPT ON HOLD has no QCart equivalent.
const SHIPMENT_STATUS_OF_SHEET = {
  "ON THE WAY": "SHIPPED",
  "READY TO DELIVER": "IN_TRANSIT",
  "OUT FOR DELIVERY": "OUT_FOR_DELIVERY",
  DELIVERED: "DELIVERED",
  RETURNED: "RETURN_TO_ORIGIN",
};

// How far along a shipment is. The sheet can only move it forward.
const PROGRESS = {
  READY_TO_SHIP: 0,
  PACKED: 1,
  SHIPPED: 2,
  IN_TRANSIT: 3,
  DELIVERY_FAILED: 3,
  OUT_FOR_DELIVERY: 4,
  DELIVERED: 5,
  RETURN_TO_ORIGIN: 5,
};

async function listRows() {
  const orders = await prisma.order.findMany({
    where: {
      status: { in: LISTED_STATUSES },
      createdAt: { gte: new Date(Date.now() - DAYS * DAY_MS) },
    },
    select: {
      status: true,
      hiddenByAdminAt: true,
      shippingCharge: true,
      deliveryName: true,
      deliveryPhone: true,
      deliveryAddressLine1: true,
      deliveryAddressLine2: true,
      deliveryCity: true,
      deliveryState: true,
      deliveryPostalCode: true,
      reseller: { select: { displayName: true } },
      orderItems: {
        select: {
          id: true,
          sellerOrderId: true,
          productName: true,
          variantName: true,
          quantity: true,
          subtotal: true,
          resellerMargin: true,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      // The newest attempt: an online payment can be retried.
      payments: { select: { method: true }, orderBy: { createdAt: "desc" }, take: 1 },
      sellerOrders: {
        select: {
          id: true,
          status: true,
          shipment: { select: { trackingNumber: true, status: true, shippedAt: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return orders.flatMap(toRows);
}

// The steps QCart requires between two shipment statuses, for example
// PACKED -> SHIPPED -> IN_TRANSIT -> OUT_FOR_DELIVERY. A failed delivery is never invented on the way.
function stepsTo(from, to) {
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length > 0) {
    const path = queue.shift();
    const last = path[path.length - 1];
    if (last === to) return path.slice(1);
    for (const next of SHIPPING_STATUS_TRANSITIONS[last] || []) {
      if (seen.has(next) || next === "DELIVERY_FAILED") continue;
      seen.add(next);
      queue.push([...path, next]);
    }
  }
  return null;
}

const phoneKey = (phone) => String(phone ?? "").replace(/\D/g, "").slice(-10);

// Returns what happened: "updated", "unchanged", or the reason it was refused.
async function applyUpdate({ id, phone, status, tracking }) {
  const target = SHIPMENT_STATUS_OF_SHEET[status];
  if (!target) return "unchanged";

  const item = await prisma.orderItem.findUnique({
    where: { id },
    select: {
      order: { select: { deliveryPhone: true } },
      sellerOrder: {
        select: {
          id: true,
          status: true,
          seller: { select: { userId: true } },
          shipment: { select: { id: true, status: true } },
        },
      },
    },
  });
  if (!item) return "order not found";
  // Guards against a row that was sorted or pasted over another customer's.
  if (phoneKey(item.order.deliveryPhone) !== phoneKey(phone)) return "phone number does not match the order";

  const { sellerOrder } = item;
  if (["DELIVERED", "REFUNDED"].includes(sellerOrder.status)) return "unchanged";
  if (!["CONFIRMED", "PROCESSING", "SHIPPED"].includes(sellerOrder.status)) {
    return `order is ${sellerOrder.status}`;
  }

  // The same services the seller and admin pages use, so stock, order status, history and
  // notifications all follow their normal rules.
  const user = { id: sellerOrder.seller.userId };
  let { shipment } = sellerOrder;

  if (!shipment) {
    if (!tracking) return "tracking ID is missing";
    shipment = await shippingService.createShipment(user, {
      sellerOrderId: sellerOrder.id,
      carrierName: CARRIER,
      trackingNumber: tracking,
    });
  }

  if (PROGRESS[target] <= PROGRESS[shipment.status]) return "unchanged";
  const steps = stepsTo(shipment.status, target);
  if (!steps) return `cannot change from ${shipment.status} to ${target}`;

  for (const step of steps) {
    await shippingService.updateShipmentStatus(user, shipment.id, {
      status: step,
      description: "Updated from the order sheet",
    });
  }
  return "updated";
}

async function applyUpdates(updates) {
  const results = [];
  for (const update of updates) {
    try {
      results.push({ id: update.id, result: await applyUpdate(update) });
    } catch (error) {
      // One bad row must not stop the others. It is sent again on the next run.
      console.error(`Order sheet update failed for item ${update.id}:`, error.message);
      results.push({ id: update.id, result: error.statusCode ? error.message : "failed, will retry" });
    }
  }
  return results;
}

module.exports = { listRows, applyUpdates, stepsTo };
