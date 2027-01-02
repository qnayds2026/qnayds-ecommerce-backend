const crypto = require("crypto");
const { Prisma } = require("@prisma/client");
const { prisma } = require("../config/db");
const ApiError = require("../utils/ApiError");
const { getSellerByUser } = require("./ownership.service");
const { canTransitionOrderStatus } = require("../modules/orders/order-status");
const { SHIPPING_STATUS } = require("../modules/shipping/shipping-status");
const {
  applyStockForOrderStatus,
  releaseReservedStock,
  STATUS_TRANSACTION_OPTIONS,
} = require("./stock.service");
const { pushOrderSheet } = require("../modules/order-sheet/order-sheet.push");
const { priceReselling } = require("../modules/checkout/checkout.pricing");
const {
  createManyNotifications,
} = require("../modules/notifications/notifications.service");

function generateOrderNumber() {
  const timestamp = Date.now();
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();

  return `QO-${timestamp}-${random}`;
}

// Notify customer and sellers when an order is placed.
async function notifyOrderPlaced(order) {
  try {
    const sellerIds = [
      ...new Set(
        (order.sellerOrders || []).map((item) => item.sellerId)
      ),
    ];

    const sellers = sellerIds.length
      ? await prisma.sellerProfile.findMany({
          where: {
            id: { in: sellerIds },
          },
          select: {
            id: true,
            userId: true,
          },
        })
      : [];

    const sellerUserMap = new Map(
      sellers.map((seller) => [seller.id, seller.userId])
    );

    const notifications = [
      {
        userId: order.userId,
        type: "ORDER_PLACED",
        title: "Order placed successfully",
        message: `Your order ${order.orderNumber} has been placed successfully.`,
        link: `/orders/${order.id}`,
        dedupeKey: `ORDER_PLACED:${order.userId}:${order.id}`,
      },
    ];

    for (const sellerOrder of order.sellerOrders || []) {
      const sellerUserId = sellerUserMap.get(sellerOrder.sellerId);

      if (!sellerUserId) continue;

      notifications.push({
        userId: sellerUserId,
        type: "NEW_ORDER_RECEIVED",
        title: "New order received",
        message: "A new order containing your products has been received.",
        link: `/seller/orders/${sellerOrder.id}`,
        dedupeKey: `NEW_ORDER_RECEIVED:${sellerUserId}:${sellerOrder.id}`,
      });
    }

    await createManyNotifications(notifications);
  } catch (error) {
    console.error(
      "[notifications] Order placed notification failed:",
      error.message
    );
  }
}

// Notify customer and sellers when an order is cancelled.
async function notifyOrderCancelled(order) {
  try {
    const sellerIds = [
      ...new Set(
        (order.sellerOrders || []).map((item) => item.sellerId)
      ),
    ];

    const sellers = sellerIds.length
      ? await prisma.sellerProfile.findMany({
          where: {
            id: { in: sellerIds },
          },
          select: {
            id: true,
            userId: true,
          },
        })
      : [];

    const sellerUserMap = new Map(
      sellers.map((seller) => [seller.id, seller.userId])
    );

    const notifications = [
      {
        userId: order.userId,
        type: "ORDER_CANCELLED",
        title: "Order cancelled",
        message: `Your order ${order.orderNumber} has been cancelled.`,
        link: `/orders/${order.id}`,
        dedupeKey: `ORDER_CANCELLED:${order.userId}:${order.id}`,
      },
    ];

    for (const sellerOrder of order.sellerOrders || []) {
      const sellerUserId = sellerUserMap.get(sellerOrder.sellerId);

      if (!sellerUserId) continue;

      notifications.push({
        userId: sellerUserId,
        type: "ORDER_CANCELLED_SELLER",
        title: "Customer order cancelled",
        message: "A customer has cancelled an order containing your products.",
        link: `/seller/orders/${sellerOrder.id}`,
        dedupeKey: `ORDER_CANCELLED_SELLER:${sellerUserId}:${sellerOrder.id}`,
      });
    }

    await createManyNotifications(notifications);
  } catch (error) {
    console.error(
      "[notifications] Order cancellation notification failed:",
      error.message
    );
  }
}

// Seller-inte swantham orders maathram list cheyyuka
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function buildIstDateRange(fromDate, toDate) {
  const createdAt = {};

  if (fromDate && DATE_ONLY_REGEX.test(fromDate)) {
    createdAt.gte = new Date(`${fromDate}T00:00:00.000+05:30`);
  }

  if (toDate && DATE_ONLY_REGEX.test(toDate)) {
    createdAt.lte = new Date(`${toDate}T23:59:59.999+05:30`);
  }

  return Object.keys(createdAt).length > 0 ? createdAt : null;
}

async function listSellerOrders(user, page = 1, limit = 10, filters = {}) {
  const seller = await getSellerByUser(user.id);

  if (!seller) {
    throw ApiError.forbidden("Seller profile required");
  }

  const skip = (page - 1) * limit;
  const where = {
    sellerId: seller.id,
    hiddenBySellerAt: null,
  };

  if (filters.status) {
    where.status = filters.status;
  }

  const createdAtRange = buildIstDateRange(filters.fromDate, filters.toDate);
  if (createdAtRange) {
    where.createdAt = createdAtRange;
  }

  const [orders, total] = await Promise.all([
    prisma.sellerOrder.findMany({
      where,
      include: {
        order: {
          include: {
            payments: {
              select: {
                id: true,
                method: true,
                status: true,
                amount: true,
                createdAt: true,
              },
              orderBy: { createdAt: "asc" },
            },
          },
        },
        items: {
          include: {
            variant: {
              select: {
                product: {
                  select: {
                    images: {
                      select: { url: true },
                      orderBy: { sortOrder: "asc" },
                      take: 1,
                    },
                  },
                },
              },
            },
          },
        },
        shipment: true,
        statusHistory: {
          orderBy: {
            createdAt: "desc",
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      skip,
      take: limit,
    }),

    prisma.sellerOrder.count({
      where,
    }),
  ]);

  return {
    orders,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

const ORDER_STATUS_RANK = {
  PENDING_PAYMENT: 0,
  CONFIRMED: 1,
  PROCESSING: 2,
  SHIPPED: 3,
  DELIVERED: 4,
  REFUNDED: 4,
};

async function syncParentOrderStatus(tx, orderId, changedBy) {
  const [order, sellerOrders] = await Promise.all([
    tx.order.findUnique({
      where: { id: orderId },
      select: { status: true },
    }),

    tx.sellerOrder.findMany({
      where: { orderId },
      select: { status: true },
    }),
  ]);

  if (!order || sellerOrders.length === 0) return;

  const activeOrders = sellerOrders.filter(
    (item) => item.status !== "CANCELLED"
  );

  let nextStatus;

  if (activeOrders.length === 0) {
    nextStatus = "CANCELLED";
  } else if (activeOrders.every((item) => item.status === "REFUNDED")) {
    nextStatus = "REFUNDED";
  } else {
    const lowestRank = Math.min(
      ...activeOrders.map(
        (item) => ORDER_STATUS_RANK[item.status] ?? 0
      )
    );

    nextStatus = Object.keys(ORDER_STATUS_RANK).find(
      (status) => ORDER_STATUS_RANK[status] === lowestRank
    );

    if (
      ORDER_STATUS_RANK[nextStatus] <=
      ORDER_STATUS_RANK[order.status]
    ) {
      return;
    }
  }

  if (nextStatus === order.status) return;

  const updated = await tx.order.updateMany({
    where: {
      id: orderId,
      status: order.status,
    },
    data: {
      status: nextStatus,
    },
  });

  if (updated.count !== 1) {
    throw ApiError.conflict(
      "Parent order status changed. Please retry."
    );
  }

  await tx.orderStatusHistory.create({
    data: {
      orderId,
      oldStatus: order.status,
      newStatus: nextStatus,
      changedBy,
      note: "Automatically updated based on seller order statuses",
    },
  });
}

// Seller-inte swantham order details maathram
async function getSellerOrderById(user, orderId) {
  const seller = await getSellerByUser(user.id);

  if (!seller) {
    throw ApiError.forbidden("Seller profile required");
  }

  const sellerOrder = await prisma.sellerOrder.findFirst({
    where: {
      id: orderId,
      sellerId: seller.id,
    },
    include: {
      order: {
        include: {
          payments: {
            select: {
              id: true,
              method: true,
              status: true,
              amount: true,
              createdAt: true,
            },
            orderBy: { createdAt: "asc" },
          },
        },
      },
      items: true,
      shipment: true,
      statusHistory: {
        orderBy: {
          createdAt: "desc",
        },
      },
    },
  });

  if (!sellerOrder) {
    throw ApiError.notFound("Seller order not found");
  }

  return sellerOrder;
}

// Seller-inte swantham order status update cheyyuka
async function updateSellerOrderStatus(user, orderId, body) {
  const seller = await getSellerByUser(user.id);

  if (!seller) {
    throw ApiError.forbidden("Seller profile required");
  }

  const sellerOrder = await prisma.sellerOrder.findFirst({
    where: {
      id: orderId,
      sellerId: seller.id,
    },
    include: {
      shipment: true,
    },
  });

  if (!sellerOrder) {
    throw ApiError.notFound("Order not found");
  }

  if (body.status === "SHIPPED") {
    throw ApiError.badRequest(
      "Use the shipment endpoint to mark an order as shipped"
    );
  }

  const isAllowed = canTransitionOrderStatus(
    sellerOrder.status,
    body.status
  );

  if (!isAllowed) {
    throw ApiError.badRequest(
      `Invalid status transition from ${sellerOrder.status} to ${body.status}`
    );
  }

  const { shipment } = sellerOrder;

  if (
    body.status === "DELIVERED" &&
    shipment?.status === SHIPPING_STATUS.RETURN_TO_ORIGIN
  ) {
    throw ApiError.badRequest(
      "This shipment was returned to origin and cannot be marked as delivered"
    );
  }

  const updatedSellerOrder = await prisma.$transaction(async (tx) => {
    const result = await tx.sellerOrder.updateMany({
      where: {
        id: sellerOrder.id,
        sellerId: seller.id,
        status: sellerOrder.status,
      },
      data: {
        status: body.status,
      },
    });

    if (result.count !== 1) {
      throw ApiError.conflict(
        "Order status was changed by another request. Please refresh and try again."
      );
    }

    await applyStockForOrderStatus(tx, sellerOrder.id, body.status);

    // Keep the shipment in step with an order delivered from the order page.
    if (
      body.status === "DELIVERED" &&
      shipment &&
      shipment.status !== SHIPPING_STATUS.DELIVERED
    ) {
      const shipmentUpdate = await tx.shipment.updateMany({
        where: {
          id: shipment.id,
          status: shipment.status,
        },
        data: {
          status: SHIPPING_STATUS.DELIVERED,
        },
      });

      if (shipmentUpdate.count !== 1) {
        throw ApiError.conflict(
          "Shipment status changed. Please refresh and try again."
        );
      }

      await tx.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          status: SHIPPING_STATUS.DELIVERED,
          description: body.note ?? "Marked as delivered from the order page",
          source: "SELLER",
          actorId: user.id,
        },
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: sellerOrder.orderId,
        sellerOrderId: sellerOrder.id,
        oldStatus: sellerOrder.status,
        newStatus: body.status,
        changedBy: user.actorId || user.id,
        note: body.note ?? null,
      },
    });

    await syncParentOrderStatus(
      tx,
      sellerOrder.orderId,
      user.actorId || user.id
    );

    return tx.sellerOrder.findUnique({
      where: {
        id: sellerOrder.id,
      },
      include: {
        order: {
          include: {
            payments: {
              select: {
                id: true,
                method: true,
                status: true,
                amount: true,
                createdAt: true,
              },
              orderBy: { createdAt: "asc" },
            },
          },
        },
        items: true,
        shipment: true,
        statusHistory: {
          orderBy: {
            createdAt: "desc",
          },
        },
      },
    });
  }, STATUS_TRANSACTION_OPTIONS);

  if (body.status === "CONFIRMED") pushOrderSheet();

  return updatedSellerOrder;
}

// Seller shipment details add cheyyuka
async function createSellerShipment(user, orderId, body) {
  const seller = await getSellerByUser(user.id);

  if (!seller) {
    throw ApiError.forbidden("Seller profile required");
  }

  const sellerOrder = await prisma.sellerOrder.findFirst({
    where: {
      id: orderId,
      sellerId: seller.id,
    },
    include: {
      order: true,
    },
  });

  if (!sellerOrder) {
    throw ApiError.notFound("Seller order not found");
  }

  if (!canTransitionOrderStatus(sellerOrder.status, "SHIPPED")) {
    throw ApiError.badRequest(
      "Order cannot be shipped from its current status"
    );
  }

  const shipment = await prisma.$transaction(async (tx) => {
    const result = await tx.sellerOrder.updateMany({
      where: {
        id: sellerOrder.id,
        sellerId: seller.id,
        status: sellerOrder.status,
      },
      data: {
        status: "SHIPPED",
      },
    });

    if (result.count !== 1) {
      throw ApiError.conflict(
        "Order status changed. Please refresh and try again."
      );
    }

    const createdShipment = await tx.shipment.create({
      data: {
        sellerOrderId: sellerOrder.id,
        carrierName: body.carrierName,
        trackingNumber: body.trackingNumber,
        trackingUrl: body.trackingUrl ?? null,
      },
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId: sellerOrder.orderId,
        sellerOrderId: sellerOrder.id,
        oldStatus: sellerOrder.status,
        newStatus: "SHIPPED",
        changedBy: user.id,
        note: "Shipment created",
      },
    });

    await syncParentOrderStatus(
      tx,
      sellerOrder.orderId,
      user.id
    );

    return createdShipment;
  });

  await createManyNotifications([
    {
      userId: sellerOrder.order.userId,
      type: "ORDER_SHIPPED",
      title: "Your order has been shipped",
      message: `Your order ${sellerOrder.order.orderNumber} has been shipped.`,
      link: `/orders/${sellerOrder.orderId}`,
      dedupeKey: `ORDER_SHIPPED:${sellerOrder.order.userId}:${sellerOrder.id}`,
    },
  ]);

  return shipment;
}

// Customer-inte own orders list cheyyuka
async function listCustomerOrders(user, page = 1, limit = 10) {
  const skip = (page - 1) * limit;

  const rows = await prisma.$queryRaw`
    WITH paged AS (
      SELECT o.*, COUNT(*) OVER() AS "_total"
      FROM "orders" o
      WHERE o."userId" = ${user.id}
      ORDER BY o."createdAt" DESC
      LIMIT ${limit} OFFSET ${skip}
    )
    SELECT
      paged.*,
      COALESCE(so_agg.data, '[]'::json) AS "sellerOrders",
      COALESCE(oi_agg.data, '[]'::json) AS "orderItems",
      COALESCE(osh_agg.data, '[]'::json) AS "orderStatusHistories"
    FROM paged
    LEFT JOIN LATERAL (
      SELECT json_agg(
        json_build_object(
          'id', so."id",
          'orderId', so."orderId",
          'sellerId', so."sellerId",
          'status', so."status"::text,
          'totalAmount', so."totalAmount",
          'createdAt', so."createdAt",
          'updatedAt', so."updatedAt",
          'shipment', CASE WHEN sh."id" IS NULL THEN NULL ELSE row_to_json(sh.*) END
        )
        ORDER BY so."createdAt" ASC
      ) AS data
      FROM "seller_orders" so
      LEFT JOIN "shipments" sh ON sh."sellerOrderId" = so."id"
      WHERE so."orderId" = paged."id"
    ) so_agg ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(oi.* ORDER BY oi."createdAt" ASC) AS data
      FROM "order_items" oi
      WHERE oi."orderId" = paged."id"
    ) oi_agg ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(osh.* ORDER BY osh."createdAt" DESC) AS data
      FROM "order_status_history" osh
      WHERE osh."orderId" = paged."id"
    ) osh_agg ON true
    ORDER BY paged."createdAt" DESC
  `;

  const total = rows.length > 0 ? Number(rows[0]._total) : 0;
  const orders = rows.map(({ _total, ...order }) => order);

  return {
    orders,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

// Customer-inte own order details maathram
async function getCustomerOrderById(user, orderId) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      userId: user.id,
    },
    include: {
      sellerOrders: {
        include: {
          items: true,
          shipment: true,
          statusHistory: {
            orderBy: { createdAt: "desc" },
          },
        },
      },
      orderItems: true,
      orderStatusHistories: {
        orderBy: { createdAt: "desc" },
      },
      payments: {
        select: {
          id: true,
          method: true,
          status: true,
          amount: true,
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!order) {
    throw ApiError.notFound("Order not found");
  }

  return order;
}

async function getCustomerOrderTracking(user, orderId) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      userId: user.id,
    },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      createdAt: true,

      sellerOrders: {
        select: {
          id: true,
          status: true,

          shipment: {
            select: {
              id: true,
              carrierName: true,
              trackingNumber: true,
              trackingUrl: true,
              status: true,
              shippedAt: true,
              estimatedDeliveryAt: true,
              createdAt: true,
              updatedAt: true,

              events: {
                orderBy: {
                  createdAt: "asc",
                },
                select: {
                  id: true,
                  status: true,
                  description: true,
                  source: true,
                  createdAt: true,
                },
              },
            },
          },

          statusHistory: {
            orderBy: {
              createdAt: "desc",
            },
          },
        },
      },

      orderStatusHistories: {
        orderBy: {
          createdAt: "desc",
        },
      },
    },
  });

  if (!order) {
    throw ApiError.notFound("Order not found");
  }

  return order;
}

async function createOrder(user, body = {}, idempotencyKey) {
  if (
    typeof idempotencyKey !== "string" ||
    !idempotencyKey.trim()
  ) {
    throw ApiError.badRequest("Idempotency-Key header is required");
  }

  const normalizedIdempotencyKey = idempotencyKey.trim();

  if (normalizedIdempotencyKey.length > 100) {
    throw ApiError.badRequest(
      "Idempotency-Key must not exceed 100 characters"
    );
  }

  const existingOrder = await prisma.order.findFirst({
    where: {
      userId: user.id,
      idempotencyKey: normalizedIdempotencyKey,
    },
    include: {
      sellerOrders: { include: { items: true, shipment: true } },
      orderItems: true,
    },
  });

  if (existingOrder) return existingOrder;

  try {
    const createdOrder = await prisma.$transaction(
      async (tx) => {
        // Fetch cart + items + variant + product + inventory in a single query.
        const cartRows = await tx.$queryRaw`
          SELECT
            c."id" AS "cartId",
            ci."id" AS "cartItemId",
            ci."variantId" AS "variantId",
            ci."quantity" AS "quantity",
            pv."name" AS "variantName",
            pv."sku" AS "sku",
            pv."attributes" AS "attributes",
            pv."price" AS "price",
            pv."isActive" AS "variantIsActive",
            p."name" AS "productName",
            p."sellerId" AS "sellerId",
            p."status"::text AS "productStatus",
            inv."quantityAvailable" AS "quantityAvailable",
            inv."quantityReserved" AS "quantityReserved"
          FROM "carts" c
          LEFT JOIN "cart_items" ci ON ci."cartId" = c."id"
          LEFT JOIN "product_variants" pv ON pv."id" = ci."variantId"
          LEFT JOIN "products" p ON p."id" = pv."productId"
          LEFT JOIN "inventory" inv ON inv."variantId" = pv."id"
          WHERE c."userId" = ${user.id}
        `;

        if (!cartRows || cartRows.length === 0 || cartRows[0].cartItemId === null) {
          throw ApiError.badRequest("Cart is empty");
        }

        const cartId = cartRows[0].cartId;

        const address = body.addressId
          ? await tx.address.findFirst({
              where: { id: body.addressId, userId: user.id },
            })
          : await tx.address.findFirst({
              where: { userId: user.id, isDefault: true },
            });

        if (!address) {
          throw ApiError.badRequest("Valid delivery address not found");
        }

        const sellerGroups = new Map();
        let grandTotal = new Prisma.Decimal(0);
        const flatItems = [];

        for (const row of cartRows) {
          const quantity = Number(row.quantity);

          if (
            !row.variantIsActive ||
            row.productStatus !== "ACTIVE" ||
            row.quantityAvailable === null ||
            row.quantityAvailable === undefined
          ) {
            throw ApiError.conflict(
              `Product is unavailable: ${row.productName}`
            );
          }

          const available =
            Number(row.quantityAvailable) - Number(row.quantityReserved ?? 0);

          if (available < quantity) {
            throw ApiError.conflict(
              `Insufficient stock for ${row.productName}`
            );
          }

          const unitPrice = new Prisma.Decimal(row.price.toString());
          const subtotal = unitPrice.mul(quantity);

          grandTotal = grandTotal.plus(subtotal);

          const sellerId = row.sellerId;

          if (!sellerGroups.has(sellerId)) {
            sellerGroups.set(sellerId, {
              totalAmount: new Prisma.Decimal(0),
              items: [],
            });
          }

          const group = sellerGroups.get(sellerId);
          group.totalAmount = group.totalAmount.plus(subtotal);

          const lineItem = {
            variantId: row.variantId,
            productName: row.productName,
            variantName: row.variantName,
            variantAttributes: row.attributes ?? null,
            sku: row.sku,
            unitPrice,
            quantity,
            subtotal,
          };
          group.items.push(lineItem);
          flatItems.push(lineItem);
        }

        let orderTotal = grandTotal;
        let resellingData = {};
        let resellerId = null;

        if (body.isReselling) {
          let reseller = await tx.resellerProfile.findUnique({
            where: { userId: user.id },
            select: { id: true, status: true },
          });
          if (!reseller) {
            // Decision: separate registration illa, athukondu automatic aayi undaakkunnu.
            reseller = await tx.resellerProfile.create({
              data: {
                userId: user.id,
                displayName: user.name || user.email?.split("@")[0] || "Reseller",
                status: "APPROVED",
              },
              select: { id: true, status: true },
            });
          }
          if (reseller.status !== "APPROVED") {
            throw ApiError.forbidden("Your reseller account cannot place reselling orders");
          }

          const priced = priceReselling(flatItems, body.resellerMargin);
          flatItems.forEach((item) => {
            item.resellerMargin = priced.margin; // per unit
          });

          resellerId = reseller.id;
          orderTotal = priced.customerTotal;
          resellingData = {
            resellerId: reseller.id,
            shippingCharge: priced.shippingCharge,
            resellerMarginTotal: priced.marginTotal,
          };
        }

        const order = await tx.order.create({
          data: {
            orderNumber: generateOrderNumber(),
            userId: user.id,
            idempotencyKey: normalizedIdempotencyKey,
            status: "PENDING_PAYMENT",
            totalAmount: orderTotal,
            currency: "INR",
            ...resellingData,

            deliveryName: address.recipientName,
            deliveryPhone: address.phone,
            deliveryAddressLine1: address.addressLine1,
            deliveryAddressLine2: address.addressLine2,
            deliveryCity: address.city,
            deliveryState: address.state,
            deliveryPostalCode: address.postalCode,
            deliveryCountry: address.country,
          },
        });

        // Batch-create all sellerOrders in one query.
        const sellerGroupEntries = [...sellerGroups.entries()];
        const createdSellerOrders = await tx.sellerOrder.createManyAndReturn({
          data: sellerGroupEntries.map(([sellerId, group]) => ({
            orderId: order.id,
            sellerId,
            status: "PENDING_PAYMENT",
            totalAmount: group.totalAmount,
          })),
        });

        const sellerOrderBySeller = new Map(
          createdSellerOrders.map((so) => [so.sellerId, so])
        );

        // Batch-create all orderItems in one query.
        const orderItemsPayload = [];
        for (const [sellerId, group] of sellerGroupEntries) {
          const so = sellerOrderBySeller.get(sellerId);
          for (const item of group.items) {
            orderItemsPayload.push({
              orderId: order.id,
              sellerOrderId: so.id,
              ...item,
            });
          }
        }

        const createdOrderItems = await tx.orderItem.createManyAndReturn({
          data: orderItemsPayload,
        });

        // Batch-create reseller earnings and ledger events if reselling.
        if (resellerId) {
          const earningRows = createdOrderItems
            .map((oi) => {
              const margin = new Prisma.Decimal(oi.resellerMargin?.toString() || "0");
              const earningAmount = margin.mul(oi.quantity);
              return earningAmount.gt(0)
                ? {
                    resellerId,
                    orderId: order.id,
                    orderItemId: oi.id,
                    quantity: oi.quantity,
                    amount: earningAmount,
                    status: "PENDING",
                  }
                : null;
            })
            .filter(Boolean);

          if (earningRows.length > 0) {
            const createdEarnings = await tx.resellerEarning.createManyAndReturn({
              data: earningRows,
            });
            await tx.resellerEarningEvent.createMany({
              data: createdEarnings.map((e) => ({
                earningId: e.id,
                type: "ACCRUED",
                amountDelta: e.amount,
                reason: "Reseller order placed",
                actorId: user.id,
              })),
            });
          }
        }

        // Batch-create all status history entries (seller orders + parent order) in one query.
        const statusHistoryRows = [
          ...createdSellerOrders.map((so) => ({
            orderId: order.id,
            sellerOrderId: so.id,
            oldStatus: null,
            newStatus: "PENDING_PAYMENT",
            changedBy: user.id,
            note: "Order created",
          })),
          {
            orderId: order.id,
            oldStatus: null,
            newStatus: "PENDING_PAYMENT",
            changedBy: user.id,
            note: "Order created",
          },
        ];
        await tx.orderStatusHistory.createMany({ data: statusHistoryRows });

        // Reserve inventory for all items in a single SQL statement.
        if (cartRows.length === 1) {
          const qty = Number(cartRows[0].quantity);
          const reserved = await tx.$executeRaw`
            UPDATE "inventory"
            SET "quantityReserved" = "quantityReserved" + ${qty},
                "updatedAt" = NOW()
            WHERE "variantId" = ${cartRows[0].variantId}
              AND ("quantityAvailable" - "quantityReserved") >= ${qty}
          `;
          if (reserved !== 1) {
            throw ApiError.conflict(
              `Stock changed while placing order for ${cartRows[0].productName}`
            );
          }
        } else {
          const values = Prisma.join(
            cartRows.map(
              (r) => Prisma.sql`(${r.variantId}, ${Number(r.quantity)}::int)`
            )
          );
          const reserved = await tx.$executeRaw`
            UPDATE "inventory" AS inv
            SET "quantityReserved" = inv."quantityReserved" + v."qty",
                "updatedAt" = NOW()
            FROM (VALUES ${values}) AS v("variantId", "qty")
            WHERE inv."variantId" = v."variantId"
              AND (inv."quantityAvailable" - inv."quantityReserved") >= v."qty"
          `;
          if (reserved !== cartRows.length) {
            throw ApiError.conflict(
              "Stock changed while placing order for one or more items"
            );
          }
        }

        await tx.cartItem.deleteMany({
          where: { cartId },
        });

        // Assemble order shape in memory instead of running 6 extra SELECT queries.
        const itemsBySellerOrder = new Map();
        for (const oi of createdOrderItems) {
          if (!itemsBySellerOrder.has(oi.sellerOrderId)) {
            itemsBySellerOrder.set(oi.sellerOrderId, []);
          }
          itemsBySellerOrder.get(oi.sellerOrderId).push(oi);
        }

        return {
          ...order,
          _isNew: true,
          sellerOrders: createdSellerOrders.map((so) => ({
            ...so,
            items: itemsBySellerOrder.get(so.id) || [],
            shipment: null,
          })),
          orderItems: createdOrderItems,
          orderStatusHistories: statusHistoryRows,
        };
      },
      {
        maxWait: 10000,
        timeout: 20000,
      }
    );

    // Send notifications asynchronously so checkout returns immediately.
    notifyOrderPlaced(createdOrder).catch((err) => {
      console.error("[notifications] Order placed notification failed:", err?.message);
    });

    return createdOrder;
  } catch (error) {
    if (error.code === "P2002") {
      const duplicate = await prisma.order.findFirst({
        where: {
          userId: user.id,
          idempotencyKey: normalizedIdempotencyKey,
        },
        include: {
          sellerOrders: { include: { items: true, shipment: true } },
          orderItems: true,
        },
      });

      if (duplicate) return duplicate;
    }

    throw error;
  }
}

// Admin: list ALL customer orders with pagination, status filter and search.
async function adminListOrders({ page = 1, limit = 10, status, search }) {
  const skip = (page - 1) * limit;

  const where = {};
  if (status) where.status = status;

  if (search) {
    const matchedUsers = await prisma.user.findMany({
      where: {
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { email: { contains: search, mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });

    where.OR = [
      { orderNumber: { contains: search, mode: "insensitive" } },
      { userId: { in: matchedUsers.map((u) => u.id) } },
    ];
  }

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      select: {
        id: true,
        orderNumber: true,
        userId: true,
        status: true,
        totalAmount: true,
        currency: true,
        createdAt: true,
        updatedAt: true,
        orderItems: { select: { id: true, quantity: true } },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.order.count({ where }),
  ]);

  const userIds = [...new Set(orders.map((o) => o.userId))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true, email: true },
  });
  const userMap = new Map(users.map((u) => [u.id, u]));

  return {
    orders: orders.map((o) => ({
      ...o,
      customer: userMap.get(o.userId) || null,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function cancelCustomerOrder(user, orderId, body) {
  const cancelledOrder = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({
      where: {
        id: orderId,
        userId: user.id,
      },
      include: {
        sellerOrders: true,
        orderItems: true,
      },
    });

    if (!order) {
      throw ApiError.notFound("Order not found");
    }

    if (!canTransitionOrderStatus(order.status, "CANCELLED")) {
      throw ApiError.badRequest(
        `Order cannot be cancelled from ${order.status}`
      );
    }

    const activeSellerOrders = order.sellerOrders.filter(
      (sellerOrder) => sellerOrder.status !== "CANCELLED"
    );

    if (activeSellerOrders.length === 0) {
      throw ApiError.badRequest("All seller orders are already cancelled");
    }

    for (const sellerOrder of activeSellerOrders) {
      if (!canTransitionOrderStatus(sellerOrder.status, "CANCELLED")) {
        throw ApiError.badRequest(
          `Seller order cannot be cancelled from ${sellerOrder.status}`
        );
      }
    }

    const orderUpdate = await tx.order.updateMany({
      where: {
        id: order.id,
        userId: user.id,
        status: order.status,
      },
      data: {
        status: "CANCELLED",
      },
    });

    if (orderUpdate.count !== 1) {
      throw ApiError.conflict(
        "Order status changed. Please refresh and try again."
      );
    }

    for (const sellerOrder of activeSellerOrders) {
      const sellerUpdate = await tx.sellerOrder.updateMany({
        where: {
          id: sellerOrder.id,
          orderId: order.id,
          status: sellerOrder.status,
        },
        data: {
          status: "CANCELLED",
        },
      });

      if (sellerUpdate.count !== 1) {
        throw ApiError.conflict(
          "Seller order status changed. Please refresh and try again."
        );
      }
    }

    const activeSellerOrderIds = new Set(
      activeSellerOrders.map((sellerOrder) => sellerOrder.id)
    );

    const activeOrderItems = order.orderItems.filter((item) =>
      activeSellerOrderIds.has(item.sellerOrderId)
    );

    await releaseReservedStock(tx, activeOrderItems);

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        oldStatus: order.status,
        newStatus: "CANCELLED",
        changedBy: user.id,
        note: body.reason,
      },
    });

    for (const sellerOrder of activeSellerOrders) {
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          sellerOrderId: sellerOrder.id,
          oldStatus: sellerOrder.status,
          newStatus: "CANCELLED",
          changedBy: user.id,
          note: body.reason,
        },
      });
    }

    const updatedOrder = await tx.order.findUnique({
      where: { id: order.id },
      include: {
        sellerOrders: {
          include: {
            items: true,
            shipment: true,
          },
        },
        orderItems: true,
        orderStatusHistories: {
          orderBy: { createdAt: "desc" },
        },
      },
    });

    return updatedOrder;
  }, STATUS_TRANSACTION_OPTIONS);

  // Send cancellation notifications after the DB transaction succeeds.
  await notifyOrderCancelled(cancelledOrder);

  return cancelledOrder;
}

async function getCustomerOrderInvoice(user, orderId) {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      userId: user.id,
    },
    include: {
      user: {
        select: { name: true, email: true },
      },
      sellerOrders: {
        include: {
          seller: {
            select: {
              shopName: true,
              gstNumber: true,
              addressLine1: true,
              addressLine2: true,
              city: true,
              state: true,
              postalCode: true,
              country: true,
            },
          },
          items: true,
          shipment: {
            select: {
              carrierName: true,
              trackingNumber: true,
              trackingUrl: true,
              shippedAt: true,
              estimatedDeliveryAt: true,
              status: true,
            },
          },
        },
      },
      orderItems: true,
      payments: {
        where: { status: "CAPTURED" },
        orderBy: { capturedAt: "desc" },
        take: 1,
        select: {
          id: true,
          gatewayPaymentId: true,
          amount: true,
          currency: true,
          status: true,
          method: true,
          capturedAt: true,
        },
      },
    },
  });

  if (!order) {
    throw ApiError.notFound("Order not found");
  }

  // Build a clean invoice payload
  const subtotal = order.orderItems.reduce(
    (sum, i) => sum + Number(i.subtotal),
    0
  );

  const invoice = {
    invoiceNumber: `INV-${order.orderNumber}`,
    orderNumber: order.orderNumber,
    orderId: order.id,
    orderDate: order.createdAt,
    status: order.status,
    currency: order.currency,

    // Customer / billing info
    customer: {
      name: order.user?.name || order.deliveryName,
      email: order.user?.email || null,
    },

    // Delivery address (also acts as billing address)
    deliveryAddress: {
      name: order.deliveryName,
      phone: order.deliveryPhone,
      line1: order.deliveryAddressLine1,
      line2: order.deliveryAddressLine2 || null,
      city: order.deliveryCity,
      state: order.deliveryState,
      postalCode: order.deliveryPostalCode,
      country: order.deliveryCountry,
    },

    // All line items
    items: order.orderItems.map((i) => ({
      id: i.id,
      productName: i.productName,
      variantName: i.variantName || null,
      sku: i.sku,
      unitPrice: Number(i.unitPrice),
      quantity: i.quantity,
      subtotal: Number(i.subtotal),
    })),

    // Sellers involved
    sellers: order.sellerOrders.map((so) => ({
      sellerOrderId: so.id,
      status: so.status,
      shopName: so.seller?.shopName || "Seller",
      gstNumber: so.seller?.gstNumber || null,
      address: so.seller?.city
        ? [
            so.seller.addressLine1,
            so.seller.addressLine2,
            so.seller.city,
            so.seller.state,
            so.seller.postalCode,
            so.seller.country,
          ]
            .filter(Boolean)
            .join(", ")
        : null,
      shipment: so.shipment
        ? {
            carrier: so.shipment.carrierName,
            trackingNumber: so.shipment.trackingNumber,
            trackingUrl: so.shipment.trackingUrl || null,
            shippedAt: so.shipment.shippedAt || null,
            estimatedDeliveryAt: so.shipment.estimatedDeliveryAt || null,
            status: so.shipment.status,
          }
        : null,
      items: so.items.map((i) => ({
        productName: i.productName,
        variantName: i.variantName || null,
        sku: i.sku,
        unitPrice: Number(i.unitPrice),
        quantity: i.quantity,
        subtotal: Number(i.subtotal),
      })),
    })),

    // Pricing summary
    summary: {
      subtotal,
      shippingCharge: Number(order.shippingCharge),
      total: Number(order.totalAmount),
    },

    // Payment info
    payment: order.payments[0]
      ? {
          id: order.payments[0].id,
          gatewayPaymentId: order.payments[0].gatewayPaymentId || null,
          method: order.payments[0].method,
          status: order.payments[0].status,
          capturedAt: order.payments[0].capturedAt || null,
        }
      : null,
  };

  return invoice;
}

module.exports = {
  createOrder,
  listSellerOrders,
  getSellerOrderById,
  updateSellerOrderStatus,
  createSellerShipment,
  listCustomerOrders,
  getCustomerOrderById,
  getCustomerOrderTracking,
  cancelCustomerOrder,
  adminListOrders,
  getCustomerOrderInvoice,
};