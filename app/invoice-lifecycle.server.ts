import type { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  RetryableDatabaseError,
  withBoundedDatabaseRetry,
} from "./db-retry.server";
import { loadNumberSeriesEntryForShop } from "./shop-settings.server";
import { seriesKeyFromEntry } from "./transaction-number";
import {
  acquireDocumentNumberLock,
  releaseEligibleInvoiceTail,
} from "./transaction-number.server";

export type InvoiceLifecycleRow = {
  id: string;
  shop: string;
  orderGid: string;
  documentNumber: string | null;
  sequence: number | null;
  invoicedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
  archivedAt: Date | null;
  replacesInvoiceId: string | null;
  correctionReason: string | null;
  lifecycleStatus: string | null;
  numberingScope?: string | null;
};

export type InvoiceActionResult = {
  orderGid: string;
  invoiceId: string | null;
  documentNumber: string | null;
  ok: boolean;
  action: "deleted" | "deleted-draft" | "skipped" | "failed";
  error?: string;
};

export const ISSUED_INVOICE_DELETE_BLOCKED =
  "Issued invoices cannot be permanently deleted. Void or fully credit the invoice first, then delete it if retention rules allow.";

export const CREDIT_NOTE_BLOCKS_INVOICE_DELETE =
  "This invoice has a credit note. Handle the credit note first. Credit notes, payments, refunds, and Shopify orders are not deleted with the invoice.";

export const TEST_INVOICE_CONFIRMATION_REQUIRED =
  "Issued invoices are retained. Confirm this is a test invoice before permanent deletion, or void or credit it first.";

export const TEST_INVOICE_NOT_VERIFIED =
  "Test invoice eligibility could not be verified on the server. The invoice was not deleted.";

export const ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED =
  "Official issued invoices cannot be renumbered. Void the invoice first (or fully credit it), then issue a correction. Eligible unissued or verified test invoices may change number.";

export type InvoiceDeleteUiGuidance = {
  canDelete: boolean;
  needsTestConfirm: boolean;
  reason: string;
};

export type InvoiceNumberChangeDecision = {
  allowed: boolean;
  reason: string;
  kind: "unissued" | "voided" | "test" | "blocked";
};

type InvoiceEligibilityEvidence = {
  snapshot: Record<string, unknown> | null;
  reservationStatus: string | null;
};

function moneyAmountPositive(value: unknown): boolean {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0.009;
}

function snapshotHasProtectedFinancialHistory(
  snapshot: Record<string, unknown> | null,
): boolean {
  if (!snapshot) return false;
  if (moneyAmountPositive(snapshot.issuePaidAmount)) return true;
  if (moneyAmountPositive(snapshot.issueRefundedAmount)) return true;
  const status = String(snapshot.issueFinancialStatus || "")
    .trim()
    .toUpperCase();
  return (
    status === "PAID" ||
    status === "PARTIALLY_PAID" ||
    status === "REFUNDED" ||
    status === "PARTIALLY_REFUNDED"
  );
}

function isUnissuedLifecycleStatus(status: string | null | undefined): boolean {
  const value = String(status || "")
    .trim()
    .toLowerCase();
  return value === "reserved" || value === "draft" || value === "unissued";
}

function isVerifiedUnissuedInvoice(
  invoice: InvoiceLifecycleRow,
  evidence: InvoiceEligibilityEvidence,
): boolean {
  if (evidence.snapshot) return false;
  if (invoice.voidedAt) return false;
  if (!isUnissuedLifecycleStatus(invoice.lifecycleStatus)) return false;
  if (
    evidence.reservationStatus &&
    !isUnissuedLifecycleStatus(evidence.reservationStatus)
  ) {
    return false;
  }
  return true;
}

async function loadInvoiceEligibilityEvidence(
  shop: string,
  invoice: Pick<InvoiceLifecycleRow, "id" | "documentNumber">,
): Promise<InvoiceEligibilityEvidence> {
  const snapshotRows = await prisma.$queryRaw<
    Array<{ financialSnapshot: unknown }>
  >`
    SELECT "financialSnapshot"
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND id = ${invoice.id}
    LIMIT 1
  `;
  const rawSnapshot = snapshotRows[0]?.financialSnapshot;
  const snapshot =
    rawSnapshot && typeof rawSnapshot === "object"
      ? (rawSnapshot as Record<string, unknown>)
      : null;
  const reservationRows = await prisma.$queryRaw<
    Array<{ lifecycleStatus: string | null }>
  >`
    SELECT "lifecycleStatus"
    FROM "DocumentNumberReservation"
    WHERE shop = ${shop}
      AND "documentType" = 'invoice'
      AND (
        "documentId" = ${invoice.id}
        OR "documentNumber" = ${invoice.documentNumber || ""}
      )
    ORDER BY "allocatedAt" DESC
    LIMIT 1
  `;
  return {
    snapshot,
    reservationStatus: reservationRows[0]?.lifecycleStatus ?? null,
  };
}

export async function verifyServerSideTestInvoice(
  shop: string,
  invoice: InvoiceLifecycleRow,
): Promise<boolean> {
  const evidence = await loadInvoiceEligibilityEvidence(shop, invoice);
  if (isVerifiedUnissuedInvoice(invoice, evidence)) return false;
  return evidence.snapshot?.shopifyTestOrder === true;
}

export async function evaluateInvoiceNumberReuse(
  shop: string,
  invoice: InvoiceLifecycleRow,
  options?: { confirmTestInvoice?: boolean; bulk?: boolean },
): Promise<{ eligible: boolean; reason: string }> {
  if (options?.bulk === true) {
    return { eligible: false, reason: "Bulk deletion never reclaims invoice numbers." };
  }
  if (await invoiceHasAnyCreditNote(shop, invoice.id)) {
    return {
      eligible: false,
      reason: "Credit notes permanently protect the invoice number.",
    };
  }
  const evidence = await loadInvoiceEligibilityEvidence(shop, invoice);
  if (isVerifiedUnissuedInvoice(invoice, evidence)) {
    return {
      eligible: true,
      reason: "Verified unissued invoice tail may be reused.",
    };
  }
  if (evidence.snapshot?.shopifyTestOrder !== true) {
    return {
      eligible: false,
      reason:
        "Invoice number reuse requires a server-verified test or unissued document.",
    };
  }
  const voided =
    Boolean(invoice.voidedAt) || (invoice.lifecycleStatus || "") === "voided";
  if (!voided && options?.confirmTestInvoice !== true) {
    return {
      eligible: false,
      reason: "Verified test invoices require explicit confirmation before reuse.",
    };
  }
  if (snapshotHasProtectedFinancialHistory(evidence.snapshot)) {
    return {
      eligible: false,
      reason:
        "Protected payment or refund history prevents invoice number reuse.",
    };
  }
  return {
    eligible: true,
    reason: "Verified test invoice tail may be reused.",
  };
}

function isMissingLifecycleColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /column .*(archivedAt|lifecycleStatus|replacesInvoiceId|numberingScope).* does not exist/i.test(
    message,
  );
}

export function isActiveBillingInvoice(row: {
  voidedAt?: Date | null;
  lifecycleStatus?: string | null;
}): boolean {
  if (row.voidedAt) return false;
  const status = row.lifecycleStatus || "issued";
  return status === "issued";
}

export async function loadInvoicesForOrder(
  shop: string,
  orderGid: string,
): Promise<InvoiceLifecycleRow[]> {
  try {
    return await prisma.$queryRaw<InvoiceLifecycleRow[]>`
      SELECT
        id, shop, "orderGid", "documentNumber", sequence, "invoicedAt",
        "createdAt", "updatedAt", "customerNote", terms, "voidedAt",
        "archivedAt", "replacesInvoiceId", "correctionReason", "lifecycleStatus",
        "numberingScope"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "orderGid" = ${orderGid}
      ORDER BY "invoicedAt" ASC, "createdAt" ASC
    `;
  } catch (error) {
    if (!isMissingLifecycleColumnError(error)) throw error;
    const legacy = await prisma.$queryRaw<
      Array<
        Omit<
          InvoiceLifecycleRow,
          "archivedAt" | "replacesInvoiceId" | "correctionReason" | "lifecycleStatus"
        >
      >
    >`
      SELECT
        id, shop, "orderGid", "documentNumber", sequence, "invoicedAt",
        "createdAt", "updatedAt", "customerNote", terms, "voidedAt"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "orderGid" = ${orderGid}
      ORDER BY "invoicedAt" ASC
    `;
    return legacy.map((row) => ({
      ...row,
      archivedAt: null,
      replacesInvoiceId: null,
      correctionReason: null,
      lifecycleStatus: row.voidedAt ? "voided" : "issued",
    }));
  }
}

export async function loadInvoiceById(
  shop: string,
  invoiceId: string,
): Promise<InvoiceLifecycleRow | null> {
  try {
    const rows = await prisma.$queryRaw<InvoiceLifecycleRow[]>`
      SELECT
        id, shop, "orderGid", "documentNumber", sequence, "invoicedAt",
        "createdAt", "updatedAt", "customerNote", terms, "voidedAt",
        "archivedAt", "replacesInvoiceId", "correctionReason", "lifecycleStatus",
        "numberingScope"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND id = ${invoiceId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  } catch (error) {
    if (!isMissingLifecycleColumnError(error)) throw error;
    const rows = await prisma.$queryRaw<InvoiceLifecycleRow[]>`
      SELECT
        id, shop, "orderGid", "documentNumber", sequence, "invoicedAt",
        "createdAt", "updatedAt", "customerNote", terms, "voidedAt",
        "archivedAt", "replacesInvoiceId", "correctionReason", "lifecycleStatus"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND id = ${invoiceId}
      LIMIT 1
    `;
    return rows[0] ? { ...rows[0], numberingScope: "live" } : null;
  }
}

export function pickCurrentInvoice(
  rows: InvoiceLifecycleRow[],
): InvoiceLifecycleRow | null {
  const active = [...rows].reverse().find((row) => isActiveBillingInvoice(row));
  if (active) return active;
  return [...rows].reverse()[0] ?? null;
}

export function pickInvoiceForLegacyLink(
  rows: InvoiceLifecycleRow[],
): InvoiceLifecycleRow | null {
  if (rows.length <= 1) return rows[0] ?? null;
  return rows[0] ?? null;
}

export type InvoiceLinkResolution =
  | { status: "found"; invoice: InvoiceLifecycleRow }
  | { status: "missing" }
  | { status: "ambiguous"; invoices: InvoiceLifecycleRow[] };

export class InvoiceLinkAmbiguousError extends Error {
  invoices: InvoiceLifecycleRow[];
  constructor(invoices: InvoiceLifecycleRow[]) {
    super("This order has more than one invoice. Choose the invoice to open.");
    this.name = "InvoiceLinkAmbiguousError";
    this.invoices = invoices;
  }
}

export async function resolveInvoiceLinkTarget(
  shop: string,
  orderGid: string,
  invoiceId?: string | null,
): Promise<InvoiceLinkResolution> {
  if (invoiceId) {
    const invoice = await loadInvoiceById(shop, invoiceId);
    if (!invoice || invoice.orderGid !== orderGid) {
      return { status: "missing" };
    }
    return { status: "found", invoice };
  }
  const invoices = await loadInvoicesForOrder(shop, orderGid);
  if (invoices.length === 0) return { status: "missing" };
  if (invoices.length === 1) return { status: "found", invoice: invoices[0]! };
  return { status: "ambiguous", invoices };
}

export async function invoiceHasCreditNote(
  shop: string,
  invoiceId: string,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND "invoiceId" = ${invoiceId}
      AND "voidedAt" IS NULL
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

async function invoiceHasAnyCreditNote(
  shop: string,
  invoiceId: string,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND "invoiceId" = ${invoiceId}
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

export async function invoiceCreditedAmount(
  shop: string,
  invoiceId: string,
): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ creditAmount: string | null }>>`
    SELECT "creditAmount"
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND "invoiceId" = ${invoiceId}
      AND "voidedAt" IS NULL
  `;
  let total = 0;
  for (const row of rows) {
    const amount = Number(row.creditAmount);
    if (Number.isFinite(amount) && amount > 0) total += amount;
  }
  return total.toFixed(2);
}

export async function invoiceIsFullyCredited(
  shop: string,
  invoice: InvoiceLifecycleRow,
): Promise<boolean> {
  if ((invoice.lifecycleStatus || "issued") === "credited") return true;
  const snapshotRows = await prisma.$queryRaw<
    Array<{ total: string | null }>
  >`
    SELECT "financialSnapshot" ->> 'total' AS total
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
      AND id = ${invoice.id}
    LIMIT 1
  `;
  const invoiceTotal = Number(snapshotRows[0]?.total);
  if (!Number.isFinite(invoiceTotal) || invoiceTotal <= 0) {
    return invoiceHasCreditNote(shop, invoice.id);
  }
  const credited = Number(await invoiceCreditedAmount(shop, invoice.id));
  return credited + 0.009 >= invoiceTotal;
}

export async function canIssueReplacementInvoice(
  shop: string,
  orderGid: string,
): Promise<{ allowed: boolean; original: InvoiceLifecycleRow | null; reason: string }> {
  const rows = await loadInvoicesForOrder(shop, orderGid);
  if (rows.length === 0) {
    return { allowed: true, original: null, reason: "No previous invoice." };
  }
  const active = rows.find((row) => isActiveBillingInvoice(row));
  if (active) {
    const fullyCredited = await invoiceIsFullyCredited(shop, active);
    if (!fullyCredited) {
      return {
        allowed: false,
        original: active,
        reason:
          "This sales order already has an active invoice. Void or fully credit the invoice before converting again.",
      };
    }
    return { allowed: true, original: active, reason: "Previous invoice is fully credited." };
  }
  return {
    allowed: true,
    original: rows[rows.length - 1] ?? null,
    reason: "Previous invoice is voided or otherwise resolved.",
  };
}

export type InvoiceDeletionDecision = {
  allowed: boolean;
  reason: string;
};

export async function evaluateInvoiceDeletion(
  shop: string,
  invoice: InvoiceLifecycleRow,
  options?: { confirmTestInvoice?: boolean },
): Promise<InvoiceDeletionDecision> {
  if (await invoiceHasAnyCreditNote(shop, invoice.id)) {
    return { allowed: false, reason: CREDIT_NOTE_BLOCKS_INVOICE_DELETE };
  }
  const voided =
    Boolean(invoice.voidedAt) || (invoice.lifecycleStatus || "") === "voided";
  if (voided) {
    return { allowed: true, reason: "Voided invoice is eligible for permanent deletion." };
  }
  const evidence = await loadInvoiceEligibilityEvidence(shop, invoice);
  if (isVerifiedUnissuedInvoice(invoice, evidence)) {
    return {
      allowed: true,
      reason: "Verified unissued invoice is eligible for permanent deletion.",
    };
  }
  if (options?.confirmTestInvoice === true) {
    if (await verifyServerSideTestInvoice(shop, invoice)) {
      return {
        allowed: true,
        reason: "Server-verified test invoice is eligible for permanent deletion.",
      };
    }
    return { allowed: false, reason: TEST_INVOICE_NOT_VERIFIED };
  }
  if (isActiveBillingInvoice(invoice) || (invoice.lifecycleStatus || "issued") === "credited") {
    return { allowed: false, reason: ISSUED_INVOICE_DELETE_BLOCKED };
  }
  return { allowed: false, reason: TEST_INVOICE_CONFIRMATION_REQUIRED };
}

/**
 * UI guidance for delete: unissued/voided delete directly; verified test needs
 * explicit confirm; official issued invoices are not offered a fake "test" path.
 */
export async function describeInvoiceDeleteUi(
  shop: string,
  invoice: InvoiceLifecycleRow,
): Promise<InvoiceDeleteUiGuidance> {
  if (await invoiceHasAnyCreditNote(shop, invoice.id)) {
    return {
      canDelete: false,
      needsTestConfirm: false,
      reason: CREDIT_NOTE_BLOCKS_INVOICE_DELETE,
    };
  }
  const direct = await evaluateInvoiceDeletion(shop, invoice, {});
  if (direct.allowed) {
    return {
      canDelete: true,
      needsTestConfirm: false,
      reason: direct.reason,
    };
  }
  if (
    direct.reason === TEST_INVOICE_CONFIRMATION_REQUIRED ||
    direct.reason === ISSUED_INVOICE_DELETE_BLOCKED
  ) {
    if (await verifyServerSideTestInvoice(shop, invoice)) {
      return {
        canDelete: true,
        needsTestConfirm: true,
        reason:
          "Server-verified test invoice may be permanently deleted after confirmation.",
      };
    }
    return {
      canDelete: false,
      needsTestConfirm: false,
      reason: ISSUED_INVOICE_DELETE_BLOCKED,
    };
  }
  return {
    canDelete: false,
    needsTestConfirm: false,
    reason: direct.reason,
  };
}

/** Number changes are limited to eligible unissued, voided, or verified test invoices. */
export async function evaluateInvoiceNumberChange(
  shop: string,
  invoice: InvoiceLifecycleRow,
): Promise<InvoiceNumberChangeDecision> {
  const voided =
    Boolean(invoice.voidedAt) || (invoice.lifecycleStatus || "") === "voided";
  if (voided) {
    return {
      allowed: true,
      kind: "voided",
      reason: "Voided invoice number may be corrected.",
    };
  }
  const evidence = await loadInvoiceEligibilityEvidence(shop, invoice);
  if (isVerifiedUnissuedInvoice(invoice, evidence)) {
    return {
      allowed: true,
      kind: "unissued",
      reason: "Unissued invoice number may be corrected.",
    };
  }
  if (await verifyServerSideTestInvoice(shop, invoice)) {
    return {
      allowed: true,
      kind: "test",
      reason: "Verified test invoice number may be corrected.",
    };
  }
  return {
    allowed: false,
    kind: "blocked",
    reason: ISSUED_INVOICE_NUMBER_CHANGE_BLOCKED,
  };
}

export async function orderHasDeletedInvoiceHistory(
  shop: string,
  orderGid: string,
): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "orderGid" = ${orderGid}
        AND "lifecycleStatus" IN ('deleted', 'released')
      LIMIT 1
    `;
    return Boolean(rows[0]);
  } catch {
    return false;
  }
}

const MERCHANT_SAFE_DELETE_ERRORS = [
  ISSUED_INVOICE_DELETE_BLOCKED,
  CREDIT_NOTE_BLOCKS_INVOICE_DELETE,
  TEST_INVOICE_CONFIRMATION_REQUIRED,
  TEST_INVOICE_NOT_VERIFIED,
  "Invoice not found.",
  "Invoice already deleted.",
  "Invoice could not be deleted.",
  "Invoice could not be deleted. Try again.",
];

export function merchantSafeInvoiceDeleteError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "");
  if (
    MERCHANT_SAFE_DELETE_ERRORS.some((safe) => message === safe) ||
    /^Bulk deletion cancelled because /.test(message)
  ) {
    return message;
  }
  if (/advisory lock busy/i.test(message)) {
    return "Invoice could not be deleted. Try again.";
  }
  return "Invoice could not be deleted.";
}

async function deleteInvoiceRecord(
  shop: string,
  invoice: InvoiceLifecycleRow,
  options?: { bulk?: boolean; confirmTestInvoice?: boolean },
  txClient?: Prisma.TransactionClient,
): Promise<void> {
  const run = async (tx: Prisma.TransactionClient) => {
      const series = await loadNumberSeriesEntryForShop(shop, "invoice");
      const reservation = await tx.$queryRaw<
        Array<{ seriesKey: string | null }>
      >`
        SELECT "seriesKey"
        FROM "DocumentNumberReservation"
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
          AND (
            "documentId" = ${invoice.id}
            OR "documentNumber" = ${invoice.documentNumber}
          )
        ORDER BY "allocatedAt" DESC
        LIMIT 1
      `;
      const seriesKey =
        reservation[0]?.seriesKey || seriesKeyFromEntry(series);
      await acquireDocumentNumberLock(tx, shop, "invoice", seriesKey);

      const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`billoxi-invoice:${shop}:${invoice.orderGid}`})) AS locked
      `;
      if (!lockRows[0]?.locked) {
        throw new RetryableDatabaseError("advisory lock busy");
      }

      const current = await tx.$queryRaw<
        Array<{
          id: string;
          documentNumber: string | null;
          sequence: number | null;
          voidedAt: Date | null;
          lifecycleStatus: string | null;
          financialSnapshot: unknown;
        }>
      >`
        SELECT id, "documentNumber", sequence, "voidedAt", "lifecycleStatus",
               "financialSnapshot"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND id = ${invoice.id}
        LIMIT 1
        FOR UPDATE
      `;
      if (!current[0]) {
        if (options?.bulk === true) {
          throw new Error("Invoice already deleted.");
        }
        return;
      }
      const reuse = await evaluateInvoiceNumberReuse(
        shop,
        {
          ...invoice,
          documentNumber: current[0].documentNumber,
          sequence: current[0].sequence,
          voidedAt: current[0].voidedAt,
          lifecycleStatus: current[0].lifecycleStatus,
        },
        {
          bulk: options?.bulk === true,
          confirmTestInvoice: options?.confirmTestInvoice === true,
        },
      );

      const credits = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "OrderCreditNoteStatus"
        WHERE shop = ${shop}
          AND "invoiceId" = ${invoice.id}
        LIMIT 1
      `;
      if (credits[0]) {
        throw new Error(CREDIT_NOTE_BLOCKS_INVOICE_DELETE);
      }

      await tx.$executeRaw`
        UPDATE "OrderInvoiceStatus"
        SET
          "replacesInvoiceId" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
          AND "replacesInvoiceId" = ${invoice.id}
      `;

      const snapshot =
        current[0].financialSnapshot &&
        typeof current[0].financialSnapshot === "object"
          ? (current[0].financialSnapshot as Record<string, unknown>)
          : null;
      const { recordInvoiceReservationEvidence } = await import(
        "./invoice-test-number-reset.server"
      );
      await recordInvoiceReservationEvidence(shop, invoice.id, snapshot, {
        unissued: !snapshot,
        db: tx,
      });

      await tx.$executeRaw`
        DELETE FROM "OrderInvoiceStatus"
        WHERE shop = ${shop}
          AND id = ${invoice.id}
      `;

      if (current[0].documentNumber) {
        await tx.$executeRaw`
          UPDATE "DocumentNumberReservation"
          SET "lifecycleStatus" = 'deleted'
          WHERE shop = ${shop}
            AND "documentType" = 'invoice'
            AND (
              "documentId" = ${invoice.id}
              OR (
                "documentId" IS NULL
                AND "documentNumber" = ${current[0].documentNumber}
              )
            )
            AND "lifecycleStatus" NOT IN ('deleted', 'deleted-draft', 'released')
        `;
        await releaseEligibleInvoiceTail(tx, {
          shop,
          invoiceId: invoice.id,
          documentNumber: current[0].documentNumber,
          sequence: current[0].sequence,
          bulk: options?.bulk === true,
          eligibleForReuse: reuse.eligible,
        });
      }
  };

  if (txClient) {
    await run(txClient);
    return;
  }
  await withBoundedDatabaseRetry(() => prisma.$transaction(run));
}

function invoiceActionFailure(
  invoice: InvoiceLifecycleRow | null,
  invoiceId: string | null,
  error: string,
): InvoiceActionResult {
  return {
    orderGid: invoice?.orderGid ?? "",
    invoiceId: invoice?.id ?? invoiceId,
    documentNumber: invoice?.documentNumber ?? null,
    ok: false,
    action: "failed",
    error,
  };
}

export async function deleteInvoicesByIds(
  shop: string,
  invoiceIds: string[],
  options?: { confirmTestInvoice?: boolean; bulk?: boolean },
): Promise<InvoiceActionResult[]> {
  const uniqueIds = [...new Set(invoiceIds.map((id) => id.trim()).filter(Boolean))];
  const bulk = options?.bulk === true || uniqueIds.length > 1;
  const evaluated: Array<{
    invoiceId: string;
    invoice: InvoiceLifecycleRow | null;
    error: string | null;
  }> = [];

  for (const invoiceId of uniqueIds) {
    const invoice = await loadInvoiceById(shop, invoiceId);
    if (!invoice) {
      evaluated.push({
        invoiceId,
        invoice: null,
        error: "Invoice not found.",
      });
      continue;
    }
    const decision = await evaluateInvoiceDeletion(shop, invoice, options);
    evaluated.push({
      invoiceId,
      invoice,
      error: decision.allowed ? null : decision.reason,
    });
  }

  const blocked = evaluated.filter((row) => row.error);
  if (bulk && blocked.length > 0) {
    const blocker = blocked[0]!;
    const blockerLabel =
      blocker.invoice?.documentNumber || blocker.invoiceId || "selected invoice";
    return evaluated.map((row) =>
      invoiceActionFailure(
        row.invoice,
        row.invoiceId,
        row.error ||
          `Bulk deletion cancelled because ${blockerLabel} is not eligible.`,
      ),
    );
  }

  const results: InvoiceActionResult[] = [];
  const eligible = evaluated.filter((row) => row.invoice && !row.error);

  if (bulk && eligible.length > 0) {
    try {
      await withBoundedDatabaseRetry(() =>
        prisma.$transaction(
          async (tx) => {
            for (const row of eligible) {
              await deleteInvoiceRecord(
                shop,
                row.invoice!,
                {
                  bulk: true,
                  confirmTestInvoice: options?.confirmTestInvoice === true,
                },
                tx,
              );
            }
          },
          { maxWait: 8_000, timeout: 20_000 },
        ),
      );
      return eligible.map((row) => ({
        orderGid: row.invoice!.orderGid,
        invoiceId: row.invoice!.id,
        documentNumber: row.invoice!.documentNumber,
        ok: true,
        action: "deleted" as const,
      }));
    } catch (error) {
      console.error("[invoice-delete] bulk transaction failed", error);
      const safe = merchantSafeInvoiceDeleteError(error);
      return eligible.map((row) =>
        invoiceActionFailure(row.invoice, row.invoiceId, safe),
      );
    }
  }

  for (const row of evaluated) {
    if (!row.invoice || row.error) {
      results.push(invoiceActionFailure(row.invoice, row.invoiceId, row.error || "Invoice not found."));
      continue;
    }
    try {
      await deleteInvoiceRecord(shop, row.invoice, {
        bulk,
        confirmTestInvoice: options?.confirmTestInvoice === true,
      });
      results.push({
        orderGid: row.invoice.orderGid,
        invoiceId: row.invoice.id,
        documentNumber: row.invoice.documentNumber,
        ok: true,
        action: "deleted",
      });
    } catch (error) {
      console.error("[invoice-delete] single transaction failed", error);
      results.push(
        invoiceActionFailure(
          row.invoice,
          row.invoice.id,
          merchantSafeInvoiceDeleteError(error),
        ),
      );
    }
  }
  return results;
}

export async function deleteInvoicesForOrders(
  shop: string,
  orderGids: string[],
  options?: { confirmTestInvoice?: boolean },
): Promise<InvoiceActionResult[]> {
  const invoiceIds: string[] = [];
  const missing: InvoiceActionResult[] = [];
  for (const orderGid of orderGids) {
    const rows = await loadInvoicesForOrder(shop, orderGid);
    const current = pickCurrentInvoice(rows);
    if (!current) {
      missing.push({
        orderGid,
        invoiceId: null,
        documentNumber: null,
        ok: false,
        action: "failed",
        error: "Invoice not found.",
      });
      continue;
    }
    invoiceIds.push(current.id);
  }
  if (missing.length > 0 && (orderGids.length > 1 || invoiceIds.length > 0)) {
    const blocker = missing[0]!;
    return [
      ...missing,
      ...invoiceIds.map((invoiceId) =>
        invoiceActionFailure(
          null,
          invoiceId,
          `Bulk deletion cancelled because ${blocker.orderGid || "a selected invoice"} was not found.`,
        ),
      ),
    ];
  }
  const deleted = await deleteInvoicesByIds(shop, invoiceIds, {
    ...options,
    bulk: orderGids.length > 1 || invoiceIds.length > 1,
  });
  return [...missing, ...deleted];
}

export async function markInvoiceCredited(
  shop: string,
  invoiceId: string,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "OrderInvoiceStatus"
    SET
      "lifecycleStatus" = 'credited',
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE shop = ${shop}
      AND id = ${invoiceId}
      AND "voidedAt" IS NULL
      AND COALESCE("lifecycleStatus", 'issued') = 'issued'
  `;
}
