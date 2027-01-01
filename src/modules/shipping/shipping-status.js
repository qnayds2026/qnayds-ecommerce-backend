
const { canTransitionOrderStatus } = require("../orders/order-status");

const SHIPPING_STATUS = {
  READY_TO_SHIP: "READY_TO_SHIP",
  PACKED: "PACKED",
  SHIPPED: "SHIPPED",
  IN_TRANSIT: "IN_TRANSIT",
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
  DELIVERED: "DELIVERED",
  DELIVERY_FAILED: "DELIVERY_FAILED",
  RETURN_TO_ORIGIN: "RETURN_TO_ORIGIN",
};

const SHIPPING_STATUS_VALUES = Object.values(
  SHIPPING_STATUS
);

const SHIPPING_STATUS_TRANSITIONS = {
  READY_TO_SHIP: ["PACKED"],
  PACKED: ["SHIPPED"],
  SHIPPED: [
    "IN_TRANSIT",
    "DELIVERY_FAILED",
  ],
  IN_TRANSIT: [
    "OUT_FOR_DELIVERY",
    "DELIVERY_FAILED",
    "RETURN_TO_ORIGIN",
  ],
  OUT_FOR_DELIVERY: [
    "DELIVERED",
    "DELIVERY_FAILED",
    "RETURN_TO_ORIGIN",
  ],
  DELIVERY_FAILED: [
    "IN_TRANSIT",
    "RETURN_TO_ORIGIN",
  ],
  DELIVERED: [],
  RETURN_TO_ORIGIN: [],
};

function canTransitionShippingStatus(
  currentStatus,
  nextStatus
) {
  const allowed =
    SHIPPING_STATUS_TRANSITIONS[currentStatus];

  return allowed
    ? allowed.includes(nextStatus)
    : false;
}

// Order status that a shipment status brings with it. Returns null when the
// order does not have to move: either the shipment status has no order step, or
// the order is already there (the seller marked it from the order page).
function getOrderStatusForShipment(orderStatus, shipmentStatus) {
  if (shipmentStatus === SHIPPING_STATUS.SHIPPED) {
    return ["SHIPPED", "DELIVERED", "REFUNDED"].includes(orderStatus)
      ? null
      : "SHIPPED";
  }

  if (shipmentStatus === SHIPPING_STATUS.DELIVERED) {
    return ["DELIVERED", "REFUNDED"].includes(orderStatus)
      ? null
      : "DELIVERED";
  }

  return null;
}

// A shipment can be created and packed while the order is still CONFIRMED, so
// shipping it moves the order straight to SHIPPED. Everything else follows the
// normal order transitions.
function canShipmentMoveOrder(orderStatus, nextOrderStatus) {
  return (
    (orderStatus === "CONFIRMED" && nextOrderStatus === "SHIPPED") ||
    canTransitionOrderStatus(orderStatus, nextOrderStatus)
  );
}

module.exports = {
  SHIPPING_STATUS,
  SHIPPING_STATUS_VALUES,
  SHIPPING_STATUS_TRANSITIONS,
  canTransitionShippingStatus,
  getOrderStatusForShipment,
  canShipmentMoveOrder,
};
