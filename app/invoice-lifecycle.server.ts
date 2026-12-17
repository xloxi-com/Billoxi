import prisma from "./db.server";
import { markReservationLifecycle } from "./transaction-number.server";
import { withFinancialWrite } from "./financial-maintenance.server";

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
};

export type InvoiceActionResult = {
  orderGid: string;
  invoiceId: string | null;
  documentNumber: string | null;
  ok: boolean;
  action: "archived" | "restored" | "deleted-draft" | "skipped" | "failed";
  error?: string;
};

function isMissingLifecycleColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /column .*(archivedAt|lifecycleStatus|replacesInvoiceId).* does not exist/i.test(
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
        "archivedAt", "replacesInvoiceId", "correctionReason", "lifecycleStatus"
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
  return rows[0] ?? null;
}

export function pickCurrentInvoice(
  rows: InvoiceLifecycleRow[],
): InvoiceLifecycleRow | null {
  const active = [...rows]
    .reverse()
    .find((row) => isActiveBillingInvoice(row) && !row.archivedAt);
  if (active) return active;
  const unarchived = [...rows].reverse().find((row) => !row.archivedAt);
  if (unarchived) return unarchived;
  return rows[0] ?? null;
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

export async function archiveInvoicesForOrders(
  shop: string,
  orderGids: string[],
): Promise<InvoiceActionResult[]> {
  return withFinancialWrite(shop, "invoice-archive", () =>
    archiveInvoicesForOrdersUnlocked(shop, orderGids),
  );
}

async function archiveInvoicesForOrdersUnlocked(
  shop: string,
  orderGids: string[],
): Promise<InvoiceActionResult[]> {
  const results: InvoiceActionResult[] = [];
  for (const orderGid of orderGids) {
    const rows = await loadInvoicesForOrder(shop, orderGid);
    const current = pickCurrentInvoice(rows.filter((row) => !row.archivedAt));
    if (!current) {
      results.push({
        orderGid,
        invoiceId: null,
        documentNumber: null,
        ok: false,
        action: "failed",
        error: "Invoice not found.",
      });
      continue;
    }
    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET
        "archivedAt" = CURRENT_TIMESTAMP,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
        AND id = ${current.id}
    `;
    if (current.documentNumber) {
      await markReservationLifecycle(
        shop,
        "invoice",
        current.documentNumber,
        current.voidedAt ? "voided" : "archived",
      );
    }
    results.push({
      orderGid,
      invoiceId: current.id,
      documentNumber: current.documentNumber,
      ok: true,
      action: "archived",
    });
  }
  return results;
}

export async function restoreArchivedInvoices(
  shop: string,
  invoiceIds: string[],
): Promise<InvoiceActionResult[]> {
  return withFinancialWrite(shop, "invoice-restore", () =>
    restoreArchivedInvoicesUnlocked(shop, invoiceIds),
  );
}

async function restoreArchivedInvoicesUnlocked(
  shop: string,
  invoiceIds: string[],
): Promise<InvoiceActionResult[]> {
  const results: InvoiceActionResult[] = [];
  for (const invoiceId of invoiceIds) {
    const invoice = await loadInvoiceById(shop, invoiceId);
    if (!invoice) {
      results.push({
        orderGid: "",
        invoiceId,
        documentNumber: null,
        ok: false,
        action: "failed",
        error: "Archived invoice not found.",
      });
      continue;
    }
    if (!invoice.archivedAt) {
      results.push({
        orderGid: invoice.orderGid,
        invoiceId: invoice.id,
        documentNumber: invoice.documentNumber,
        ok: true,
        action: "skipped",
      });
      continue;
    }
    if (isActiveBillingInvoice(invoice)) {
      const siblings = await loadInvoicesForOrder(shop, invoice.orderGid);
      const conflict = siblings.find(
        (row) => row.id !== invoice.id && isActiveBillingInvoice(row),
      );
      if (conflict) {
        results.push({
          orderGid: invoice.orderGid,
          invoiceId: invoice.id,
          documentNumber: invoice.documentNumber,
          ok: false,
          action: "failed",
          error:
            "Cannot restore this invoice while another active invoice exists for the same sales order.",
        });
        continue;
      }
    }
    await prisma.$executeRaw`
      UPDATE "OrderInvoiceStatus"
      SET
        "archivedAt" = NULL,
        "lifecycleStatus" = CASE
          WHEN "voidedAt" IS NOT NULL THEN 'voided'
          WHEN COALESCE("lifecycleStatus", 'issued') = 'credited' THEN 'credited'
          ELSE COALESCE("lifecycleStatus", 'issued')
        END,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
        AND id = ${invoice.id}
    `;
    if (invoice.documentNumber) {
      await markReservationLifecycle(
        shop,
        "invoice",
        invoice.documentNumber,
        invoice.voidedAt ? "voided" : "issued",
      );
    }
    results.push({
      orderGid: invoice.orderGid,
      invoiceId: invoice.id,
      documentNumber: invoice.documentNumber,
      ok: true,
      action: "restored",
    });
  }
  return results;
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

export async function listArchivedInvoiceOrderGids(
  shop: string,
): Promise<string[]> {
  try {
    const rows = await prisma.$queryRaw<Array<{ orderGid: string }>>`
      SELECT DISTINCT "orderGid"
      FROM "OrderInvoiceStatus"
      WHERE shop = ${shop}
        AND "archivedAt" IS NOT NULL
      ORDER BY "orderGid"
    `;
    return rows.map((row) => row.orderGid);
  } catch (error) {
    if (isMissingLifecycleColumnError(error)) return [];
    throw error;
  }
}
