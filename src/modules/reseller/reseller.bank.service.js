
const crypto = require("crypto");
const { prisma } = require("../../config/db");
const ApiError = require("../../utils/ApiError");
const resellerService = require("./reseller.service");

// BANK_ACCOUNT_ENCRYPTION_KEY must be a 64-character hexadecimal key.
function getEncryptionKey() {
  const value = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;

  if (!value || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error(
      "BANK_ACCOUNT_ENCRYPTION_KEY must be a 64-character hex key"
    );
  }

  return Buffer.from(value, "hex");
}

function encryptAccountNumber(accountNumber) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    iv
  );

  const encrypted = Buffer.concat([
    cipher.update(accountNumber, "utf8"),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString("hex"),
    authTag.toString("hex"),
    encrypted.toString("hex"),
  ].join(":");
}

function safeBankAccount(account) {
  return {
    id: account.id,
    accountHolderName: account.accountHolderName,
    accountLast4: account.accountLast4,
    ifsc: account.ifsc,
    bankName: account.bankName,
    upiId: account.upiId,
    verificationStatus: account.verificationStatus,
    verifiedAt: account.verifiedAt,
    rejectionReason: account.rejectionReason,
    isPrimary: account.isPrimary,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

async function getReseller(user) {
  return resellerService.getApprovedReseller(user);
}

async function createBankAccount(user, body) {
  const reseller = await getReseller(user);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.resellerBankAccount.findFirst({
      where: { resellerId: reseller.id },
      select: { id: true },
    });

    const account = await tx.resellerBankAccount.create({
      data: {
        resellerId: reseller.id,
        accountHolderName: body.accountHolderName,
        accountNumberEncrypted: encryptAccountNumber(body.accountNumber),
        accountLast4: body.accountNumber.slice(-4),
        ifsc: body.ifsc,
        bankName: body.bankName || null,
        upiId: body.upiId || null,
        isPrimary: !existing,
      },
    });

    return safeBankAccount(account);
  }, { isolationLevel: "Serializable" });
}

async function listBankAccounts(user) {
  const reseller = await getReseller(user);

  const accounts = await prisma.resellerBankAccount.findMany({
    where: { resellerId: reseller.id },
    orderBy: { createdAt: "desc" },
  });

  return accounts.map(safeBankAccount);
}

async function getBankAccount(user, id) {
  const reseller = await getReseller(user);

  const account = await prisma.resellerBankAccount.findFirst({
    where: {
      id,
      resellerId: reseller.id,
    },
  });

  if (!account) {
    throw ApiError.badRequest("Bank account not found");
  }

  return safeBankAccount(account);
}

async function updateBankAccount(user, id, body) {
  const reseller = await getReseller(user);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.resellerBankAccount.findFirst({
      where: {
        id,
        resellerId: reseller.id,
      },
    });

    if (!existing) {
      throw ApiError.badRequest("Bank account not found");
    }

    const data = {};

    if (body.accountHolderName !== undefined) {
      data.accountHolderName = body.accountHolderName;
    }

    if (body.ifsc !== undefined) {
      data.ifsc = body.ifsc;
    }

    if (body.bankName !== undefined) {
      data.bankName = body.bankName;
    }

    if (body.upiId !== undefined) {
      data.upiId = body.upiId;
    }

    if (body.accountNumber !== undefined) {
      data.accountNumberEncrypted = encryptAccountNumber(
        body.accountNumber
      );
      data.accountLast4 = body.accountNumber.slice(-4);
    }

    // Any bank detail change requires verification again.
    data.verificationStatus = "PENDING";
    data.verifiedAt = null;
    data.verifiedById = null;
    data.rejectionReason = null;

    const updated = await tx.resellerBankAccount.update({
      where: { id },
      data,
    });

    return safeBankAccount(updated);
  });
}

async function setPrimaryBankAccount(user, id) {
  const reseller = await getReseller(user);

  return prisma.$transaction(async (tx) => {
    const account = await tx.resellerBankAccount.findFirst({
      where: {
        id,
        resellerId: reseller.id,
      },
    });

    if (!account) {
      throw ApiError.badRequest("Bank account not found");
    }

    if (account.verificationStatus !== "VERIFIED") {
      throw ApiError.badRequest(
        "Only a verified bank account can be set as primary"
      );
    }

    await tx.resellerBankAccount.updateMany({
      where: { resellerId: reseller.id },
      data: { isPrimary: false },
    });

    const updated = await tx.resellerBankAccount.update({
      where: { id },
      data: { isPrimary: true },
    });

    return safeBankAccount(updated);
  }, { isolationLevel: "Serializable" });
}

async function deleteBankAccount(user, id) {
  const reseller = await getReseller(user);

  return prisma.$transaction(async (tx) => {
    const account = await tx.resellerBankAccount.findFirst({
      where: {
        id,
        resellerId: reseller.id,
      },
      include: {
        _count: {
          select: { settlements: true },
        },
      },
    });

    if (!account) {
      throw ApiError.badRequest("Bank account not found");
    }

    if (account._count.settlements > 0) {
      throw ApiError.badRequest(
        "This bank account is linked to settlement history and cannot be deleted"
      );
    }

    await tx.resellerBankAccount.delete({
      where: { id },
    });

    if (account.isPrimary) {
      const replacement = await tx.resellerBankAccount.findFirst({
        where: {
          resellerId: reseller.id,
          verificationStatus: "VERIFIED",
        },
        orderBy: { createdAt: "asc" },
      });

      if (replacement) {
        await tx.resellerBankAccount.update({
          where: { id: replacement.id },
          data: { isPrimary: true },
        });
      }
    }

    return { message: "Bank account deleted successfully" };
  }, { isolationLevel: "Serializable" });
}

module.exports = {
  createBankAccount,
  listBankAccounts,
  getBankAccount,
  updateBankAccount,
  setPrimaryBankAccount,
  deleteBankAccount,
};
