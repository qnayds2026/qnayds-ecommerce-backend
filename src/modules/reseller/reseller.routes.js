const router = require("express").Router();

const authenticate = require("../../middilewares/authenticate");
const authorize = require("../../middilewares/authorize");
const validate = require("../../middilewares/validateRequest");

const controller = require("./reseller.controller");
const validation = require("./reseller.validation");


// ── Public: resolve a share code (no auth required) ──────────────────────
// Returns basic product info + share code for the product page to display.
router.get(
  "/shares/resolve/:code",
  controller.resolveShare
);

// A customer applies to become a reseller. Status starts as PENDING.
router.post(
  "/profile",
  authenticate,
  authorize("CUSTOMER"),
  validate({ body: validation.createProfileBody }),
  controller.createProfile
);

router.get(
  "/profile",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  controller.getProfile
);

router.patch(
  "/profile",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ body: validation.updateProfileBody }),
  controller.updateProfile
);

// The service also requires an APPROVED reseller profile for the routes below.
router.get(
  "/products",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ query: validation.listProductsQuery }),
  controller.listProducts
);

router.post(
  "/shares",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ body: validation.createShareBody }),
  controller.createShare
);

router.get(
  "/shares",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ query: validation.listSharesQuery }),
  controller.listShares
);

router.post(
  "/margin/quote",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ body: validation.quoteBody }),
  controller.quoteMargin
);

router.post(
  "/orders",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ body: validation.createOrderBody }),
  controller.createOrder
);

router.get(
  "/orders",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ query: validation.listOrdersQuery }),
  controller.listOrders
);

// Reseller earnings
router.get(
  "/earnings/summary",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  controller.getEarningsSummary
);

router.get(
  "/earnings",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ query: validation.earningsQuery }),
  controller.listEarnings
);

// Reseller settlements
router.get(
  "/settlements",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ query: validation.settlementsQuery }),
  controller.listSettlements
);

router.get(
  "/settlements/:id",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ params: validation.settlementIdParam }),
  controller.getSettlement
);

router.post(
  "/settlements",
  authenticate,
  authorize("CUSTOMER", "RESELLER"),
  validate({ body: validation.requestSettlementBody }),
  controller.requestSettlement
);

const bankRoutes = require("./reseller.bank.routes");

router.use(bankRoutes);

module.exports = router;