const { z } = require("zod");

const idParam = z.object({
  orderId: z.string().trim().min(1, "Order ID is required"),
});

const rejectOrderBody = z.object({
  reason: z.string().trim().min(3).max(500),
});

module.exports = { idParam, rejectOrderBody };
