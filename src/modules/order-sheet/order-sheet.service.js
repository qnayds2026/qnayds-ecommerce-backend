const { COLUMNS, findHeader, isBlank } = require("./order-sheet.columns");

// Orders that have been confirmed, including those that have since moved on.
const CONFIRMED_STATUSES = ["CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "REFUNDED"];

const ORDER_SELECT = {
  orderNumber: true,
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
  payments: {
    select: { method: true },
    orderBy: { createdAt: "desc" },
    take: 1,
  },
  sellerOrders: {
    select: {
      id: true,
      status: true,
      shipment: { select: { trackingNumber: true, status: true, shippedAt: true } },
    },
  },
};

// since: only orders changed after this time. Leave out for every order.
function findOrders(db, since) {
  const changed = { updatedAt: { gte: since } };

  return db.order.findMany({
    where: {
      // Cancelled orders are never added. They are read to mark rows already in the sheet.
      status: { in: [...CONFIRMED_STATUSES, "CANCELLED"] },
      ...(since && {
        OR: [
          changed,
          { sellerOrders: { some: { OR: [changed, { shipment: { is: changed } }] } } },
        ],
      }),
    },
    select: ORDER_SELECT,
    orderBy: { createdAt: "asc" },
  });
}

function toLines(order) {
  const sellerOrders = new Map(order.sellerOrders.map((so) => [so.id, so]));
  return order.orderItems.map((item, index) => ({
    order,
    item,
    sellerOrder: sellerOrders.get(item.sellerOrderId),
    isFirst: index === 0,
  }));
}

const phoneKey = (phone) => String(phone ?? "").replace(/\D/g, "").slice(-10);

// Works out which cells to write. Rows are matched by order number, so running it again adds nothing.
// Rows the team typed in have no order number, and are never changed.
function planChanges(rows, orders) {
  const { row: headerRow, position } = findHeader(rows);
  const rowsOf = new Map();
  let lastRow = headerRow;
  let lastSerial = 0;

  rows.forEach((row, index) => {
    if (index <= headerRow) return;
    // Only the order columns count: the expense list beside them has its own length.
    if (COLUMNS.some((c) => !isBlank(row[position[c.key]]))) lastRow = index;

    const serial = Number(row[position.serial]);
    if (Number.isInteger(serial)) lastSerial = Math.max(lastSerial, serial);

    const number = String(row[position.orderNumber] ?? "").trim();
    if (number) rowsOf.set(number, [...(rowsOf.get(number) || []), index]);
  });

  const cells = [];
  const put = (row, column, value) =>
    cells.push({
      row,
      column: position[column.key],
      value,
      ...(column.format && { format: column.format }),
    });
  let added = 0;
  let updated = 0;

  for (const order of orders) {
    const lines = toLines(order);
    const existing = rowsOf.get(order.orderNumber);

    if (!existing) {
      if (!CONFIRMED_STATUSES.includes(order.status) || order.hiddenByAdminAt) continue;
      for (const line of lines) {
        lastRow += 1;
        lastSerial += 1;
        line.serial = lastSerial;
        for (const column of COLUMNS) {
          const value = column.value(line);
          if (value !== "") put(lastRow, column, value);
        }
      }
      added += 1;
      continue;
    }

    const before = cells.length;
    existing.forEach((rowIndex, index) => {
      const row = rows[rowIndex];
      // If part of the sheet was sorted on its own, the order number may sit beside another customer.
      if (phoneKey(row[position.phone]) !== phoneKey(order.deliveryPhone)) {
        console.warn(`Order sheet: row ${rowIndex + 1} does not match ${order.orderNumber}, skipped.`);
        return;
      }

      const product = COLUMNS.find((c) => c.key === "product");
      const line =
        lines.find((l) => product.value(l) === row[position.product]) || lines[index] || lines[0];
      for (const column of COLUMNS) {
        const value = column.update && column.value(line);
        if (column.update?.(row[position[column.key]], value)) put(rowIndex, column, value);
      }
    });
    if (cells.length > before) updated += 1;
  }

  return { cells, added, updated };
}

async function syncOrderSheet({ db, client, since }) {
  const orders = await findOrders(db, since);
  if (orders.length === 0) return { added: 0, updated: 0 };

  const { tab, rows } = await client.read();
  const { cells, added, updated } = planChanges(rows, orders);
  await client.write(tab, cells);
  return { added, updated };
}

module.exports = { syncOrderSheet, planChanges };
