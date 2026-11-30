const asyncHandler = require("../utils/asyncHandler");
const service = require("../services/image.service");
const ApiError = require("../utils/ApiError");

// POST /products/:productId/images  — add by URL
const add = asyncHandler(async (req, res) => {
  const data = await service.addImage(
    req.user,
    req.validated.params.productId,
    req.validated.body
  );
  res.status(201).json({ success: true, data });
});

// POST /products/:productId/images/upload  — upload file to Cloudinary
const upload = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest("No image file provided");

  const { altText, sortOrder } = req.body;

  const data = await service.uploadImage(
    req.user,
    req.params.productId,
    req.file,
    {
      altText: altText || undefined,
      sortOrder: sortOrder != null ? Number(sortOrder) : 0,
    }
  );

  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.updateImage(
    req.user,
    req.validated.params.id,
    req.validated.body
  );
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  await service.deleteImage(req.user, req.validated.params.id);
  res.status(204).send();
});

module.exports = { add, upload, update, remove };
