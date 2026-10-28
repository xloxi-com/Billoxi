-- Read-only checks for Supabase Security Advisor / RLS hardening.
-- Safe to run in Supabase SQL Editor before or after applying the migration.

-- 1) RLS must be ON for all Billoxi public tables (Advisor list).
SELECT
  n.nspname AS schema,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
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
ORDER BY c.relname;

-- Expect: 13 rows, rls_enabled = true, rls_forced = false

-- 2) No policies on those tables (default-deny for anon/authenticated).
SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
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
ORDER BY tablename, policyname;

-- Expect: 0 rows

-- 3) anon / authenticated should not retain table privileges.
SELECT
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated')
  AND table_name IN (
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
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- Expect: 0 rows (or only residual privileges you intentionally keep — none for Billoxi)

-- 4) Optional smoke: Prisma path still works (run as postgres / SQL editor owner).
-- SELECT count(*) FROM public."Session";
