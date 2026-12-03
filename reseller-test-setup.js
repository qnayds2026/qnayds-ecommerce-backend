const { prisma } = require("./src/config/db");

const TEST_EMAIL = "testcustomer1@example.com";
const [, , cmd, productId] = process.argv;

async function getProfile() {
  const user = await prisma.user.findUnique({
    where: { email: TEST_EMAIL },
    select: { id: true },
  });
  if (!user) return null;
  return prisma.resellerProfile.findUnique({
    where: { userId: user.id },
    select: { id: true, status: true },
  });
}

async function main() {
  const profile = await getProfile();
  if (!profile) {
    console.log("No reseller profile for the test user. Create it in Postman first (POST /api/v1/reseller/profile).");
    return;
  }

  if (cmd === "up" && productId) {
    await prisma.resellerProfile.update({
      where: { id: profile.id },
      data: { status: "APPROVED" },
    });
    await prisma.product.update({
      where: { id: productId },
      data: { isResellable: true },
    });
    console.log("Test reseller APPROVED, product isResellable = true");
    return;
  }

  if (cmd === "down" && productId) {
    await prisma.resellerProfile.update({
      where: { id: profile.id },
      data: { status: "PENDING" },
    });
    await prisma.product.update({
      where: { id: productId },
      data: { isResellable: false },
    });
    try {
      const shares = await prisma.resellerProductShare.deleteMany({
        where: { resellerId: profile.id },
      });
      console.log("Deleted shares:", shares.count);
    } catch (e) {
      console.log("Shares kept (used by an order).");
    }
    console.log("Reseller PENDING | product isResellable = false");
    return;
  }

  console.log("Usage: node reseller-test-setup.js up <productId> | down <productId>");
}

main()
  .catch((e) => console.error(e.message))
  .finally(() => process.exit(0));