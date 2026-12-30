const { prisma } = require("../config/db");
const ApiError = require("../utils/ApiError");
const { getSellerByUser } = require("./ownership.service");

// Turns a phone string into digits for wa.me.
// 10 digits -> assumes India (+91). Returns null if it can't be used.
function toWhatsAppNumber(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
}

function buildWhatsAppLink(phone, text) {
  const n = toWhatsAppNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

function buildCallLink(phone) {
  const n = toWhatsAppNumber(phone);
  return n ? `tel:+${n}` : null;
}

const ORDER_ITEMS_WHATSAPP_SELECT = {
  productName: true,
  variantName: true,
  quantity: true,
  variant: {
    select: {
      product: {
        select: {
          images: {
            select: { url: true },
            orderBy: { sortOrder: "asc" },
            take: 1,
          },
        },
      },
    },
  },
};

function formatOrderItemLine(item) {
  const variant = item.variantName ? ` (${item.variantName})` : "";
  return `${item.productName}${variant} x${item.quantity}`;
}

function getOrderItemImageUrl(item) {
  return item?.variant?.product?.images?.[0]?.url || null;
}

function buildOrderWhatsAppMessage({
  greeting = "Hello,",
  orderNumber,
  customerName,
  items = [],
} = {}) {
  const lines = [greeting];
  if (orderNumber) lines.push(`Order ID: ${orderNumber}`);
  if (customerName) lines.push(`Customer: ${customerName}`);

  const list = Array.isArray(items) ? items.filter((i) => i?.productName) : [];
  if (list.length === 1) {
    lines.push(`Product: ${formatOrderItemLine(list[0])}`);
  } else if (list.length > 1) {
    const shown = list.slice(0, 3);
    lines.push("Products:");
    for (const item of shown) {
      lines.push(`- ${formatOrderItemLine(item)}`);
    }
    if (list.length > 3) {
      lines.push(`+${list.length - 3} more item(s)`);
    }
  }

  // WhatsApp wa.me links support text only, so include public product image URL(s).
  const photoUrls = [];
  for (const item of list) {
    const url = getOrderItemImageUrl(item);
    if (url && !photoUrls.includes(url)) {
      photoUrls.push(url);
      if (photoUrls.length >= 3) break;
    }
  }
  if (photoUrls.length === 1) {
    lines.push(`Photo: ${photoUrls[0]}`);
  } else if (photoUrls.length > 1) {
    lines.push("Photos:");
    for (const url of photoUrls) {
      lines.push(url);
    }
  }

  return lines.join("\n");
}

// ---------- ownership helpers ----------

// Seller: the seller order must belong to THIS seller.
async function findOwnSellerOrder(user, sellerOrderId, select) {
  const seller = await getSellerByUser(user.id);
  if (!seller) throw ApiError.forbidden("Seller profile required");

  const sellerOrder = await prisma.sellerOrder.findFirst({
    where: { id: sellerOrderId, sellerId: seller.id },
    select,
  });
  if (!sellerOrder) throw ApiError.notFound("Seller order not found");
  return sellerOrder;
}

// Reseller: the order must have been placed through THIS reseller.
async function findOwnResellerOrder(user, orderId, select) {
  const reseller = await prisma.resellerProfile.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  if (!reseller) throw ApiError.forbidden("Reseller profile required");

  const order = await prisma.order.findFirst({
    where: { id: orderId, resellerId: reseller.id },
    select,
  });
  if (!order) throw ApiError.notFound("Order not found");
  return order;
}

const verificationView = (so) => ({
  status: so.customerVerificationStatus,
  verifiedAt: so.customerVerifiedAt,
  note: so.customerVerificationNote,
});

// ---------- SELLER -> CUSTOMER ----------

// Does NOT change verification status.
async function getCustomerContact(user, sellerOrderId) {
  const so = await findOwnSellerOrder(user, sellerOrderId, {
    id: true,
    customerVerificationStatus: true,
    customerVerifiedAt: true,
    customerVerificationNote: true,
    items: { select: ORDER_ITEMS_WHATSAPP_SELECT },
    order: {
      select: { orderNumber: true, deliveryName: true, deliveryPhone: true },
    },
  });

  const text = buildOrderWhatsAppMessage({
    greeting: so.order.deliveryName ? `Hello ${so.order.deliveryName},` : "Hello,",
    orderNumber: so.order.orderNumber,
    items: so.items,
  });

  return {
    sellerOrderId: so.id,
    customerName: so.order.deliveryName,
    phone: so.order.deliveryPhone,
    callLink: buildCallLink(so.order.deliveryPhone),
    whatsappLink: buildWhatsAppLink(so.order.deliveryPhone, text),
    verification: verificationView(so),
  };
}

// Seller manually marks the customer VERIFIED / NOT_VERIFIED / PENDING.
async function setCustomerVerification(user, sellerOrderId, { status, note }) {
  const so = await findOwnSellerOrder(user, sellerOrderId, { id: true });

  const updated = await prisma.sellerOrder.update({
    where: { id: so.id },
    data: {
      customerVerificationStatus: status,
      customerVerificationNote: note ?? null,
      customerVerifiedAt: status === "PENDING" ? null : new Date(),
      customerVerifiedById: status === "PENDING" ? null : user.actorId || user.id,
    },
    select: {
      id: true,
      customerVerificationStatus: true,
      customerVerifiedAt: true,
      customerVerificationNote: true,
    },
  });

  return { sellerOrderId: updated.id, verification: verificationView(updated) };
}

// ---------- SELLER -> RESELLER (option B) ----------

async function getResellerContactForSeller(user, sellerOrderId) {
  const so = await findOwnSellerOrder(user, sellerOrderId, {
    id: true,
    items: { select: ORDER_ITEMS_WHATSAPP_SELECT },
    order: {
      select: {
        orderNumber: true,
        deliveryName: true,
        reseller: { select: { displayName: true, phone: true } },
      },
    },
  });

  const reseller = so.order.reseller;
  if (!reseller) {
    return {
      sellerOrderId: so.id,
      hasReseller: false,
      phone: null,
      callLink: null,
      whatsappLink: null,
    };
  }

  const text = buildOrderWhatsAppMessage({
    greeting: reseller.displayName ? `Hello ${reseller.displayName},` : "Hello,",
    orderNumber: so.order.orderNumber,
    customerName: so.order.deliveryName,
    items: so.items,
  });
  return {
    sellerOrderId: so.id,
    hasReseller: true,
    phone: reseller.phone,
    callLink: buildCallLink(reseller.phone),
    whatsappLink: buildWhatsAppLink(reseller.phone, text),
  };
}

// ---------- RESELLER -> CUSTOMER (option A, contact only) ----------

async function getCustomerContactForReseller(user, orderId) {
  const order = await findOwnResellerOrder(user, orderId, {
    id: true,
    orderNumber: true,
    deliveryName: true,
    deliveryPhone: true,
    orderItems: { select: ORDER_ITEMS_WHATSAPP_SELECT },
  });

  const text = buildOrderWhatsAppMessage({
    greeting: order.deliveryName ? `Hello ${order.deliveryName},` : "Hello,",
    orderNumber: order.orderNumber,
    items: order.orderItems,
  });
  return {
    orderId: order.id,
    customerName: order.deliveryName,
    phone: order.deliveryPhone,
    callLink: buildCallLink(order.deliveryPhone),
    whatsappLink: buildWhatsAppLink(order.deliveryPhone, text),
  };
}

// ---------- RESELLER -> SELLER (option C) ----------

async function getSellerContactsForReseller(user, orderId) {
  const order = await findOwnResellerOrder(user, orderId, {
    id: true,
    orderNumber: true,
    deliveryName: true,
  });

  const sellerOrders = await prisma.sellerOrder.findMany({
    where: { orderId: order.id },
    select: {
      id: true,
      items: { select: ORDER_ITEMS_WHATSAPP_SELECT },
      seller: { select: { shopName: true, contactPhone: true } },
    },
  });

  return {
    orderId: order.id,
    sellers: sellerOrders.map((so) => {
      const text = buildOrderWhatsAppMessage({
        greeting: so.seller.shopName ? `Hello ${so.seller.shopName},` : "Hello,",
        orderNumber: order.orderNumber,
        customerName: order.deliveryName,
        items: so.items,
      });
      return {
        sellerOrderId: so.id,
        shopName: so.seller.shopName,
        phone: so.seller.contactPhone,
        callLink: buildCallLink(so.seller.contactPhone),
        whatsappLink: buildWhatsAppLink(so.seller.contactPhone, text),
      };
    }),
  };
}

// ---------- Seller saves own contact phone ----------

async function setSellerContactPhone(user, contactPhone) {
  const seller = await getSellerByUser(user.id);
  if (!seller) throw ApiError.forbidden("Seller profile required");

  const updated = await prisma.sellerProfile.update({
    where: { id: seller.id },
    data: { contactPhone },
    select: { contactPhone: true },
  });
  return updated;
}

module.exports = {
  getCustomerContact,
  setCustomerVerification,
  getResellerContactForSeller,
  getCustomerContactForReseller,
  getSellerContactsForReseller,
  setSellerContactPhone,
};