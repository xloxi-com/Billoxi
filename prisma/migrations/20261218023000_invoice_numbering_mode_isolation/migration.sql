-- Persistent LIVE/TEST invoice numbering mode and document scope isolation.
-- Does not wipe or reclassify historical financial data.

CREATE TABLE IF NOT EXISTS "ShopInvoiceNumberingMode" (
  "shop" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'live',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopInvoiceNumberingMode_pkey" PRIMARY KEY ("shop")
);

CREATE TABLE IF NOT EXISTS "PendingGenuineInvoiceEvent" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "orderGid" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PendingGenuineInvoiceEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PendingGenuineInvoiceEvent_shop_orderGid_source_key"
  ON "PendingGenuineInvoiceEvent"("shop", "orderGid", "source");

CREATE INDEX IF NOT EXISTS "PendingGenuineInvoiceEvent_shop_createdAt_idx"
  ON "PendingGenuineInvoiceEvent"("shop", "createdAt");

ALTER TABLE "OrderInvoiceStatus"
  ADD COLUMN IF NOT EXISTS "numberingScope" TEXT NOT NULL DEFAULT 'live';

ALTER TABLE "DocumentNumberReservation"
  ADD COLUMN IF NOT EXISTS "numberingScope" TEXT NOT NULL DEFAULT 'live';

-- Allow the same display number across live vs test scopes; IDs remain distinct.
ALTER TABLE "OrderInvoiceStatus"
  DROP CONSTRAINT IF EXISTS "OrderInvoiceStatus_shop_documentNumber_key";

CREATE UNIQUE INDEX IF NOT EXISTS "OrderInvoiceStatus_shop_documentNumber_numberingScope_key"
  ON "OrderInvoiceStatus"("shop", "documentNumber", "numberingScope");

CREATE INDEX IF NOT EXISTS "OrderInvoiceStatus_shop_numberingScope_idx"
  ON "OrderInvoiceStatus"("shop", "numberingScope");

CREATE INDEX IF NOT EXISTS "DocumentNumberReservation_shop_type_scope_idx"
  ON "DocumentNumberReservation"("shop", "documentType", "numberingScope");

-- Match existing PostgREST deny posture for new tables.
ALTER TABLE public."ShopInvoiceNumberingMode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."PendingGenuineInvoiceEvent" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."ShopInvoiceNumberingMode" FROM anon, authenticated;
REVOKE ALL ON TABLE public."PendingGenuineInvoiceEvent" FROM anon, authenticated;
