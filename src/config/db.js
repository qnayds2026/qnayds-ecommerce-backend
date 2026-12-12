const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
require("dotenv").config();

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  min: 3,
  idleTimeoutMillis: 60000,
  keepAlive: true,
});

const prisma = new PrismaClient({ adapter });

async function connectDatabase() {
  try {
    await prisma.$connect();
    // Warm up min pool connections so concurrent requests avoid cold TLS handshakes.
    await Promise.all([
      prisma.$queryRaw`SELECT 1`,
      prisma.$queryRaw`SELECT 1`,
      prisma.$queryRaw`SELECT 1`,
    ]);

    console.log("✅ PostgreSQL connected successfully!");
  } catch (error) {
    console.error("❌ PostgreSQL connection failed:", error.message);
    throw error;
  }
}

module.exports = { prisma, connectDatabase };
