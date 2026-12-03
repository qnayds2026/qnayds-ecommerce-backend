
require("dotenv").config();

const BASE_URL = process.env.BASE_URL || "http://localhost:5000";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const RESELLER_TOKEN = process.env.RESELLER_TOKEN;

if (!ADMIN_TOKEN || !RESELLER_TOKEN) {
  console.error("❌ ADMIN_TOKEN and RESELLER_TOKEN are required.");
  process.exit(1);
}

async function api(method, path, token, body) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      `${method} ${path} failed (${response.status}): ${JSON.stringify(data)}`
    );
  }

  return data;
}

function check(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`✅ PASS: ${message}`);
}

async function runTests() {
  console.log("\n===== BANK ACCOUNT FINAL COMBINED TEST =====\n");

  // 1. Create first PENDING account
  const accountNumber1 = String(Date.now()).slice(-12);

  const created1 = await api(
    "POST",
    "/api/v1/reseller/bank-accounts",
    RESELLER_TOKEN,
    {
      accountHolderName: "Terminal Test Verify",
      accountNumber: accountNumber1,
      ifsc: "SBIN0001234",
      bankName: "State Bank of India",
    }
  );

  const verifyId = created1.data.id;

  check(
    created1.success && created1.data.verificationStatus === "PENDING",
    "Create PENDING bank account"
  );

  // 2. Admin list - PENDING account
  const pendingList = await api(
    "GET",
    "/api/v1/admin/reseller-bank-accounts?status=PENDING&page=1&limit=50",
    ADMIN_TOKEN
  );

  check(
    pendingList.data.bankAccounts.some((a) => a.id === verifyId),
    "Admin list contains new PENDING account"
  );

  // 3. Admin verifies account
  const verified = await api(
    "PATCH",
    `/api/v1/admin/reseller-bank-accounts/${verifyId}/verify`,
    ADMIN_TOKEN,
    { status: "VERIFIED" }
  );

  check(
    verified.data.verificationStatus === "VERIFIED",
    "Admin verifies bank account"
  );

  // 4. Check VERIFIED account in admin list
  const verifiedList = await api(
    "GET",
    "/api/v1/admin/reseller-bank-accounts?status=VERIFIED&page=1&limit=50",
    ADMIN_TOKEN
  );

  check(
    verifiedList.data.bankAccounts.some((a) => a.id === verifyId),
    "Admin list contains VERIFIED account"
  );

  // 5. Create second PENDING account
  const accountNumber2 = String(Date.now() + 1).slice(-12);

  const created2 = await api(
    "POST",
    "/api/v1/reseller/bank-accounts",
    RESELLER_TOKEN,
    {
      accountHolderName: "Terminal Test Reject",
      accountNumber: accountNumber2,
      ifsc: "HDFC0001234",
      bankName: "HDFC Bank",
    }
  );

  const rejectId = created2.data.id;

  check(
    created2.success && created2.data.verificationStatus === "PENDING",
    "Create second PENDING bank account"
  );

  // 6. Admin rejects second account
  const rejected = await api(
    "PATCH",
    `/api/v1/admin/reseller-bank-accounts/${rejectId}/verify`,
    ADMIN_TOKEN,
    {
      status: "REJECTED",
      rejectionReason: "Terminal combined test rejection",
    }
  );

  check(
    rejected.data.verificationStatus === "REJECTED" &&
      rejected.data.rejectionReason === "Terminal combined test rejection",
    "Admin rejects second bank account"
  );

  // 7. Check REJECTED account in admin list
  const rejectedList = await api(
    "GET",
    "/api/v1/admin/reseller-bank-accounts?status=REJECTED&page=1&limit=50",
    ADMIN_TOKEN
  );

  check(
    rejectedList.data.bankAccounts.some((a) => a.id === rejectId),
    "Admin list contains REJECTED account"
  );

  console.log("\n🎉 ALL 7 COMBINED CHECKS PASSED!");
  console.log("Verified account ID:", verifyId);
  console.log("Rejected account ID:", rejectId);
}

runTests().catch((error) => {
  console.error("\n❌ TEST FAILED:");
  console.error(error.message);
  process.exitCode = 1;
});
