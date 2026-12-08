const { prisma } = require("../config/db");
const ApiError = require("../utils/ApiError");
const { assertCanManageProduct } = require("./ownership.service");
const cloudinary = require("../config/cloudinary");

async function getImageOrThrow(id) {
  const image = await prisma.productImage.findUnique({ where: { id } });
  if (!image) throw ApiError.notFound("Image not found");
  return image;
}

// Add image by URL (existing behaviour — no file upload)
async function addImage(user, productId, data) {
  await assertCanManageProduct(user, productId);

  const last = await prisma.productImage.findFirst({
    where: { productId },
    orderBy: { sortOrder: "desc" },
  });
  const sortOrder = last ? last.sortOrder + 1 : 0;

  return prisma.productImage.create({
    data: { ...data, sortOrder, productId },
  });
}

// Upload a file to Cloudinary and save the returned URL to the DB
async function uploadImage(user, productId, file, data = {}) {
  await assertCanManageProduct(user, productId);

  const result = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "qnayds/products",
        resource_type: "image",
        transformation: [{ quality: "auto", fetch_format: "auto" }],
      },
      (error, result) => {
        if (error) return reject(ApiError.badRequest(error.message));
        resolve(result);
      }
    );
    stream.end(file.buffer);
  });

  return prisma.productImage.create({
    data: {
      productId,
      url: result.secure_url,
      altText: data.altText || null,
      sortOrder: data.sortOrder != null ? Number(data.sortOrder) : 0,
    },
  });
}

async function updateImage(user, id, data) {
  const image = await getImageOrThrow(id);
  await assertCanManageProduct(user, image.productId);
  return prisma.productImage.update({ where: { id }, data });
}

// Delete from Cloudinary (if applicable) then remove from DB
async function deleteImage(user, id) {
  const image = await getImageOrThrow(id);
  await assertCanManageProduct(user, image.productId);

  if (image.url && image.url.includes("cloudinary.com")) {
    try {
      const matches = image.url.match(/\/upload\/(?:v\d+\/)?(.+)\.[a-z]+$/i);
      if (matches && matches[1]) {
        await cloudinary.uploader.destroy(matches[1]);
      }
    } catch {
      // Non-fatal — still delete from DB
    }
  }

  await prisma.productImage.delete({ where: { id } });
}

module.exports = { addImage, uploadImage, updateImage, deleteImage };
