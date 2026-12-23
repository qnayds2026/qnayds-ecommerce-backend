
const { z } = require("zod");
const { ORDER_STATUS_VALUES } = require("./order-status");

const idParam = z.object({
  orderId: z.string().trim().min(1, "Order ID is required"),
});

const createOrderBody = z.object({
  addressId: z.string().trim().min(1, "Invalid address ID").optional(),
});

const updateOrderStatusBody = z.object({
  status: z.enum(ORDER_STATUS_VALUES),
  note: z.string().trim().max(500).optional(),
});

const createShipmentBody = z.object({
  carrierName: z.string().trim().min(2).max(100),
  trackingNumber: z.string().trim().min(2).max(100),
  trackingUrl: z.string().url().optional(),
});

const cancelOrderBody = z.object({
  reason: z.string().trim().min(3).max(500),
});

const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

const dateOnlyString = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }, "Enter a valid calendar date");

const sellerListOrdersQuery = paginationQuery
  .extend({
    status: z.enum(ORDER_STATUS_VALUES).optional(),
    fromDate: dateOnlyString.optional(),
    toDate: dateOnlyString.optional(),
  })
  .refine(
    (data) => !(data.fromDate && data.toDate && data.fromDate > data.toDate),
    {
      message: "fromDate cannot be after toDate",
      path: ["fromDate"],
    }
  );

// Query for GET /orders/admin/all (ADMIN only).
// Example: /orders/admin/all?page=1&limit=10&status=SHIPPED&search=QO-
const adminListOrdersQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  status: z.enum(ORDER_STATUS_VALUES).optional(),
  search: z.string().trim().max(100).optional(),
});

module.exports = {
  idParam,
  createOrderBody,
  updateOrderStatusBody,
  createShipmentBody,
  cancelOrderBody,
  paginationQuery,
  sellerListOrdersQuery,
  adminListOrdersQuery,

};
