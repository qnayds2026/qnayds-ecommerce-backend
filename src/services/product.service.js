const { prisma } = require("../config/db");
const ApiError = require("../utils/ApiError");
const {
  getApprovedSeller,
  getSellerByUser,
  assertCanManageProduct,
} = require("./ownership.service");

const slugify = (s) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

async function assertCategoryActive(categoryId) {
  const cat = await prisma.category.findUnique({ where: { id: categoryId } });
  if (!cat) throw ApiError.badRequest("Category not found");
  if (!cat.isActive) throw ApiError.badRequest("Category is disabled");
}

async function createProduct(user, data) {
  const seller = await getApprovedSeller(user.id);
  await assertCategoryActive(data.categoryId);

  return prisma.product.create({
    data: {
      sellerId: seller.id,
      categoryId: data.categoryId,
      name: data.name,
      slug: data.slug || slugify(data.name),
      description: data.description,
      sellerNote: data.sellerNote ?? null,
      brand: data.brand,
      status: "ACTIVE",
      isResellable: data.isResellable ?? true,
    },
  });
}

async function listProducts({ page, limit, q, categoryId, brand }) {
  const where = {
    status: "ACTIVE",
    ...(categoryId && { categoryId }),
    ...(brand && { brand: { equals: brand, mode: "insensitive" } }),
    ...(q && {
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { description: { contains: q, mode: "insensitive" } },
        { brand: { contains: q, mode: "insensitive" } },
      ],
    }),
  };

  const [items, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], take: 1 },
        variants: {
          where: { isActive: true },
          select: { id: true, price: true },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  return {
    items,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

async function getProductById(id) {
  const product = await prisma.product.findFirst({
    where: { id, status: "ACTIVE" },
    include: {
      variants: { where: { isActive: true }, include: { inventory: true } },
      images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
    },
  });
  if (!product) throw ApiError.notFound("Product not found");
  return product;
}

async function updateProduct(user, id, data) {
  const product = await assertCanManageProduct(user, id);

  if (data.categoryId) {
    await assertCategoryActive(data.categoryId);
  }

  return prisma.product.update({
    where: { id },
    data,
  });
}

async function archiveProduct(user, id) {
  await assertCanManageProduct(user, id);
  return prisma.product.update({ where: { id }, data: { status: "ARCHIVED" } });
}

async function deleteProductPermanently(user, id) {
  await assertCanManageProduct(user, id);

  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        variants: { select: { id: true } },
        resellerShares: { select: { id: true } },
      },
    });

    if (!product) {
      throw ApiError.notFound("Product not found");
    }

    const variantIds = product.variants.map((v) => v.id);
    const shareIds = product.resellerShares.map((s) => s.id);
    let detachedOrderItems = 0;
    let detachedResellerOrders = 0;

    // Detach existing order snapshots so order history/invoices remain intact.
    if (variantIds.length > 0) {
      const updatedItems = await tx.orderItem.updateMany({
        where: { variantId: { in: variantIds } },
        data: { variantId: null },
      });
      detachedOrderItems = updatedItems.count || 0;

      await tx.cartItem.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await tx.inventory.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await tx.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
    }

    await tx.wishlistItem.deleteMany({
      where: { productId: id },
    });

    if (shareIds.length > 0) {
      const updatedOrders = await tx.order.updateMany({
        where: { resellerShareId: { in: shareIds } },
        data: { resellerShareId: null },
      });
      detachedResellerOrders = updatedOrders.count || 0;

      await tx.resellerProductShare.deleteMany({
        where: { id: { in: shareIds } },
      });
    }

    await tx.productImage.deleteMany({
      where: { productId: id },
    });

    // Review and ProductStatusHistory cascade automatically.
    await tx.product.delete({
      where: { id },
    });

    return {
      id: product.id,
      name: product.name,
      deleted: true,
      detachedOrderItems,
      detachedResellerOrders,
    };
  });
}

async function listMyProducts(user) {
  const seller = await getSellerByUser(user.id);
  if (!seller) throw ApiError.forbidden("Seller profile required");
  return prisma.product.findMany({
    where: { sellerId: seller.id },
    orderBy: { createdAt: "desc" },
    include: {
      images: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
      category: { select: { id: true, name: true } },
      variants: {
        orderBy: { createdAt: "asc" },
        include: { inventory: true },
      },
    },
  });
}

// Admin: list ALL products (any status, any seller) with pagination.
// Seller and category are loaded with separate queries, so this does not
// depend on relation field names in schema.prisma.
async function adminListProducts({ page, limit, status, q, categoryId }) {
  const where = {
    ...(status && { status }),
    ...(categoryId && { categoryId }),
    ...(q && {
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { brand: { contains: q, mode: "insensitive" } },
      ],
    }),
  };

  const [products, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        variants: { select: { id: true, price: true, isActive: true } },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const sellerIds = [...new Set(products.map((p) => p.sellerId))];
  const categoryIds = [...new Set(products.map((p) => p.categoryId))];

  const [sellers, categories] = await Promise.all([
    prisma.sellerProfile.findMany({
      where: { id: { in: sellerIds } },
      select: { id: true, shopName: true },
    }),
    prisma.category.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true },
    }),
  ]);

  const sellerMap = new Map(sellers.map((s) => [s.id, s]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  const items = products.map((p) => ({
    ...p,
    seller: sellerMap.get(p.sellerId) || null,
    category: categoryMap.get(p.categoryId) || null,
  }));

  return {
    items,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

module.exports = {
  createProduct,
  listProducts,
  getProductById,
  updateProduct,
  archiveProduct,
  deleteProductPermanently,
  listMyProducts,
  adminListProducts,
};