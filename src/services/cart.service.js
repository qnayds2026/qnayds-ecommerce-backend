const crypto = require('crypto');
const { prisma } = require('../config/db');
const ApiError = require('../utils/ApiError');

// Generate a cuid-compatible ID matching /^[c][a-z0-9]{20,30}$/ (required by cart.validation.js).
const generateId = () => `c${crypto.randomBytes(12).toString('hex')}`;

// Single place to change if stock semantics differ (see inventory.service.js).
const availableStock = (inv) => Math.max(0, (inv?.quantityAvailable ?? 0) - (inv?.quantityReserved ?? 0));

// A variant can be bought only if product + variant are live. Returns available stock.
function assertPurchasable(variant) {
  if (!variant || !variant.product) {
    throw new ApiError(404, 'Product is no longer available', { code: 'PRODUCT_NOT_FOUND' });
  }
  if (variant.product.status !== 'ACTIVE') {
    throw new ApiError(409, 'Product is not available for purchase', { code: 'PRODUCT_INACTIVE' });
  }
  if (!variant.isActive) {
    throw new ApiError(409, 'This variant is not available', { code: 'VARIANT_INACTIVE' });
  }
  return availableStock(variant.inventory);
}

function assertStock(available, requested) {
  if (available < requested) {
    throw new ApiError(409, available === 0 ? 'Out of stock' : `Only ${available} unit(s) available`, { code: 'INSUFFICIENT_STOCK' });
  }
}

// Shape response + compute totals from DB prices only.
function buildCartView(cart) {
  let subtotal = 0;
  const items = cart.items.map((item) => {
    const v = item.variant;
    const p = v.product;
    const available = availableStock(v.inventory);
    const purchasable = p.status === 'ACTIVE' && v.isActive;
    const unitPrice = Number(v.price);
    const lineTotal = Number((unitPrice * item.quantity).toFixed(2));
    if (purchasable && available >= item.quantity) subtotal += lineTotal;
    const issues = [];
    if (!purchasable) issues.push('UNAVAILABLE');
    else if (available < item.quantity) issues.push(available === 0 ? 'OUT_OF_STOCK' : 'INSUFFICIENT_STOCK');
    return {
      id: item.id,
      quantity: item.quantity,
      unitPrice,
      lineTotal,
      availableStock: available,
      issues,
      product: { id: p.id, name: p.name, image: p.images?.[0]?.url ?? null, sellerId: p.sellerId },
      variant: { id: v.id, sku: v.sku, name: v.name },
    };
  });
  return {
    id: cart.id,
    items,
    itemCount: items.reduce((n, i) => n + i.quantity, 0),
    subtotal: Number(subtotal.toFixed(2)),
    hasIssues: items.some((i) => i.issues.length > 0),
  };
}

function rowsToCart(rows) {
  const cartId = rows[0].cartId;
  const items = rows
    .filter((r) => r.itemId !== null)
    .map((r) => ({
      id: r.itemId,
      quantity: Number(r.quantity),
      variant: {
        id: r.variantId,
        sku: r.sku,
        name: r.variantName,
        price: r.price,
        isActive: r.variantIsActive,
        inventory:
          r.quantityAvailable !== null && r.quantityAvailable !== undefined
            ? {
                quantityAvailable: Number(r.quantityAvailable),
                quantityReserved: Number(r.quantityReserved ?? 0),
              }
            : null,
        product: {
          id: r.productId,
          name: r.productName,
          status: r.productStatus,
          sellerId: r.sellerId,
          images: r.imageUrl ? [{ url: r.imageUrl }] : [],
        },
      },
    }));

  return { id: cartId, items };
}

async function queryCartRows(userId, tx = prisma) {
  const newCartId = generateId();
  return tx.$queryRaw`
    WITH existing AS (
      SELECT "id" FROM "carts" WHERE "userId" = ${userId}
    ),
    created AS (
      INSERT INTO "carts" ("id", "userId", "createdAt", "updatedAt")
      SELECT ${newCartId}, ${userId}, NOW(), NOW()
      WHERE NOT EXISTS (SELECT 1 FROM existing)
      ON CONFLICT ("userId") DO NOTHING
      RETURNING "id"
    ),
    c AS (
      SELECT "id" FROM existing
      UNION ALL
      SELECT "id" FROM created
      LIMIT 1
    )
    SELECT
      c."id" AS "cartId",
      ci."id" AS "itemId",
      ci."quantity" AS "quantity",
      pv."id" AS "variantId",
      pv."sku" AS "sku",
      pv."name" AS "variantName",
      pv."price" AS "price",
      pv."isActive" AS "variantIsActive",
      inv."quantityAvailable" AS "quantityAvailable",
      inv."quantityReserved" AS "quantityReserved",
      p."id" AS "productId",
      p."name" AS "productName",
      p."status"::text AS "productStatus",
      p."sellerId" AS "sellerId",
      img."url" AS "imageUrl"
    FROM c
    LEFT JOIN "cart_items" ci ON ci."cartId" = c."id"
    LEFT JOIN "product_variants" pv ON pv."id" = ci."variantId"
    LEFT JOIN "inventory" inv ON inv."variantId" = pv."id"
    LEFT JOIN "products" p ON p."id" = pv."productId"
    LEFT JOIN LATERAL (
      SELECT pi."url"
      FROM "product_images" pi
      WHERE pi."productId" = p."id"
      ORDER BY pi."sortOrder" ASC
      LIMIT 1
    ) img ON true
    ORDER BY ci."createdAt" ASC
  `;
}

async function fetchCart(userId, tx = prisma) {
  let rows = await queryCartRows(userId, tx);
  // Concurrent first-time cart creation may hit ON CONFLICT DO NOTHING; re-query to pick up the winner's cart row.
  if (!rows || rows.length === 0) {
    rows = await queryCartRows(userId, tx);
  }
  return buildCartView(rowsToCart(rows));
}

async function getCart(userId) {
  return fetchCart(userId);
}

async function addItem(userId, { variantId, quantity }) {
  const rows = await prisma.$queryRaw`
    SELECT
      pv."id" AS "variantId",
      pv."isActive" AS "variantIsActive",
      p."id" AS "productId",
      p."status"::text AS "productStatus",
      inv."quantityAvailable" AS "quantityAvailable",
      inv."quantityReserved" AS "quantityReserved",
      ci."quantity" AS "existingQuantity"
    FROM "product_variants" pv
    INNER JOIN "products" p ON p."id" = pv."productId"
    LEFT JOIN "inventory" inv ON inv."variantId" = pv."id"
    LEFT JOIN "carts" c ON c."userId" = ${userId}
    LEFT JOIN "cart_items" ci ON ci."cartId" = c."id" AND ci."variantId" = pv."id"
    WHERE pv."id" = ${variantId}
  `;

  const row = rows?.[0];
  const variant = row
    ? {
        id: row.variantId,
        isActive: row.variantIsActive,
        inventory:
          row.quantityAvailable !== null && row.quantityAvailable !== undefined
            ? {
                quantityAvailable: Number(row.quantityAvailable),
                quantityReserved: Number(row.quantityReserved ?? 0),
              }
            : null,
        product: { id: row.productId, status: row.productStatus },
      }
    : null;

  const available = assertPurchasable(variant);
  const newQty = Number(row?.existingQuantity ?? 0) + quantity;
  assertStock(available, newQty);

  const newCartId = generateId();
  const newItemId = generateId();

  await prisma.$executeRaw`
    WITH existing_cart AS (
      SELECT "id" FROM "carts" WHERE "userId" = ${userId}
    ),
    ins_cart AS (
      INSERT INTO "carts" ("id", "userId", "createdAt", "updatedAt")
      SELECT ${newCartId}, ${userId}, NOW(), NOW()
      WHERE NOT EXISTS (SELECT 1 FROM existing_cart)
      ON CONFLICT ("userId") DO NOTHING
      RETURNING "id"
    ),
    c AS (
      SELECT "id" FROM existing_cart
      UNION ALL
      SELECT "id" FROM ins_cart
      UNION ALL
      SELECT "id" FROM "carts" WHERE "userId" = ${userId}
      LIMIT 1
    )
    INSERT INTO "cart_items" ("id", "cartId", "variantId", "quantity", "createdAt", "updatedAt")
    SELECT ${newItemId}, c."id", ${variantId}, ${quantity}, NOW(), NOW() FROM c
    ON CONFLICT ("cartId", "variantId")
    DO UPDATE SET "quantity" = "cart_items"."quantity" + ${quantity}, "updatedAt" = NOW()
  `;

  return fetchCart(userId);
}

async function updateItem(userId, itemId, { quantity }) {
  // Ownership enforced in the query itself via c."userId" = userId.
  const rows = await prisma.$queryRaw`
    SELECT
      ci."id" AS "itemId",
      pv."id" AS "variantId",
      pv."isActive" AS "variantIsActive",
      p."id" AS "productId",
      p."status"::text AS "productStatus",
      inv."quantityAvailable" AS "quantityAvailable",
      inv."quantityReserved" AS "quantityReserved"
    FROM "cart_items" ci
    INNER JOIN "carts" c ON c."id" = ci."cartId"
    INNER JOIN "product_variants" pv ON pv."id" = ci."variantId"
    INNER JOIN "products" p ON p."id" = pv."productId"
    LEFT JOIN "inventory" inv ON inv."variantId" = pv."id"
    WHERE ci."id" = ${itemId} AND c."userId" = ${userId}
  `;

  const row = rows?.[0];
  if (!row) throw new ApiError(404, 'Cart item not found', { code: 'CART_ITEM_NOT_FOUND' });

  const variant = {
    id: row.variantId,
    isActive: row.variantIsActive,
    inventory:
      row.quantityAvailable !== null && row.quantityAvailable !== undefined
        ? {
            quantityAvailable: Number(row.quantityAvailable),
            quantityReserved: Number(row.quantityReserved ?? 0),
          }
        : null,
    product: { id: row.productId, status: row.productStatus },
  };

  const available = assertPurchasable(variant);
  assertStock(available, quantity);
  await prisma.cartItem.update({ where: { id: itemId }, data: { quantity } });
  return fetchCart(userId);
}

async function removeItem(userId, itemId) {
  const { count } = await prisma.cartItem.deleteMany({ where: { id: itemId, cart: { userId } } });
  if (count === 0) throw new ApiError(404, 'Cart item not found', { code: 'CART_ITEM_NOT_FOUND' });
  return fetchCart(userId);
}

async function clearCart(userId) {
  await prisma.cartItem.deleteMany({ where: { cart: { userId } } });
}

// For the checkout module: revalidate stale carts. Throws with details if anything is wrong.
async function validateCartForCheckout(userId, tx = prisma) {
  const view = await fetchCart(userId, tx);
  if (view.items.length === 0) throw new ApiError(400, 'Cart is empty', { code: 'CART_EMPTY' });
  if (view.hasIssues) {
    throw new ApiError(409, 'Some cart items are unavailable or out of stock', { code: 'CART_STALE' });
  }
  return view;
}


module.exports = { getCart, addItem, updateItem, removeItem, clearCart, validateCartForCheckout };
