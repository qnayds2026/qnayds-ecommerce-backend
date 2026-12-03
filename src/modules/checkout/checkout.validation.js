const { z } = require("zod");

const marginField = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Margin must be a non-negative amount with up to 2 decimals");

// Totals, prices and items are always calculated on the server.
// The client sends the address, payment method and (optionally) the reselling margin.
const checkoutBody = z
  .object({
    addressId: z.string({ required_error: "addressId is required" }).trim().min(1, "addressId is required"),
    paymentMethod: z.enum(["ONLINE", "COD"]).default("ONLINE"),
    isReselling: z.boolean().default(false),
    resellerMargin: marginField.optional(),
  })
  .strict()
  .refine((v) => !v.isReselling || v.resellerMargin !== undefined, {
    message: "resellerMargin is required when reselling",
    path: ["resellerMargin"],
  })
  .refine((v) => v.isReselling || v.resellerMargin === undefined, {
    message: "resellerMargin is only allowed when reselling",
    path: ["resellerMargin"],
  });

const quoteBody = z
  .object({
    resellerMargin: marginField.optional(),
  })
  .strict();

module.exports = { checkoutBody, quoteBody };