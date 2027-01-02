// Used only by the Google Apps Script in docs/order-sheet, which keeps the team's sheet and QCart in step.
// Both routes are off until ORDER_SHEET_SECRET is set.
const crypto = require("crypto");
const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const { z } = require("zod");

const validate = require("../../middilewares/validateRequest");
const asyncHandler = require("../../utils/asyncHandler");
const ApiError = require("../../utils/ApiError");
const service = require("./order-sheet.service");

const MIN_SECRET_LENGTH = 32;
const hash = (text) => crypto.createHash("sha256").update(text).digest();

function requireSecret(req, res, next) {
  const secret = (process.env.ORDER_SHEET_SECRET || "").trim();
  // A short secret could be guessed, and these routes return customer addresses.
  if (secret.length < MIN_SECRET_LENGTH) return next(ApiError.notFound("Route not found"));

  const given = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!crypto.timingSafeEqual(hash(given), hash(secret))) {
    return next(ApiError.unauthorized("Invalid order sheet secret"));
  }
  next();
}

const updatesBody = z.object({
  updates: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(100),
        phone: z.string().trim().max(30),
        status: z.string().trim().toUpperCase().max(50),
        tracking: z.string().trim().max(100).default(""),
      })
    )
    .max(100),
});

router.use(rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false }));
router.use(requireSecret);

router.get(
  "/rows",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service.listRows() });
  })
);

router.post(
  "/statuses",
  validate({ body: updatesBody }),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service.applyUpdates(req.validated.body.updates) });
  })
);

module.exports = router;
