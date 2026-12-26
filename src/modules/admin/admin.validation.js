
const { z } = require("zod");
const { ORDER_STATUS_VALUES } = require("../orders/order-status");

const listCustomersQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().trim().max(100).optional(),
  fromDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
  toDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
});

const dashboardQuery = z
  .object({
    startDate: z.string().datetime({ offset: true }).optional(),
    endDate: z.string().datetime({ offset: true }).optional(),
  })
  .refine(
    (data) =>
      !data.startDate ||
      !data.endDate ||
      new Date(data.startDate) <= new Date(data.endDate),
    {
      message: "startDate must be before or equal to endDate",
      path: ["endDate"],
    }
  );

const listAdminProductsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(["DRAFT", "ACTIVE", "REJECTED", "ARCHIVED"]).optional(),
  categoryId: z.string().min(1).optional(),
  sellerId: z.string().min(1).optional(),
  search: z.string().trim().max(100).optional(),
  fromDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
  toDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
});

const updateProductStatusBody = z.object({
  status: z.enum(["ACTIVE", "REJECTED", "ARCHIVED", "DRAFT"]),
  reason: z.string().trim().max(500).optional(),
});

const updateCustomerStatusBody = z
  .object({
    status: z.enum(["ACTIVE", "BLOCKED"]),
    reason: z.string().trim().max(500).optional(),
  })
  .refine(
    (data) => data.status !== "BLOCKED" || Boolean(data.reason),
    {
      message: "Reason is required to block a customer",
      path: ["reason"],
    }
  );

const listAdminOrdersQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    search: z.string().trim().max(100).optional(),
    status: z.enum(ORDER_STATUS_VALUES).optional(),
    customerId: z.string().trim().min(1).optional(),
    sellerId: z.string().trim().min(1).optional(),
    startDate: z.coerce.date().optional(),
    endDate: z.coerce.date().optional(),
  })
  .refine(
    (data) =>
      !data.startDate || !data.endDate || data.startDate <= data.endDate,
    {
      message: "startDate must be before or equal to endDate",
      path: ["endDate"],
    }
  );

const listAdminShipmentsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum([
    "READY_TO_SHIP",
    "PACKED",
    "SHIPPED",
    "IN_TRANSIT",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "DELIVERY_FAILED",
    "RETURN_TO_ORIGIN",
  ]).optional(),
  search: z.string().trim().max(100).optional(),
  fromDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
  toDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
});

const adminShipmentIdParam = z.object({
  shipmentId: z.string().trim().min(1, "Shipment ID is required"),
});

const adminUpdateShipmentStatusBody = z.object({
  status: z.enum([
    "READY_TO_SHIP",
    "PACKED",
    "SHIPPED",
    "IN_TRANSIT",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "DELIVERY_FAILED",
    "RETURN_TO_ORIGIN",
  ]),
  description: z.string().trim().max(500).optional(),
});

const salesReportQuery = z
  .object({
    startDate: z.coerce.date().optional(),
    endDate: z.coerce.date().optional(),
  })
  .refine(
    (data) =>
      !data.startDate || !data.endDate || data.startDate <= data.endDate,
    {
      message: "startDate must be before or equal to endDate",
      path: ["endDate"],
    }
  );

const listResellerSettlementsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum([
    "REQUESTED",
    "APPROVED",
    "REJECTED",
    "PROCESSING",
    "PAID",
    "FAILED",
  ]).optional(),
  resellerId: z.string().trim().min(1).optional(),
});

const resellerSettlementIdParam = z.object({
  id: z.string().trim().min(1, "Settlement ID is required"),
});

const updateResellerSettlementBody = z.object({
  status: z.enum([
    "APPROVED",
    "REJECTED",
    "PROCESSING",
    "PAID",
    "FAILED",
  ]),
  paymentReference: z.string().trim().max(150).optional(),
  method: z.string().trim().max(50).optional(),
  rejectionReason: z.string().trim().max(500).optional(),
  failureReason: z.string().trim().max(500).optional(),
});

const listResellerBankAccountsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(["PENDING", "VERIFIED", "REJECTED"]).optional(),
  resellerId: z.string().trim().min(1).optional(),
});

const resellerBankAccountIdParam = z.object({
  id: z.string().trim().min(1, "Bank account ID is required"),
});

const verifyResellerBankAccountBody = z
  .object({
    status: z.enum(["VERIFIED", "REJECTED"]),
    rejectionReason: z.string().trim().max(500).optional(),
  })
  .refine(
    (data) =>
      data.status !== "REJECTED" || Boolean(data.rejectionReason),
    {
      message: "Rejection reason is required",
      path: ["rejectionReason"],
    }
  );

module.exports = {
  dashboardQuery,
  listCustomersQuery,
  listAdminProductsQuery,
  updateProductStatusBody,
  listAdminOrdersQuery,
  updateCustomerStatusBody,
  salesReportQuery,
  listAdminShipmentsQuery,
  adminShipmentIdParam,
  adminUpdateShipmentStatusBody,
  listResellerSettlementsQuery,
  resellerSettlementIdParam,
  updateResellerSettlementBody,
  listResellerBankAccountsQuery,
  resellerBankAccountIdParam,
  verifyResellerBankAccountBody,
};
