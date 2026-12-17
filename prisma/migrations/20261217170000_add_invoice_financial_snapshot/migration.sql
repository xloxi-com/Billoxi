-- AlterTable
ALTER TABLE "OrderInvoiceStatus" ADD COLUMN IF NOT EXISTS "financialSnapshot" JSONB;
ALTER TABLE "OrderInvoiceStatus" ADD COLUMN IF NOT EXISTS "snapshotCapturedAt" TIMESTAMP(3);
