const { prisma } = require("../config/db");
const ApiError = require("../utils/ApiError");
const { assertCanManageProduct } = require("./ownership.service");

async function updateInventory(user, variantId, { delta, available }) {
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
  });
  if (!variant) throw ApiError.notFound("Variant not found");
  await assertCanManageProduct(user, variant.productId);

  let result;
  if (delta !== undefined) {
    // Units reserved for open orders cannot be removed. Checked in the same
    // statement as the update, so a checkout at the same moment cannot slip in.
    const count = await prisma.$executeRaw`
      UPDATE "inventory"
      SET "quantityAvailable" = "quantityAvailable" + ${delta},
          "updatedAt" = NOW()
      WHERE "variantId" = ${variantId}
        AND (${delta} >= 0
          OR "quantityAvailable" + ${delta} >= "quantityReserved")
    `;
    result = { count };
  } else {
    result = await prisma.inventory.updateMany({
  where: {
    variantId,
    quantityReserved: { lte: available },
  },
  data: { quantityAvailable: available },
});
  }

  if (result.count === 0)
    throw ApiError.conflict(
      "Stock cannot go below the quantity reserved for open orders, or the inventory record is missing"
    );

  return prisma.inventory.findUnique({ where: { variantId } });
}

const LOW_STOCK_LIMIT = 5;

// Admin: list inventory of all variants with product and seller names.
// Related data is loaded with separate queries (no relation names needed).
async function adminListInventory({ page = 1, limit = 10, search, lowStock, fromDate, toDate }) {
  const skip = (page - 1) * limit;

  let variantFilterIds;
  if (search) {
    const variants = await prisma.productVariant.findMany({
      where: {
        OR: [
          { sku: { contains: search, mode: "insensitive" } },
          { name: { contains: search, mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });
    const products = await prisma.product.findMany({
      where: { name: { contains: search, mode: "insensitive" } },
      select: { id: true },
    });
    const byProduct = await prisma.productVariant.findMany({
      where: { productId: { in: products.map((p) => p.id) } },
      select: { id: true },
    });
    variantFilterIds = [...new Set([...variants, ...byProduct].map((v) => v.id))];
  }

  const dateFilter = (fromDate || toDate) ? {
    updatedAt: {
      ...(fromDate && { gte: new Date(`${fromDate}T00:00:00.000Z`) }),
      ...(toDate && { lte: new Date(`${toDate}T23:59:59.999Z`) }),
    },
  } : {};

  const where = {
    ...(variantFilterIds ? { variantId: { in: variantFilterIds } } : {}),
    ...dateFilter,
  };

  // Low stock: sellable (available - reserved) <= LOW_STOCK_LIMIT
  let items;
  let total;
  if (lowStock === "true") {
    const all = await prisma.inventory.findMany({ where, orderBy: { updatedAt: "desc" } });
    const low = all.filter((i) => i.quantityAvailable - i.quantityReserved <= LOW_STOCK_LIMIT);
    total = low.length;
    items = low.slice(skip, skip + limit);
  } else {
    [items, total] = await Promise.all([
      prisma.inventory.findMany({ where, orderBy: { updatedAt: "desc" }, skip, take: limit }),
      prisma.inventory.count({ where }),
    ]);
  }

  const variants = await prisma.productVariant.findMany({
    where: { id: { in: items.map((i) => i.variantId) } },
    select: { id: true, name: true, sku: true, productId: true },
  });
  const products = await prisma.product.findMany({
    where: { id: { in: [...new Set(variants.map((v) => v.productId))] } },
    select: { id: true, name: true, sellerId: true },
  });
  const sellers = await prisma.sellerProfile.findMany({
    where: { id: { in: [...new Set(products.map((p) => p.sellerId))] } },
    select: { id: true, shopName: true },
  });

  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const productMap = new Map(products.map((p) => [p.id, p]));
  const sellerMap = new Map(sellers.map((s) => [s.id, s]));

  return {
    items: items.map((i) => {
      const variant = variantMap.get(i.variantId) || null;
      const product = variant ? productMap.get(variant.productId) || null : null;
      return {
        variantId: i.variantId,
        quantityAvailable: i.quantityAvailable,
        quantityReserved: i.quantityReserved,
        sellable: i.quantityAvailable - i.quantityReserved,
        updatedAt: i.updatedAt,
        variantName: variant?.name || null,
        sku: variant?.sku || null,
        productName: product?.name || null,
        shopName: product ? sellerMap.get(product.sellerId)?.shopName || null : null,
      };
    }),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    lowStockLimit: LOW_STOCK_LIMIT,
  };
}

module.exports = { updateInventory, adminListInventory };