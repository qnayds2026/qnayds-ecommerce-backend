const router = require("express").Router();
const validate = require("../middilewares/validateRequest");
const authenticate = require("../middilewares/authenticate");
const authorize = require("../middilewares/authorize");
const upload = require("../middilewares/upload");
const c = require("../controllers/image.controller");
const v = require("../validations/image.validation");

// POST /products/:productId/images/upload  — multipart file upload → Cloudinary
router.post(
  "/products/:productId/images/upload",
  authenticate,
  authorize("SELLER", "ADMIN"),
  upload.single("image"),
  c.upload
);

// POST /products/:productId/images  — add by URL (existing)
router.post(
  "/products/:productId/images",
  authenticate,
  authorize("SELLER", "ADMIN"),
  validate({ params: v.productIdParam, body: v.createImageBody }),
  c.add
);

router.patch(
  "/images/:id",
  authenticate,
  authorize("SELLER", "ADMIN"),
  validate({ params: v.idParam, body: v.updateImageBody }),
  c.update
);

router.delete(
  "/images/:id",
  authenticate,
  authorize("SELLER", "ADMIN"),
  validate({ params: v.idParam }),
  c.remove
);

module.exports = router;
