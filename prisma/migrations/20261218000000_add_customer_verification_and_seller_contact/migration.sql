-- CreateEnum
CREATE TYPE "CustomerVerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'NOT_VERIFIED');

-- AlterTable
ALTER TABLE "seller_orders" ADD COLUMN     "customerVerificationNote" TEXT,
ADD COLUMN     "customerVerificationStatus" "CustomerVerificationStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "customerVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "customerVerifiedById" TEXT;

-- AlterTable
ALTER TABLE "seller_profiles" ADD COLUMN     "contactPhone" TEXT;

-- AddForeignKey
ALTER TABLE "seller_orders" ADD CONSTRAINT "seller_orders_customerVerifiedById_fkey" FOREIGN KEY ("customerVerifiedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
