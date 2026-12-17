-- Claimed uniqueness is per numbering scope so sealed live INV-000001 and
-- isolated test INV-000001 can both remain claimed without colliding.

DROP INDEX IF EXISTS "DocumentNumberReservation_claimed_documentNumber_key";
DROP INDEX IF EXISTS "DocumentNumberReservation_claimed_sequence_key";
DROP INDEX IF EXISTS "DocumentNumberReservation_claimed_documentNumber_scope_key";
DROP INDEX IF EXISTS "DocumentNumberReservation_claimed_sequence_scope_key";

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_claimed_documentNumber_scope_key"
  ON "DocumentNumberReservation"("shop", "documentType", "documentNumber", "numberingScope")
  WHERE "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released');

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_claimed_sequence_scope_key"
  ON "DocumentNumberReservation"("shop", "documentType", "seriesKey", "sequence", "numberingScope")
  WHERE "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released');

-- OrderInvoiceStatus: drop legacy unique on (shop, documentNumber) if it remains
-- as an index (DROP CONSTRAINT alone may not remove UNIQUE INDEX forms).
ALTER TABLE "OrderInvoiceStatus"
  DROP CONSTRAINT IF EXISTS "OrderInvoiceStatus_shop_documentNumber_key";
DROP INDEX IF EXISTS "OrderInvoiceStatus_shop_documentNumber_key";

CREATE UNIQUE INDEX IF NOT EXISTS "OrderInvoiceStatus_shop_documentNumber_numberingScope_key"
  ON "OrderInvoiceStatus"("shop", "documentNumber", "numberingScope");
