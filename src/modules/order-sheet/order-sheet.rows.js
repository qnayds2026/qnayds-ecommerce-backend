// Turns QCart orders into rows of the team's ORDER tab: one row per product.
const upper = (text) => String(text || "").trim().toUpperCase();

// The names in the team's PRODUCT NAME dropdown. Their dashboard groups sales by these,
// so "Portable Mesh Nebulizer" in QCart has to be "MESH NEBULIZER" in the sheet.
const TEAM_PRODUCT_NAMES = ["MESH NEBULIZER", "SOLAR WALL LAMP", "ELECTRIC TOOTH BRUSH", "HOOK"];

function productName({ productName: name, variantName }) {
  const variant = upper(variantName);
  const product =
    TEAM_PRODUCT_NAMES.find((n) => new RegExp(`\\b${n}\\b`).test(upper(name))) || upper(name);
  return !variant || variant === product || /^(DEFAULT|STANDARD)\b/.test(variant)
    ? product
    : `${product} - ${variant}`;
}

const SHEET_STATUS_OF_SHIPMENT = {
  SHIPPED: "ON THE WAY",
  IN_TRANSIT: "ON THE WAY",
  OUT_FOR_DELIVERY: "OUT FOR DELIVERY",
  DELIVERED: "DELIVERED",
  RETURN_TO_ORIGIN: "RETURNED",
};
const SHEET_STATUS_OF_ORDER = {
  SHIPPED: "ON THE WAY",
  DELIVERED: "DELIVERED",
  REFUNDED: "RETURNED",
  CANCELLED: "CANCELLED",
};
const RANK = { "": 0, "ON THE WAY": 1, "OUT FOR DELIVERY": 2, DELIVERED: 3, RETURNED: 4, CANCELLED: 4 };

// The order and its shipment can disagree, so the one that is further along is used.
function deliveryStatus({ status, shipment }) {
  const fromOrder = SHEET_STATUS_OF_ORDER[status] || "";
  const fromShipment = SHEET_STATUS_OF_SHIPMENT[shipment?.status] || "";
  return RANK[fromShipment] > RANK[fromOrder] ? fromShipment : fromOrder;
}

function toRows(order) {
  const sellerOrders = new Map(order.sellerOrders.map((so) => [so.id, so]));
  const address = [
    order.deliveryAddressLine1,
    order.deliveryAddressLine2,
    order.deliveryCity,
    order.deliveryState,
    order.deliveryPostalCode,
  ]
    .map((part) => String(part || "").trim().replace(/,+$/, ""))
    .filter(Boolean)
    .join(", ");

  return order.orderItems.map((item, index) => {
    const sellerOrder = sellerOrders.get(item.sellerOrderId);
    const price = Number(item.subtotal);
    const margin = Number(item.resellerMargin || 0) * item.quantity;

    return {
      id: item.id,
      // Cancelled and hidden orders only update a row that is already in the sheet.
      canAdd: !order.hiddenByAdminAt && order.status !== "CANCELLED" && sellerOrder.status !== "CANCELLED",
      product: productName(item),
      quantity: item.quantity,
      price,
      margin,
      // Shipping is on the order's first row, so the rows add up to what the customer pays.
      cod: price + margin + (index === 0 ? Number(order.shippingCharge) : 0),
      customer: order.deliveryName,
      address,
      phone: order.deliveryPhone,
      reseller: upper(order.reseller?.displayName),
      prepaid: order.payments[0]?.method === "ONLINE" ? "PREPAID" : "",
      tracking: sellerOrder.shipment?.trackingNumber || "",
      shippedAt: sellerOrder.shipment?.shippedAt || null,
      status: deliveryStatus(sellerOrder),
    };
  });
}

module.exports = { toRows };
