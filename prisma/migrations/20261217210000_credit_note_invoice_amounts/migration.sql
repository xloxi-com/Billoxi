-- Credit notes belong to a specific invoice identity.
-- Existing notes, numbers, and invoice snapshots are preserved.

UPDATE "OrderCreditNoteStatus" AS credit
SET "invoiceId" = invoice.id
FROM "OrderInvoiceStatus" AS invoice
WHERE credit.shop = invoice.shop
  AND credit."orderGid" = invoice."orderGid"
  AND credit."invoiceId" IS NULL
  AND invoice.id = (
    SELECT current_invoice.id
    FROM "OrderInvoiceStatus" AS current_invoice
    WHERE current_invoice.shop = credit.shop
      AND current_invoice."orderGid" = credit."orderGid"
    ORDER BY
      CASE
        WHEN current_invoice."voidedAt" IS NULL
          AND COALESCE(current_invoice."lifecycleStatus", 'issued') = 'issued'
        THEN 0
        ELSE 1
      END,
      current_invoice."invoicedAt" DESC
    LIMIT 1
  );

UPDATE "OrderCreditNoteStatus" AS credit
SET "creditAmount" = COALESCE(
  credit."creditAmount",
  invoice."financialSnapshot" ->> 'total'
)
FROM "OrderInvoiceStatus" AS invoice
WHERE credit."invoiceId" = invoice.id
  AND (credit."creditAmount" IS NULL OR btrim(credit."creditAmount") = '');

CREATE INDEX IF NOT EXISTS "OrderCreditNoteStatus_shop_invoiceId_idx"
  ON "OrderCreditNoteStatus"("shop", "invoiceId");
