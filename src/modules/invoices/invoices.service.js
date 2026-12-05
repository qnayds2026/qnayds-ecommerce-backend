const { Prisma } = require("@prisma/client");
const { prisma } = require("../../config/db");
const ApiError = require("../../utils/ApiError");

const D = (v) => new Prisma.Decimal(v ?? 0);
const money = (d) => D(d).toFixed(2);

function formatInvoiceNumber(invoice, suffix = "") {
  const year = invoice.issuedAt.getFullYear();
  return `INV-${year}-${String(invoice.seq).padStart(6, "0")}${suffix}`;
}

// ഒരു order-ന് ഒരു invoice മാത്രം. രണ്ട് request ഒരുമിച്ച് വന്നാലും safe.
async function getOrCreateInvoice(orderId) {
  try {
    return await prisma.invoice.upsert({
      where: { orderId },
      update: {},
      create: { orderId },
    });
  } catch (error) {
    if (error.code === "P2002") {
      return prisma.invoice.findUniqueOrThrow({ where: { orderId } });
    }
    throw error;
  }
}

// ഒരേയൊരു place-ൽ total കണക്ക്. Cancelled seller order-ന്റെ items ഒഴിവാക്കും.
function calcTotals(order) {
  const items = order.orderItems.filter(
    (item) => item.sellerOrder.status !== "CANCELLED"
  );

  let base = D(0);
  let margin = D(0);

  for (const item of items) {
    base = base.plus(D(item.unitPrice).mul(item.quantity));
    margin = margin.plus(D(item.resellerMargin).mul(item.quantity)); // per unit
  }

  const shipping = D(order.shippingCharge);
  const grand = base.plus(margin).plus(shipping);

  const hasCancelled = items.length !== order.orderItems.length;
  if (!hasCancelled && !grand.equals(D(order.totalAmount))) {
    console.error(
      "[invoice] total mismatch",
      order.id,
      "calculated:", grand.toString(),
      "stored:", D(order.totalAmount).toString()
    );
  }

  return { items, base, margin, shipping, grand };
}

async function loadDeliveredOrderForCustomer(user, orderId) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId: user.id }, // owner മാത്രം
    include: {
      orderItems: { include: { sellerOrder: { select: { status: true } } } },
      payments: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { method: true, status: true },
      },
    },
  });

  if (!order) throw ApiError.notFound("Order not found"); // 403 അല്ല, 404

  if (order.status !== "DELIVERED") {
    throw ApiError.badRequest("Invoice is available after delivery");
  }

  return order;
}

async function getCustomerInvoice(user, orderId) {
  const order = await loadDeliveredOrderForCustomer(user, orderId);
  const invoice = await getOrCreateInvoice(order.id);
  const totals = calcTotals(order);
  const payment = order.payments[0];

  // Whitelist: ഓരോ field-ഉം കൈകൊണ്ട് എടുക്കുന്നു. ...order spread ഇല്ല.
  // Margin unit price-ൽ ലയിച്ച് മാത്രം; വേറെ field ആയി വരില്ല.
  return {
    invoiceNumber: formatInvoiceNumber(invoice),
    invoiceDate: invoice.issuedAt,
    orderNumber: order.orderNumber,
    currency: order.currency,
    shippingAddress: {
      name: order.deliveryName,
      phone: order.deliveryPhone,
      line1: order.deliveryAddressLine1,
      line2: order.deliveryAddressLine2,
      city: order.deliveryCity,
      state: order.deliveryState,
      postalCode: order.deliveryPostalCode,
      country: order.deliveryCountry,
    },
    items: totals.items.map((item) => {
      const unit = D(item.unitPrice).plus(D(item.resellerMargin));
      return {
        name: item.productName,
        variant: item.variantName,
        sku: item.sku,
        quantity: item.quantity,
        unitPrice: money(unit),
        lineTotal: money(unit.mul(item.quantity)),
      };
    }),
    shipping: money(totals.shipping),
    total: money(totals.grand),
    payment: {
      method: payment?.method ?? null,
      status: payment?.status ?? null,
    },
  };
}

async function getResellerInvoice(user, orderId) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      resellerId: { not: null },
      reseller: { userId: user.id },
    },
    include: {
      orderItems: { include: { sellerOrder: { select: { status: true } } } },
      resellerEarnings: { select: { orderItemId: true, amount: true, status: true } },
    },
  });

  if (!order) throw ApiError.notFound("Order not found");

  if (order.status !== "DELIVERED") {
    throw ApiError.badRequest("Invoice is available after delivery");
  }

  const invoice = await getOrCreateInvoice(order.id);
  const totals = calcTotals(order);

  const earningByItem = new Map(
    order.resellerEarnings.map((e) => [e.orderItemId, e])
  );

  const profit = order.resellerEarnings
    .filter((e) => e.status !== "CANCELLED")
    .reduce((sum, e) => sum.plus(D(e.amount)), D(0));

  return {
    invoiceNumber: formatInvoiceNumber(invoice, "-R"),
    invoiceDate: invoice.issuedAt,
    orderNumber: order.orderNumber,
    currency: order.currency,
    customer: { city: order.deliveryCity, state: order.deliveryState },
    items: totals.items.map((item) => ({
      name: item.productName,
      variant: item.variantName,
      sku: item.sku,
      quantity: item.quantity,
      basePrice: money(item.unitPrice),
      marginPerUnit: money(item.resellerMargin),
      earningStatus: earningByItem.get(item.id)?.status ?? null,
    })),
    baseTotal: money(totals.base),
    totalMargin: money(totals.margin),
    shipping: money(totals.shipping),
    customerPaid: money(totals.grand),
    resellerProfit: money(profit),
  };
}

module.exports = {
  getCustomerInvoice,
  getResellerInvoice,
  getOrCreateInvoice,
  calcTotals,
  formatInvoiceNumber,
};