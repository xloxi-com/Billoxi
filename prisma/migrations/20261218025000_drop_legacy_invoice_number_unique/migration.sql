-- Ensure live and test documents may share a display number with distinct IDs.
ALTER TABLE "OrderInvoiceStatus"
  DROP CONSTRAINT IF EXISTS "OrderInvoiceStatus_shop_documentNumber_key";
DROP INDEX IF EXISTS "OrderInvoiceStatus_shop_documentNumber_key";

CREATE UNIQUE INDEX IF NOT EXISTS "OrderInvoiceStatus_shop_documentNumber_numberingScope_key"
  ON "OrderInvoiceStatus"("shop", "documentNumber", "numberingScope");
