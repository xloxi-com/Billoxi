-- Backward-compatible maintenance infrastructure.
-- Safe to apply on the existing 34-migration production schema.
-- Does not change invoice identity, numbering uniqueness, or lifecycle columns.

CREATE TABLE IF NOT EXISTS "FinancialMaintenanceState" (
  "id" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'normal',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "drainRequestedAt" TIMESTAMP(3),
  CONSTRAINT "FinancialMaintenanceState_pkey" PRIMARY KEY ("id")
);

INSERT INTO "FinancialMaintenanceState" ("id", "mode", "updatedAt")
VALUES ('global', 'normal', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "FinancialWriteLease" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FinancialWriteLease_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FinancialWriteLease_expiresAt_idx"
  ON "FinancialWriteLease"("expiresAt");

CREATE TABLE IF NOT EXISTS "FinancialWebhookInbox" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "topic" TEXT NOT NULL,
  "webhookId" TEXT NOT NULL,
  "eventId" TEXT,
  "orderGid" TEXT,
  "detail" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  CONSTRAINT "FinancialWebhookInbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FinancialWebhookInbox_shop_webhookId_key"
  ON "FinancialWebhookInbox"("shop", "webhookId");

CREATE INDEX IF NOT EXISTS "FinancialWebhookInbox_shop_status_idx"
  ON "FinancialWebhookInbox"("shop", "status");

CREATE INDEX IF NOT EXISTS "FinancialWebhookInbox_status_updatedAt_idx"
  ON "FinancialWebhookInbox"("status", "updatedAt");

ALTER TABLE public."FinancialMaintenanceState" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."FinancialWriteLease" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."FinancialWebhookInbox" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public."FinancialMaintenanceState" FROM anon, authenticated;
REVOKE ALL ON TABLE public."FinancialWriteLease" FROM anon, authenticated;
REVOKE ALL ON TABLE public."FinancialWebhookInbox" FROM anon, authenticated;
