import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  normalizeNumberSeriesEntry,
  parseNumberSeriesDigits,
  type NumberSeriesEntry,
} from "./number-series";
import { loadNumberSeriesEntryForShop, raiseNumberSeriesNextSequence } from "./shop-settings.server";
import { getInvoicedMetaByOrderGids } from "./order-invoice-status.server";
import {
  loadInvoiceById,
  loadInvoicesForOrder,
  pickCurrentInvoice,
} from "./invoice-lifecycle.server";
import { loadInvoiceFinancialSnapshot } from "./invoice-snapshot.server";
import { addMoney, moneyGreaterThan, subtractMoney } from "./money";
import { withBoundedDatabaseRetry } from "./db-retry.server";
import {
  recordExistingDocumentNumber,
  reserveDocumentNumber,
} from "./transaction-number.server";
import { withFinancialWrite } from "./financial-maintenance.server";

type OrderGidRow = { orderGid: string };

export type CreditNoteOrderMeta = {
  id?: string;
  invoiceId?: string | null;
  convertedAt: Date;
  createdAt: Date;
  documentNumber: string | null;
  sequence: number | null;
  reason: string | null;
  customerNote: string | null;
  terms: string | null;
  voidedAt: Date | null;
  creditAmount?: string | null;
};

export type MarkCreditNoteInput = {
  reason?: string;
  customerNote?: string;
  terms?: string;
  invoiceId?: string | null;
  amount?: string | null;
};

export type UpdateCreditNoteDetailsInput = {
  documentNumber: string;
  convertedAt: Date;
  reason: string;
  customerNote: string;
  terms: string;
};

function hasCreditNoteDelegate() {
  return (
    typeof (prisma as { orderCreditNoteStatus?: unknown })
      .orderCreditNoteStatus === "object"
  );
}

function creditNoteSeriesEntry(entry: NumberSeriesEntry): NumberSeriesEntry {
  return normalizeNumberSeriesEntry(entry, {
    prefix: "CN-",
    startingNumber: "0001",
    suffix: "",
  });
}

async function getLastCreditNoteSequence(shop: string): Promise<number | null> {
  const { persistRecoveredDocumentFloor } = await import(
    "./transaction-number.server"
  );
  const series = creditNoteSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "credit-note"),
  );
  const recovered = await persistRecoveredDocumentFloor(
    shop,
    "credit-note",
    series,
  );
  const maxRows = await prisma.$queryRaw<Array<{ maxSeq: number | null }>>`
    SELECT MAX(sequence) AS "maxSeq"
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
  `;
  const max = maxRows[0]?.maxSeq;
  const visible = typeof max === "number" && Number.isFinite(max) ? max : null;
  if (recovered == null) return visible;
  if (visible == null) return recovered;
  return Math.max(recovered, visible);
}

/** Batch lookup: which order GIDs have a credit note on the current invoice. */
export async function getCreditNoteOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Set<string>> {
  const marked = new Set<string>();
  if (orderGids.length === 0) return marked;

  try {
    const rows = await prisma.$queryRaw<
      Array<{ orderGid: string; invoiceId: string | null }>
    >`
      SELECT "orderGid", "invoiceId"
      FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
    `;
    const invoiceMeta = await getInvoicedMetaByOrderGids(shop, orderGids);
    for (const row of rows) {
      const currentInvoiceId = invoiceMeta.get(row.orderGid)?.id ?? null;
      if (
        currentInvoiceId &&
        row.invoiceId &&
        row.invoiceId !== currentInvoiceId
      ) {
        continue;
      }
      marked.add(row.orderGid);
    }
  } catch {
    // Table missing until migrate.
  }
  return marked;
}

/** All credit-note order GIDs for this shop (newest first). */
export async function getAllCreditNoteOrderGids(
  shop: string,
): Promise<string[]> {
  try {
    if (hasCreditNoteDelegate()) {
      const rows = await prisma.orderCreditNoteStatus.findMany({
        where: { shop },
        select: { orderGid: true },
        orderBy: { createdAt: "desc" },
      });
      return [...new Set(rows.map((row) => row.orderGid))];
    }
  } catch {
    // Fall through to raw SQL.
  }

  try {
    const rows = await prisma.$queryRaw<OrderGidRow[]>`
      SELECT "orderGid"
      FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop}
      ORDER BY "createdAt" DESC
    `;
    return [...new Set(rows.map((row) => row.orderGid))];
  } catch {
    return [];
  }
}

/** Batch lookup: credit note meta for order GIDs. */
export async function getCreditNoteMetaByOrderGids(
  shop: string,
  orderGids: string[],
): Promise<Map<string, CreditNoteOrderMeta>> {
  const marked = new Map<string, CreditNoteOrderMeta>();
  if (orderGids.length === 0) return marked;

  try {
    const rows = await prisma.$queryRaw<
      Array<{
        orderGid: string;
        convertedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
        reason: string | null;
        customerNote: string | null;
        terms: string | null;
        voidedAt: Date | null;
      }>
    >`
      SELECT
        "orderGid",
        "convertedAt",
        "createdAt",
        "documentNumber",
        sequence,
        reason,
        "customerNote",
        terms,
        "voidedAt",
        "invoiceId",
        "creditAmount",
        id
      FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop}
        AND "orderGid" IN (${Prisma.join(orderGids)})
      ORDER BY "convertedAt" ASC
    `;
    const invoiceMeta = await getInvoicedMetaByOrderGids(shop, orderGids);
    for (const row of rows as Array<{
      id: string;
      orderGid: string;
      invoiceId: string | null;
      convertedAt: Date;
      createdAt: Date;
      documentNumber: string | null;
      sequence: number | null;
      reason: string | null;
      customerNote: string | null;
      terms: string | null;
      voidedAt: Date | null;
      creditAmount: string | null;
    }>) {
      const currentInvoiceId = invoiceMeta.get(row.orderGid)?.id ?? null;
      if (
        currentInvoiceId &&
        row.invoiceId &&
        row.invoiceId !== currentInvoiceId
      ) {
        continue;
      }
      marked.set(row.orderGid, {
        id: row.id,
        invoiceId: row.invoiceId,
        convertedAt: row.convertedAt,
        createdAt: row.createdAt ?? row.convertedAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
        reason: row.reason ?? null,
        customerNote: row.customerNote ?? null,
        terms: row.terms ?? null,
        voidedAt: row.voidedAt ?? null,
        creditAmount: row.creditAmount ?? null,
      });
    }
  } catch {
    // Older schema without new columns — fall back to core fields.
    try {
      const rows = await prisma.$queryRaw<
        Array<{
          orderGid: string;
          convertedAt: Date;
          createdAt: Date;
          documentNumber: string | null;
          sequence: number | null;
        }>
      >`
        SELECT "orderGid", "convertedAt", "createdAt", "documentNumber", sequence
        FROM "OrderCreditNoteStatus"
        WHERE shop = ${shop}
          AND "orderGid" IN (${Prisma.join(orderGids)})
      `;
      for (const row of rows) {
        marked.set(row.orderGid, {
          convertedAt: row.convertedAt,
          createdAt: row.createdAt ?? row.convertedAt,
          documentNumber: row.documentNumber,
          sequence: row.sequence,
          reason: null,
          customerNote: null,
          terms: null,
          voidedAt: null,
          creditAmount: null,
        });
      }
    } catch {
      // Table missing until migrate.
    }
  }
  return marked;
}

/** All credit-note meta for this shop (newest created first). */
export async function getAllCreditNoteMeta(
  shop: string,
): Promise<Map<string, CreditNoteOrderMeta>> {
  const marked = new Map<string, CreditNoteOrderMeta>();
  try {
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        invoiceId: string | null;
        orderGid: string;
        convertedAt: Date;
        createdAt: Date;
        documentNumber: string | null;
        sequence: number | null;
        reason: string | null;
        customerNote: string | null;
        terms: string | null;
        voidedAt: Date | null;
        creditAmount: string | null;
      }>
    >`
      SELECT
        id,
        "invoiceId",
        "orderGid",
        "convertedAt",
        "createdAt",
        "documentNumber",
        sequence,
        reason,
        "customerNote",
        terms,
        "voidedAt",
        "creditAmount"
      FROM "OrderCreditNoteStatus"
      WHERE shop = ${shop}
      ORDER BY "createdAt" DESC
    `;
    const invoiceMeta = await getInvoicedMetaByOrderGids(shop, [
      ...new Set(rows.map((row) => row.orderGid)),
    ]);
    for (const row of rows) {
      if (marked.has(row.orderGid)) continue;
      const currentInvoiceId = invoiceMeta.get(row.orderGid)?.id ?? null;
      if (
        currentInvoiceId &&
        row.invoiceId &&
        row.invoiceId !== currentInvoiceId
      ) {
        continue;
      }
      marked.set(row.orderGid, {
        id: row.id,
        invoiceId: row.invoiceId,
        convertedAt: row.convertedAt,
        createdAt: row.createdAt ?? row.convertedAt,
        documentNumber: row.documentNumber,
        sequence: row.sequence,
        reason: row.reason ?? null,
        customerNote: row.customerNote ?? null,
        terms: row.terms ?? null,
        voidedAt: row.voidedAt ?? null,
        creditAmount: row.creditAmount ?? null,
      });
    }
  } catch {
    // Table missing until migrate.
  }
  return marked;
}

/**
 * Ensure every credit-note row has a CN- document number.
 * Allocates missing numbers in convertedAt order (stable backfill).
 */
export async function ensureCreditNoteDocumentNumbers(
  shop: string,
  orderGids: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>();
  if (orderGids.length === 0) return numbers;

  const meta = await getCreditNoteMetaByOrderGids(shop, orderGids);
  const series = await loadNumberSeriesEntryForShop(shop, "credit-note");
  const missing = orderGids.filter((gid) => {
    const row = meta.get(gid);
    return row && !row.documentNumber;
  });

  for (const [gid, row] of meta) {
    if (row.documentNumber) numbers.set(gid, row.documentNumber);
  }

  missing.sort((a, b) => {
    const aAt = meta.get(a)?.convertedAt?.getTime() ?? 0;
    const bAt = meta.get(b)?.convertedAt?.getTime() ?? 0;
    return aAt - bAt;
  });

  const entry = creditNoteSeriesEntry(series);
  for (const [gid, row] of meta) {
    if (row.documentNumber && row.sequence != null && row.id) {
      try {
        await prisma.$transaction(async (tx) => {
          await recordExistingDocumentNumber(tx, {
            shop,
            documentType: "credit-note",
            entry,
            sequence: row.sequence!,
            documentNumber: row.documentNumber!,
            documentId: row.id,
            orderGid: gid,
            lifecycleStatus: row.voidedAt ? "voided" : "issued",
          });
        });
      } catch {
        // Reservation backfill is additive; existing numbers stay unchanged.
      }
    }
  }

  if (missing.length > 0) {
    await withFinancialWrite(shop, "credit-note-number-ensure", async () => {
      for (const orderGid of missing) {
        const creditNoteId = meta.get(orderGid)?.id;
        if (!creditNoteId) continue;
        const assigned = await prisma.$transaction(async (tx) => {
          const current = await tx.$queryRaw<
            Array<{ documentNumber: string | null }>
          >`
            SELECT "documentNumber"
            FROM "OrderCreditNoteStatus"
            WHERE shop = ${shop}
              AND id = ${creditNoteId}
            LIMIT 1
            FOR UPDATE
          `;
          if (current[0]?.documentNumber) return current[0].documentNumber;
          const reserved = await reserveDocumentNumber(tx, {
            shop,
            documentType: "credit-note",
            entry,
            documentId: creditNoteId,
            orderGid,
            lifecycleStatus: "issued",
          });
          await tx.$executeRaw`
            UPDATE "OrderCreditNoteStatus"
            SET
              sequence = ${reserved.sequence},
              "documentNumber" = ${reserved.documentNumber},
              "updatedAt" = CURRENT_TIMESTAMP
            WHERE shop = ${shop}
              AND id = ${creditNoteId}
              AND "documentNumber" IS NULL
          `;
          return reserved.documentNumber;
        });
        if (assigned) numbers.set(orderGid, assigned);
      }
    });
  }

  return numbers;
}

export async function getLastCreditNoteAllocatedSequence(
  shop: string,
): Promise<number | null> {
  return getLastCreditNoteSequence(shop);
}

async function resolveCreditNoteInvoice(
  shop: string,
  orderGid: string,
  invoiceId?: string | null,
) {
  if (invoiceId) {
    const invoice = await loadInvoiceById(shop, invoiceId);
    if (!invoice || invoice.orderGid !== orderGid) {
      throw new Error("Credit note invoice was not found for this shop.");
    }
    return invoice;
  }
  const invoices = await loadInvoicesForOrder(shop, orderGid);
  if (invoices.length > 1) {
    throw new Error(
      "Choose the exact invoice before creating a credit note.",
    );
  }
  const current = invoices[0] ?? pickCurrentInvoice(invoices);
  if (!current) {
    throw new Error("Create an invoice for this order before a credit note");
  }
  return current;
}

export async function getCreditNoteMetaByInvoiceId(
  shop: string,
  invoiceId: string,
): Promise<CreditNoteOrderMeta | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      invoiceId: string | null;
      convertedAt: Date;
      createdAt: Date;
      documentNumber: string | null;
      sequence: number | null;
      reason: string | null;
      customerNote: string | null;
      terms: string | null;
      voidedAt: Date | null;
      creditAmount: string | null;
    }>
  >`
    SELECT
      id, "invoiceId", "convertedAt", "createdAt", "documentNumber", sequence,
      reason, "customerNote", terms, "voidedAt", "creditAmount"
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND "invoiceId" = ${invoiceId}
    ORDER BY "convertedAt" DESC
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    convertedAt: row.convertedAt,
    createdAt: row.createdAt ?? row.convertedAt,
    documentNumber: row.documentNumber,
    sequence: row.sequence,
    reason: row.reason ?? null,
    customerNote: row.customerNote ?? null,
    terms: row.terms ?? null,
    voidedAt: row.voidedAt ?? null,
    creditAmount: row.creditAmount ?? null,
  };
}

/** Create a credit note against a specific invoice identity. */
export async function markOrderCreditNote(
  shop: string,
  orderGid: string,
  input: MarkCreditNoteInput = {},
) {
  return withFinancialWrite(shop, "credit-note-create", () =>
    markOrderCreditNoteUnlocked(shop, orderGid, input),
  );
}

async function markOrderCreditNoteUnlocked(
  shop: string,
  orderGid: string,
  input: MarkCreditNoteInput = {},
) {
  const invoice = await resolveCreditNoteInvoice(shop, orderGid, input.invoiceId);
  if (invoice.voidedAt) {
    throw new Error("Voided invoices cannot create a credit note");
  }

  const snapshot = await loadInvoiceFinancialSnapshot(
    shop,
    orderGid,
    invoice.id,
  );
  const currencyCode = snapshot?.currencyCode || "USD";
  const invoiceTotal = snapshot?.total || "0.00";
  const series = creditNoteSeriesEntry(
    await loadNumberSeriesEntryForShop(shop, "credit-note"),
  );
  const reason = input.reason?.trim() || null;
  const customerNote = input.customerNote?.trim() || null;
  const terms = input.terms?.trim() || null;

  return withBoundedDatabaseRetry(() =>
    prisma.$transaction(async (tx) => {
      const existing = await tx.$queryRaw<
        Array<{
          id: string;
          documentNumber: string | null;
          voidedAt: Date | null;
          creditAmount: string | null;
        }>
      >`
        SELECT id, "documentNumber", "voidedAt", "creditAmount"
        FROM "OrderCreditNoteStatus"
        WHERE shop = ${shop}
          AND "invoiceId" = ${invoice.id}
          AND "voidedAt" IS NULL
        ORDER BY "convertedAt" ASC
        FOR UPDATE
      `;

      let credited = "0.00";
      for (const row of existing) {
        const amount = row.creditAmount || invoiceTotal;
        credited = addMoney(credited, amount, currencyCode) || credited;
      }

      const remaining =
        subtractMoney(invoiceTotal, credited, currencyCode) || "0.00";
      const requested = input.amount?.trim() || remaining;
      if (
        !input.amount &&
        existing[0]?.documentNumber &&
        !moneyGreaterThan(remaining, "0.00", currencyCode)
      ) {
        return existing[existing.length - 1]!.documentNumber!;
      }
      if (Number(remaining) <= 0.009) {
        if (!input.amount && existing[0]?.documentNumber) {
          return existing[existing.length - 1]!.documentNumber!;
        }
        throw new Error("This invoice has no remaining amount to credit.");
      }
      if (
        Number(requested) <= 0 ||
        moneyGreaterThan(requested, remaining, currencyCode)
      ) {
        throw new Error(
          `Credit amount must be greater than zero and no more than ${remaining}.`,
        );
      }

      const creditNoteId = randomUUID();
      const allocated = await reserveDocumentNumber(tx, {
        shop,
        documentType: "credit-note",
        entry: series,
        documentId: creditNoteId,
        orderGid,
        lifecycleStatus: "issued",
      });

      await tx.$executeRaw`
        INSERT INTO "OrderCreditNoteStatus" (
          id, shop, "orderGid", "invoiceId", "convertedAt", sequence, "documentNumber",
          reason, "customerNote", terms, "creditAmount",
          "createdAt", "updatedAt"
        )
        VALUES (
          ${creditNoteId},
          ${shop},
          ${orderGid},
          ${invoice.id},
          CURRENT_TIMESTAMP,
          ${allocated.sequence},
          ${allocated.documentNumber},
          ${reason},
          ${customerNote},
          ${terms},
          ${requested},
          CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP
        )
      `;

      const creditedAfter = addMoney(credited, requested, currencyCode) || requested;
      const leftover =
        subtractMoney(invoiceTotal, creditedAfter, currencyCode) || "0.00";
      if (!moneyGreaterThan(leftover, "0.00", currencyCode)) {
        await tx.$executeRaw`
          UPDATE "OrderInvoiceStatus"
          SET
            "lifecycleStatus" = 'credited',
            "updatedAt" = CURRENT_TIMESTAMP
          WHERE shop = ${shop}
            AND id = ${invoice.id}
            AND "voidedAt" IS NULL
        `;
      }

      return allocated.documentNumber;
    }),
  ).then(async (documentNumber) => {
    const parsed = Number.parseInt(String(documentNumber).replace(/\D/g, ""), 10);
    if (Number.isFinite(parsed)) {
      await raiseNumberSeriesNextSequence(shop, "credit-note", parsed + 1);
    }
    return documentNumber;
  });
}

/** Update credit note number, date, reason, notes, and terms. */
export async function updateCreditNoteDocumentDetails(
  shop: string,
  orderGid: string,
  input: UpdateCreditNoteDetailsInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withFinancialWrite(shop, "credit-note-update", () =>
    updateCreditNoteDocumentDetailsUnlocked(shop, orderGid, input),
  );
}

async function updateCreditNoteDocumentDetailsUnlocked(
  shop: string,
  orderGid: string,
  input: UpdateCreditNoteDetailsInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const documentNumber = input.documentNumber.trim();
  const convertedAt = input.convertedAt;
  const reason = input.reason.trim();
  const customerNote = input.customerNote.trim();
  const terms = input.terms.trim();

  if (!documentNumber) {
    return { ok: false, error: "Credit note number is required" };
  }
  if (Number.isNaN(convertedAt.getTime())) {
    return { ok: false, error: "Invalid credit note date" };
  }

  const currentMeta = (await getCreditNoteMetaByOrderGids(shop, [orderGid])).get(
    orderGid,
  );
  if (!currentMeta?.id) {
    return { ok: false, error: "Credit note not found" };
  }

  const conflict = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND "documentNumber" = ${documentNumber}
      AND id <> ${currentMeta.id}
    LIMIT 1
  `;
  if (conflict[0]) {
    return {
      ok: false,
      error: `Credit note number ${documentNumber} is already used`,
    };
  }

  try {
    const series = creditNoteSeriesEntry(
      await loadNumberSeriesEntryForShop(shop, "credit-note"),
    );
    const parsed = parseNumberSeriesDigits(documentNumber, series);
    const sequence = parsed?.sequence ?? null;

    if (sequence != null) {
      await prisma.$executeRaw`
        UPDATE "OrderCreditNoteStatus"
        SET sequence = NULL, "updatedAt" = CURRENT_TIMESTAMP
        WHERE shop = ${shop}
          AND sequence = ${sequence}
          AND id <> ${currentMeta.id}
      `;
    }

    await prisma.$executeRaw`
      UPDATE "OrderCreditNoteStatus"
      SET
        "documentNumber" = ${documentNumber},
        sequence = ${sequence},
        "convertedAt" = ${convertedAt},
        reason = ${reason || null},
        "customerNote" = ${customerNote || null},
        terms = ${terms || null},
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
        AND id = ${currentMeta.id}
    `;
    return { ok: true };
  } catch (error) {
    const isUnique =
      (error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002") ||
      (typeof error === "object" &&
        error &&
        "code" in error &&
        (error as { code?: string }).code === "23505");
    if (isUnique) {
      return {
        ok: false,
        error: `Credit note number ${documentNumber} is already used`,
      };
    }
    throw error;
  }
}

/** Soft-void credit notes for the current invoice of each order. */
export async function voidOrdersCreditNote(shop: string, orderGids: string[]) {
  return withFinancialWrite(shop, "credit-note-void", () =>
    voidOrdersCreditNoteUnlocked(shop, orderGids),
  );
}

async function voidOrdersCreditNoteUnlocked(shop: string, orderGids: string[]) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;

  const meta = await getCreditNoteMetaByOrderGids(shop, gids);
  const creditNoteIds = [...meta.values()]
    .map((row) => row.id)
    .filter((id): id is string => Boolean(id));
  if (creditNoteIds.length === 0) return 0;

  await prisma.$executeRaw`
    UPDATE "OrderCreditNoteStatus"
    SET "voidedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
    WHERE shop = ${shop}
      AND id IN (${Prisma.join(creditNoteIds)})
      AND "voidedAt" IS NULL
  `;
  return creditNoteIds.length;
}

/** Remove credit notes for the current invoice of each order. */
export async function unmarkOrdersCreditNote(
  shop: string,
  orderGids: string[],
) {
  return withFinancialWrite(shop, "credit-note-delete", () =>
    unmarkOrdersCreditNoteUnlocked(shop, orderGids),
  );
}

async function unmarkOrdersCreditNoteUnlocked(
  shop: string,
  orderGids: string[],
) {
  const gids = orderGids.map((gid) => gid.trim()).filter(Boolean);
  if (gids.length === 0) return 0;

  const meta = await getCreditNoteMetaByOrderGids(shop, gids);
  const creditNoteIds = [...meta.values()]
    .map((row) => row.id)
    .filter((id): id is string => Boolean(id));
  if (creditNoteIds.length === 0) return 0;

  try {
    if (hasCreditNoteDelegate()) {
      const result = await prisma.orderCreditNoteStatus.deleteMany({
        where: { shop, id: { in: creditNoteIds } },
      });
      return result.count;
    }
  } catch {
    // Fall through.
  }

  await prisma.$executeRaw`
    DELETE FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
      AND id IN (${Prisma.join(creditNoteIds)})
  `;
  return creditNoteIds.length;
}
