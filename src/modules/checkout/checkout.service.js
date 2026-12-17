const { prisma } = require("../../config/db");
const ApiError = require("../../utils/ApiError");
const ordersService = require("../../services/orders.service");
const paymentsService = require("../payments/payments.service");
const razorpay = require("../payments/razorpay.service");
const { priceReselling } = require("./checkout.pricing");

/**
 * Checkout = create the order from the cart + start a payment attempt.
 * paymentMethod ONLINE (default): Razorpay payment attempt.
 * paymentMethod COD: no gateway call, one PENDING payment row with method COD.
 * Same Idempotency-Key returns the same order and reuses the open attempt.
 */
async function checkout(user, body, idempotencyKey) {
  const paymentMethod = body.paymentMethod || "ONLINE";

  // Fail before any stock is reserved if Razorpay is not configured (ONLINE only).
  if (paymentMethod === "ONLINE") {
    razorpay.assertConfigured();
  }

  const order = await ordersService.createOrder(
    user,
    {
      addressId: body.addressId,
      isReselling: body.isReselling,
      resellerMargin: body.resellerMargin,
    },
    idempotencyKey
  );

  const summary = {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    totalAmount: order.totalAmount,
    currency: order.currency,
    shippingCharge: order.shippingCharge,
    resellerMarginTotal: order.resellerMarginTotal,
  };

  // Duplicate request for an order that is already paid/cancelled: nothing to pay.
  if (order.status !== "PENDING_PAYMENT") {
    return { order: summary, payment: null };
  }

  if (paymentMethod === "COD") {
    const payment = await paymentsService.startCodPaymentForOrder(order);
    return { order: summary, payment: paymentsService.toCodDetails(payment) };
  }

  const payment = await paymentsService.startPaymentForOrder(order);
  return { order: summary, payment: paymentsService.toClientDetails(payment) };
}

// Price preview for the cart. The amounts come from the database and server config.
async function quote(user, body) {
  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: { items: { include: { variant: true } } },
  });
  if (!cart || cart.items.length === 0) {
    throw ApiError.badRequest("Cart is empty");
  }

  // priceReselling needs one entry per cart line: unit price + quantity.
  const items = cart.items.map((item) => ({
    unitPrice: item.variant.price,
    quantity: item.quantity,
  }));

  const priced = priceReselling(items, body.resellerMargin);

  return {
    currency: "INR",
    subtotal: priced.subtotal.toFixed(2),
    shippingCharge: priced.shippingCharge.toFixed(2),
    marginPerUnit: priced.margin.toFixed(2),
    maxMarginPerUnit: priced.maxMargin ? priced.maxMargin.toFixed(2) : null,
    marginTotal: priced.marginTotal.toFixed(2),
    customerTotal: priced.customerTotal.toFixed(2),
  };
}

module.exports = { checkout, quote };