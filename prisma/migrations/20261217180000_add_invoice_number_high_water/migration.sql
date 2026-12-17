-- Additive invoice numbering high-water mark.
-- Existing invoice rows, snapshots, and settings are preserved.
-- The sequence value is monotonic and is never decreased by this migration.

CREATE TABLE IF NOT EXISTS "InvoiceNumberHighWater" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "lastAllocatedSequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoiceNumberHighWater_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberHighWater_shop_key"
    ON "InvoiceNumberHighWater"("shop");

ALTER TABLE public."InvoiceNumberHighWater" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public."InvoiceNumberHighWater" FROM anon, authenticated;
