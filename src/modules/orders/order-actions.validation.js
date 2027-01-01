const { z } = require("zod");

const idParam = z.object({
  orderId: z.string().trim().min(1, "Order ID is required"),
});

const rejectOrderBody = z.object({
  reason: z.string().trim().min(3).max(500),
});

const bulkDeleteBody = z.object({
  orderIds: z.array(z.string().trim().min(1)).min(1, "Select at least one order").max(50),
});

module.exports = { idParam, rejectOrderBody, bulkDeleteBody };
