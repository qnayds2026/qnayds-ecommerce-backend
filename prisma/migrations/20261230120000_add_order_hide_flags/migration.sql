ALTER TABLE "orders" ADD COLUMN "hiddenByAdminAt" TIMESTAMP(3); 
ALTER TABLE "seller_orders" ADD COLUMN "hiddenBySellerAt" TIMESTAMP(3); 
