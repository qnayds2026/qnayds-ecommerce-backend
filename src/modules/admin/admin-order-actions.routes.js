// Admin order view actions. They reuse the seller services on behalf of the order's seller,
// and record the admin as the person who made the change.
const router = require("express").Router();
const { z } = require("zod");

const authenticate = require("../../middilewares/authenticate");
const authorize = require("../../middilewares/authorize");
const validate = require("../../middilewares/validateRequest");
const asyncHandler = require("../../utils/asyncHandler");
const ApiError = require("../../utils/ApiError");
const { prisma } = require("../../config/db");
const ordersService = require("../../services/orders.service");
const shippingService = require("../../services/shipping.service");
const contactService = require("../../services/orderContact.service");
const validation = require("../orders/order-validation");
const { rejectOrder } = require("../orders/order-actions");

const verificationBody = z.object({
  status: z.enum(["PENDING", "VERIFIED", "NOT_VERIFIED"]),
  note: z.string().trim().max(500).optional(),
});

async function actingAsSeller(req) {
  const sellerOrder = await prisma.sellerOrder.findUnique({
    where: { id: req.validated.params.orderId },
    include: { seller: true },
  });
  if (!sellerOrder) throw ApiError.notFound("Order not found");
  return { sellerOrder, user: { id: sellerOrder.seller.userId, actorId: req.user.id } };
}

const guard = [authenticate, authorize("ADMIN")];

router.patch(
  "/seller-orders/:orderId/status",
  ...guard,
  validate({ params: validation.idParam, body: validation.updateOrderStatusBody }),
  asyncHandler(async (req, res) => {
    const { sellerOrder, user } = await actingAsSeller(req);
    const { status } = req.validated.body;
    // Cancelling goes through reject, so that reserved stock is released.
    if (status === "CANCELLED") {
      await rejectOrder({
        orderId: sellerOrder.orderId,
        userId: req.user.id,
        reason: req.validated.body.note || "Cancelled by admin",
      });
      return res.json({ success: true, message: "Order cancelled" });
    }
    await ordersService.updateSellerOrderStatus(user, sellerOrder.id, req.validated.body);
    res.json({ success: true, message: "Status updated" });
  })
);

router.post(
  "/seller-orders/:orderId/shipment",
  ...guard,
  validate({ params: validation.idParam, body: validation.createShipmentBody }),
  asyncHandler(async (req, res) => {
    const { sellerOrder, user } = await actingAsSeller(req);
    await shippingService.createShipment(user, {
      ...req.validated.body,
      sellerOrderId: sellerOrder.id,
    });
    res.status(201).json({ success: true, message: "Shipment created" });
  })
);

router.patch(
  "/seller-orders/:orderId/verification",
  ...guard,
  validate({ params: validation.idParam, body: verificationBody }),
  asyncHandler(async (req, res) => {
    const { sellerOrder, user } = await actingAsSeller(req);
    await contactService.setCustomerVerification(user, sellerOrder.id, req.validated.body);
    res.json({ success: true, message: "Verification saved" });
  })
);

module.exports = router;
