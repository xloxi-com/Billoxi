-- Secure Supabase Security Advisor: "RLS Disabled in Public" (rls_disabled_in_public)
--
-- Why this design (Billoxi / Shopify app):
-- - All DB access goes through the Node/Prisma server as the `postgres` role
--   (DATABASE_URL / DIRECT_URL). Shopify session auth + shop filters live in app code.
-- - There is no Supabase Auth / supabase-js / PostgREST client in this app.
-- - Enabling RLS with NO policies = default-deny for `anon` / `authenticated`.
-- - Revoking table grants from those roles is defense-in-depth (grants + RLS).
-- - Do NOT add USING (true) / public policies — that would re-expose data.
-- - Do NOT FORCE RLS on owners: Prisma connects as table owner / bypassrls and
--   must keep full access for sessions, settings, invoices, etc.
--
-- Tables (13): Advisor list + Prisma app models + _prisma_migrations.

-- ---------------------------------------------------------------------------
-- 1) Enable RLS (idempotent)
-- ---------------------------------------------------------------------------
ALTER TABLE public."Session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ShopSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TemplateCustomization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SalesOrderNumberCounter" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."SalesOrderDocumentNumber" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderInvoiceStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderInvoiceDraftStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderPackingSlipStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderCreditNoteStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OrderReturnStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ShopMonthlyUsage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DocumentEventLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public._prisma_migrations ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2) Drop any accidental permissive policies (safe if none exist)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'Session',
        'ShopSettings',
        'TemplateCustomization',
        'SalesOrderNumberCounter',
        'SalesOrderDocumentNumber',
        'OrderInvoiceStatus',
        'OrderInvoiceDraftStatus',
        'OrderPackingSlipStatus',
        'OrderCreditNoteStatus',
        'OrderReturnStatus',
        'ShopMonthlyUsage',
        'DocumentEventLog',
        '_prisma_migrations'
      )
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON %I.%I',
      pol.policyname,
      pol.schemaname,
      pol.tablename
    );
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 3) Revoke Data API roles from app tables (defense in depth)
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public."Session" FROM anon, authenticated;
REVOKE ALL ON TABLE public."ShopSettings" FROM anon, authenticated;
REVOKE ALL ON TABLE public."TemplateCustomization" FROM anon, authenticated;
REVOKE ALL ON TABLE public."SalesOrderNumberCounter" FROM anon, authenticated;
REVOKE ALL ON TABLE public."SalesOrderDocumentNumber" FROM anon, authenticated;
REVOKE ALL ON TABLE public."OrderInvoiceStatus" FROM anon, authenticated;
REVOKE ALL ON TABLE public."OrderInvoiceDraftStatus" FROM anon, authenticated;
REVOKE ALL ON TABLE public."OrderPackingSlipStatus" FROM anon, authenticated;
REVOKE ALL ON TABLE public."OrderCreditNoteStatus" FROM anon, authenticated;
REVOKE ALL ON TABLE public."OrderReturnStatus" FROM anon, authenticated;
REVOKE ALL ON TABLE public."ShopMonthlyUsage" FROM anon, authenticated;
REVOKE ALL ON TABLE public."DocumentEventLog" FROM anon, authenticated;
REVOKE ALL ON TABLE public._prisma_migrations FROM anon, authenticated;

-- Future Prisma tables created by `postgres` should not auto-grant to API roles.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;
