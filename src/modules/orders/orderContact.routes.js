const router = require("express").Router();
const { z } = require("zod");

const authenticate = require("../../middilewares/authenticate");
const authorize = require("../../middilewares/authorize");
const validate = require("../../middilewares/validateRequest");
const asyncHandler = require("../../utils/asyncHandler");

const validation = require("./order-validation");
const service = require("../../services/orderContact.service");

const verificationBody = z.object({
  status: z.enum(["VERIFIED", "NOT_VERIFIED", "PENDING"]),
  note: z.string().trim().max(500).optional(),
});

const contactPhoneBody = z.object({
  contactPhone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 \-]{10,15}$/, "Invalid phone number"),
});

// ---------------- SELLER ----------------
// :orderId here is the SELLER ORDER id (same as /seller/orders/:orderId)

// Seller -> customer: phone + call link + WhatsApp link (does not verify anything)
router.get(
  "/seller/orders/:orderId/customer-contact",
  authenticate,
  authorize("SELLER"),
  validate({ params: validation.idParam }),
  asyncHandler(async (req, res) => {
    const data = await service.getCustomerContact(req.user, req.validated.params.orderId);
    res.json({ success: true, data });
  })
);

// Seller: manually mark the customer verified / not verified
router.patch(
  "/seller/orders/:orderId/customer-verification",
  authenticate,
  authorize("SELLER"),
  validate({ params: validation.idParam, body: verificationBody }),
  asyncHandler(async (req, res) => {
    const data = await service.setCustomerVerification(
      req.user,
      req.validated.params.orderId,
      req.validated.body
    );
    res.json({ success: true, message: "Customer verification updated", data });
  })
);

// Seller -> reseller of that order (if any)
router.get(
  "/seller/orders/:orderId/reseller-contact",
  authenticate,
  authorize("SELLER"),
  validate({ params: validation.idParam }),
  asyncHandler(async (req, res) => {
    const data = await service.getResellerContactForSeller(req.user, req.validated.params.orderId);
    res.json({ success: true, data });
  })
);

// Seller saves own contact phone (used by resellers to reach the seller)
router.patch(
  "/seller/contact-phone",
  authenticate,
  authorize("SELLER"),
  validate({ body: contactPhoneBody }),
  asyncHandler(async (req, res) => {
    const data = await service.setSellerContactPhone(req.user, req.validated.body.contactPhone);
    res.json({ success: true, message: "Contact phone updated", data });
  })
);

// ---------------- RESELLER ----------------
// :orderId here is the ORDER id (the order must belong to this reseller)

// Reseller -> customer (contact only)
router.get(
  "/reseller/orders/:orderId/customer-contact",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ params: validation.idParam }),
  asyncHandler(async (req, res) => {
    const data = await service.getCustomerContactForReseller(req.user, req.validated.params.orderId);
    res.json({ success: true, data });
  })
);

// Reseller -> seller(s) of that order
router.get(
  "/reseller/orders/:orderId/seller-contact",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ params: validation.idParam }),
  asyncHandler(async (req, res) => {
    const data = await service.getSellerContactsForReseller(req.user, req.validated.params.orderId);
    res.json({ success: true, data });
  })
);

module.exports = router;