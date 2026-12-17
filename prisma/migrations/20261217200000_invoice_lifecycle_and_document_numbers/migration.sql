-- Additive invoice lifecycle and central document-number history.
-- Existing invoice rows, snapshots, numbers, and settings are preserved.

ALTER TABLE "OrderInvoiceStatus"
  ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "replacesInvoiceId" TEXT,
  ADD COLUMN IF NOT EXISTS "correctionReason" TEXT,
  ADD COLUMN IF NOT EXISTS "lifecycleStatus" TEXT NOT NULL DEFAULT 'issued',
  ADD COLUMN IF NOT EXISTS "seriesKey" TEXT;

ALTER TABLE "OrderCreditNoteStatus"
  ADD COLUMN IF NOT EXISTS "invoiceId" TEXT;

UPDATE "OrderInvoiceStatus"
SET "lifecycleStatus" = CASE
  WHEN "voidedAt" IS NOT NULL THEN 'voided'
  ELSE 'issued'
END
WHERE "lifecycleStatus" IS NULL OR "lifecycleStatus" = 'issued';

UPDATE "OrderCreditNoteStatus" AS credit
SET "invoiceId" = invoice.id
FROM "OrderInvoiceStatus" AS invoice
WHERE credit.shop = invoice.shop
  AND credit."orderGid" = invoice."orderGid"
  AND credit."invoiceId" IS NULL;

DROP INDEX IF EXISTS "OrderInvoiceStatus_shop_orderGid_key";
DROP INDEX IF EXISTS "OrderInvoiceStatus_shop_sequence_key";
DROP INDEX IF EXISTS "OrderCreditNoteStatus_shop_orderGid_key";

CREATE INDEX IF NOT EXISTS "OrderInvoiceStatus_shop_orderGid_idx"
  ON "OrderInvoiceStatus"("shop", "orderGid");

CREATE INDEX IF NOT EXISTS "OrderCreditNoteStatus_shop_orderGid_idx"
  ON "OrderCreditNoteStatus"("shop", "orderGid");

CREATE INDEX IF NOT EXISTS "OrderCreditNoteStatus_invoiceId_idx"
  ON "OrderCreditNoteStatus"("invoiceId");

-- One issued invoice may bill a Shopify order. Archived unpaid invoices still
-- occupy this slot. Voided or credited historical invoices do not.
CREATE UNIQUE INDEX IF NOT EXISTS "OrderInvoiceStatus_active_billing_key"
  ON "OrderInvoiceStatus"("shop", "orderGid")
  WHERE "voidedAt" IS NULL
    AND COALESCE("lifecycleStatus", 'issued') = 'issued';

CREATE TABLE IF NOT EXISTS "DocumentNumberHighWater" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "seriesKey" TEXT NOT NULL,
  "lastAllocatedSequence" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DocumentNumberHighWater_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberHighWater_shop_documentType_seriesKey_key"
  ON "DocumentNumberHighWater"("shop", "documentType", "seriesKey");

CREATE INDEX IF NOT EXISTS "DocumentNumberHighWater_shop_documentType_idx"
  ON "DocumentNumberHighWater"("shop", "documentType");

CREATE TABLE IF NOT EXISTS "DocumentNumberReservation" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "seriesKey" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "documentNumber" TEXT NOT NULL,
  "documentId" TEXT,
  "orderGid" TEXT,
  "lifecycleStatus" TEXT NOT NULL,
  "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DocumentNumberReservation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_documentType_documentNumber_key"
  ON "DocumentNumberReservation"("shop", "documentType", "documentNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_documentType_seriesKey_sequence_key"
  ON "DocumentNumberReservation"("shop", "documentType", "seriesKey", "sequence");

CREATE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_documentType_idx"
  ON "DocumentNumberReservation"("shop", "documentType");

CREATE INDEX IF NOT EXISTS "DocumentNumberReservation_documentId_idx"
  ON "DocumentNumberReservation"("documentId");

INSERT INTO "DocumentNumberReservation" (
  id, shop, "documentType", "seriesKey", sequence, "documentNumber",
  "documentId", "orderGid", "lifecycleStatus", "allocatedAt"
)
SELECT
  'inv-' || invoice.id,
  invoice.shop,
  'invoice',
  COALESCE(invoice."seriesKey", 'INV-' || chr(31)),
  COALESCE(invoice.sequence, 0),
  invoice."documentNumber",
  invoice.id,
  invoice."orderGid",
  CASE
    WHEN invoice."voidedAt" IS NOT NULL THEN 'voided'
    WHEN invoice."archivedAt" IS NOT NULL THEN 'archived'
    ELSE 'issued'
  END,
  COALESCE(invoice."invoicedAt", CURRENT_TIMESTAMP)
FROM "OrderInvoiceStatus" AS invoice
WHERE invoice."documentNumber" IS NOT NULL
  AND invoice.sequence IS NOT NULL
ON CONFLICT ("shop", "documentType", "documentNumber") DO NOTHING;

INSERT INTO "InvoiceNumberHighWater" (
  id, shop, "lastAllocatedSequence", "createdAt", "updatedAt"
)
SELECT
  'hw-' || invoice.shop,
  invoice.shop,
  MAX(invoice.sequence),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "OrderInvoiceStatus" AS invoice
WHERE invoice.sequence IS NOT NULL
GROUP BY invoice.shop
ON CONFLICT (shop) DO UPDATE
SET
  "lastAllocatedSequence" = GREATEST(
    "InvoiceNumberHighWater"."lastAllocatedSequence",
    EXCLUDED."lastAllocatedSequence"
  ),
  "updatedAt" = CURRENT_TIMESTAMP;

INSERT INTO "DocumentNumberHighWater" (
  id, shop, "documentType", "seriesKey", "lastAllocatedSequence", "createdAt", "updatedAt"
)
SELECT
  'dhw-invoice-' || invoice.shop,
  invoice.shop,
  'invoice',
  'INV-' || chr(31),
  MAX(invoice.sequence),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "OrderInvoiceStatus" AS invoice
WHERE invoice.sequence IS NOT NULL
GROUP BY invoice.shop
ON CONFLICT ("shop", "documentType", "seriesKey") DO UPDATE
SET
  "lastAllocatedSequence" = GREATEST(
    "DocumentNumberHighWater"."lastAllocatedSequence",
    EXCLUDED."lastAllocatedSequence"
  ),
  "updatedAt" = CURRENT_TIMESTAMP;

ALTER TABLE public."DocumentNumberHighWater" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DocumentNumberReservation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."DocumentNumberHighWater" FROM anon, authenticated;
REVOKE ALL ON TABLE public."DocumentNumberReservation" FROM anon, authenticated;
