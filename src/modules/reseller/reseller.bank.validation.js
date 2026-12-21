
const { z } = require("zod");

const accountHolderName = z
  .string()
  .trim()
  .min(2, { message: "Account holder name must be at least 2 characters" })
  .max(100, { message: "Account holder name must be at most 100 characters" });

const accountNumber = z
  .string()
  .trim()
  .regex(/^\d{9,18}$/, {
    message: "Enter a valid account number",
  });

const ifsc = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, {
    message: "Enter a valid IFSC code",
  });

const bankName = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .optional();

const upiId = z
  .string()
  .trim()
  .max(100, { message: "UPI ID must be at most 100 characters" })
  .regex(/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/, {
    message: "Enter a valid UPI ID (e.g. name@upi)",
  });

const createBankAccountBody = z.strictObject({
  accountHolderName,
  accountNumber,
  ifsc,
  bankName,
  upiId: upiId.optional(),
});

const updateBankAccountBody = z
  .strictObject({
    accountHolderName: accountHolderName.optional(),
    accountNumber: accountNumber.optional(),
    ifsc: ifsc.optional(),
    bankName: bankName.nullable().optional(),
    upiId: upiId.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update",
  });

const bankAccountIdParam = z.strictObject({
  id: z.string().trim().min(1, "Bank account ID is required"),
});

module.exports = {
  createBankAccountBody,
  updateBankAccountBody,
  bankAccountIdParam,
};
