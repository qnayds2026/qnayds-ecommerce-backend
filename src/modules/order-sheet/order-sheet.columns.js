// How a QCart order fills the columns of the team's ORDER tab: one row per product.
//
// WHOLE SALE PRICE, DELIVERY+COD, PACKING CHARGE, QNAYDS PROFIT and PAYMENT SETTELED are not
// known to QCart, so they stay empty for the team to fill in.
//
// Columns with `update` are also kept up to date in rows that are already there.

const DATE_FORMAT = { type: "DATE", pattern: "d/m/yyyy" };
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const upper = (text) => String(text || "").trim().toUpperCase();
const isBlank = (cell) => String(cell ?? "").trim() === "";
const isCod = (order) => order.payments[0]?.method !== "ONLINE";

// Google Sheets stores a date as the number of days since 30 December 1899.
function toSheetDate(date) {
  const day = Math.floor((date.getTime() + IST_OFFSET_MS) / DAY_MS);
  return day + 25569;
}

// The names in the team's PRODUCT NAME dropdown. Their dashboard groups sales by these,
// so "Portable Mesh Nebulizer" in QCart has to be "MESH NEBULIZER" here.
const TEAM_PRODUCT_NAMES = ["MESH NEBULIZER", "SOLAR WALL LAMP", "ELECTRIC TOOTH BRUSH", "HOOK"];

function productName({ productName: name, variantName }) {
  const variant = upper(variantName);
  const product =
    TEAM_PRODUCT_NAMES.find((n) => new RegExp(`\\b${n}\\b`).test(upper(name))) || upper(name);
  return !variant || variant === product || /^(DEFAULT|STANDARD)\b/.test(variant)
    ? product
    : `${product} - ${variant}`;
}

const SHIPMENT_STATUS = {
  SHIPPED: "ON THE WAY",
  IN_TRANSIT: "ON THE WAY",
  OUT_FOR_DELIVERY: "OUT FOR DELIVERY",
  DELIVERY_FAILED: "KEPT ON HOLD",
  DELIVERED: "DELIVERED",
  RETURN_TO_ORIGIN: "RETURNED",
};
const ORDER_STATUS = {
  SHIPPED: "ON THE WAY",
  DELIVERED: "DELIVERED",
  REFUNDED: "RETURNED",
  CANCELLED: "CANCELLED",
};
const STATUS_RANK = {
  "": 0,
  "ON THE WAY": 1,
  "OUT FOR DELIVERY": 2,
  "KEPT ON HOLD": 2,
  DELIVERED: 3,
  RETURNED: 4,
  CANCELLED: 4,
};

// The order and its shipment can disagree, so the one that is further along is used.
function deliveryStatus({ sellerOrder }) {
  const fromOrder = ORDER_STATUS[sellerOrder.status] || "";
  const fromShipment = SHIPMENT_STATUS[sellerOrder.shipment?.status] || "";
  return STATUS_RANK[fromShipment] > STATUS_RANK[fromOrder] ? fromShipment : fromOrder;
}

// The team also edits these cells by hand, so QCart only fills gaps and never moves a status back.
const fillBlank = (cell, value) => isBlank(cell) && value !== "";
const moveForward = (cell, value) =>
  STATUS_RANK[value] > (STATUS_RANK[upper(cell)] ?? Infinity);

// `line` is { order, item, sellerOrder, isFirst }
const COLUMNS = [
  { key: "orderNumber", header: "QCART ORDER NO", value: (l) => l.order.orderNumber },
  { key: "serial", header: "SL.NO", value: (l) => l.serial },
  { key: "product", header: "PRODUCT NAME", value: (l) => productName(l.item) },
  { key: "quantity", header: "QTY", value: (l) => l.item.quantity },
  { key: "price", header: "RESELLER PRICE", value: (l) => Number(l.item.subtotal) },
  { key: "margin", header: "RESELLERS PROFIT", value: (l) => margin(l.item) },
  {
    // What the customer pays. Shipping is on the order's first row, so the rows add up to the total.
    key: "cod",
    header: "COD AMOUNT",
    value: (l) =>
      Number(l.item.subtotal) + margin(l.item) + (l.isFirst ? Number(l.order.shippingCharge) : 0),
  },
  { key: "customer", header: "CUSTOMER NAME", value: (l) => l.order.deliveryName },
  {
    key: "address",
    header: "ADDRESS FORM",
    value: ({ order: o }) =>
      [o.deliveryAddressLine1, o.deliveryAddressLine2, o.deliveryCity, o.deliveryState, o.deliveryPostalCode]
        .filter(Boolean)
        .join(", "),
  },
  { key: "phone", header: "PHONE NUMBER", value: (l) => l.order.deliveryPhone },
  {
    key: "tracking",
    header: "TRACKING ID",
    value: (l) => l.sellerOrder.shipment?.trackingNumber || "",
    update: fillBlank,
  },
  {
    key: "dispatched",
    header: "DISPATCHED DATE",
    value: (l) =>
      l.sellerOrder.shipment?.shippedAt ? toSheetDate(l.sellerOrder.shipment.shippedAt) : "",
    format: DATE_FORMAT,
    update: fillBlank,
  },
  { key: "status", header: "DELIVERY STATUS", value: deliveryStatus, update: moveForward },
  { key: "reseller", header: "RESELLER NAME", value: (l) => upper(l.order.reseller?.displayName) },
  {
    // The team marks orders paid online this way.
    key: "prepaid",
    header: "COD CREDITTED FROM POST OFFICE",
    value: (l) => (isCod(l.order) ? "" : "PREPAID"),
  },
];

function margin(item) {
  return Number(item.resellerMargin || 0) * item.quantity;
}

const heading = (cell) => upper(cell).replace(/\s+/g, " ");

// Finds the heading row and the position of each column in it, wherever they have been moved to.
function findHeader(rows) {
  const row = rows
    .slice(0, 10)
    .findIndex((cells) => cells.some((c) => heading(c) === COLUMNS[0].header));
  if (row < 0) {
    throw new Error(`The order sheet has no "${COLUMNS[0].header}" heading`);
  }

  const headings = rows[row].map(heading);
  const position = {};
  for (const { key, header } of COLUMNS) {
    const index = headings.indexOf(header);
    if (index >= 0) position[key] = index;
  }

  // The COD amount column has no heading in the team's sheet. It follows RESELLERS PROFIT.
  if (position.cod === undefined && headings[position.margin + 1] === "") {
    position.cod = position.margin + 1;
  }

  const missing = COLUMNS.filter((c) => position[c.key] === undefined);
  if (missing.length > 0) {
    throw new Error(`The order sheet is missing: ${missing.map((c) => c.header).join(", ")}`);
  }
  return { row, position };
}

module.exports = { COLUMNS, findHeader, isBlank, toSheetDate };
