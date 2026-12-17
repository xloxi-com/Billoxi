-- Isolated test numbering generations. Historical reservations and permanent
-- high-water marks stay intact. Unknown historical invoices remain protected.

ALTER TABLE "DocumentNumberHighWater"
  ADD COLUMN IF NOT EXISTS "generation" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "activeLastAllocatedSequence" INTEGER;

ALTER TABLE "DocumentNumberReservation"
  ADD COLUMN IF NOT EXISTS "generation" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "shopifyTestOrder" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "protectedFinancialHistory" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "unissued" BOOLEAN;

UPDATE "DocumentNumberHighWater"
SET "activeLastAllocatedSequence" = "lastAllocatedSequence"
WHERE "activeLastAllocatedSequence" IS NULL
  AND "generation" = 1;

CREATE TABLE IF NOT EXISTS "DocumentNumberResetEvent" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "seriesKey" TEXT NOT NULL,
  "generation" INTEGER NOT NULL,
  "previousGeneration" INTEGER NOT NULL,
  "previousLastAllocatedSequence" INTEGER,
  "startingNumber" TEXT NOT NULL,
  "nextDocumentNumber" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DocumentNumberResetEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "DocumentNumberResetEvent_shop_documentType_seriesKey_createdAt_idx"
  ON "DocumentNumberResetEvent"("shop", "documentType", "seriesKey", "createdAt");
