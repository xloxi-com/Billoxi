import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import prisma from "./db.server";
import {
  formatNumberSeriesValue,
  parseNumberSeriesDigits,
  type NumberSeriesEntry,
} from "./number-series";
import {
  loadNumberSeriesForShop,
  saveNumberSeriesForShop,
} from "./shop-settings.server";
import {
  acquireDocumentNumberLock,
  peekNextDocumentNumber,
  readDocumentNumberSeriesState,
} from "./transaction-number.server";
import { seriesKeyFromEntry } from "./transaction-number";
import {
  RetryableDatabaseError,
  withBoundedDatabaseRetry,
} from "./db-retry.server";

type QueryClient = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "$executeRaw" | "$queryRawUnsafe"
>;

export type InvoiceTestResetEligibility = {
  eligible: boolean;
  /**
   * True when live invoices are gone but generation-1 history is protected,
   * unknown, or genuine — so the merchant may seal that history and open an
   * empty INV- test numbering scope without classifying those rows as tests.
   */
  canOpenTestScope: boolean;
  /** True after a sealed live-history generation (generation > 1). */
  testScopeActive: boolean;
  generation: number;
  reason: string;
  documentType: "invoice";
  prefix: string;
  startingNumber: string;
  currentNextNumber: string;
  currentDocumentCount: number;
  numberAfterReset: string;
  lastAllocatedNumber: string | null;
  suggestedPrefix: string;
  alternative: string | null;
};

function moneyAmountPositive(value: unknown): boolean {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0.009;
}

export function snapshotHasProtectedFinancialHistory(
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

function startingSequence(entry: NumberSeriesEntry): number {
  const parsed = Number.parseInt(entry.startingNumber, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1;
}

function suggestedIsolatedPrefix(prefix: string): string {
  const base = (prefix || "INV-").trim() || "INV-";
  return base.toUpperCase().startsWith("TEST-") ? `${base}X` : `TEST-${base}`;
}

function developmentStoreAlternative(prefix: string): string {
  const livePrefix = prefix || "INV-";
  return `Open an isolated ${livePrefix} test numbering scope on this shop (seals live/unknown history without marking it as test data), or use a separate Shopify development store. A temporary unused prefix such as ${suggestedIsolatedPrefix(livePrefix)} also keeps this shop's ${livePrefix} series protected.`;
}

function testScopeAlternative(prefix: string): string {
  const livePrefix = prefix || "INV-";
  return `Live ${livePrefix} history stays sealed and unchanged. Confirm Reset Test Numbering to open an empty ${livePrefix} test numbering scope starting at ${livePrefix}000001. This does not classify historical invoices as test data.`;
}

type AdminGraphql = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

type ShopifyOrderEvidence = {
  orderGid: string;
  shopifyTestOrder: boolean | null;
  protectedFinancialHistory: boolean;
  missing: boolean;
};

const ORDER_TEST_EVIDENCE_QUERY = `#graphql
  query BilloxiOrderTestEvidence($id: ID!) {
    order(id: $id) {
      id
      test
      displayFinancialStatus
      totalReceivedSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
    }
  }
`;

function moneyFromShopify(value: unknown): string {
  const amount =
    value && typeof value === "object" && "amount" in value
      ? String((value as { amount?: unknown }).amount ?? "")
      : "";
  return amount || "0.00";
}

export function orderEvidenceFromShopifyOrder(order: {
  test?: boolean | null;
  displayFinancialStatus?: string | null;
  totalReceivedSet?: { shopMoney?: { amount?: string | null } | null } | null;
  totalRefundedSet?: { shopMoney?: { amount?: string | null } | null } | null;
} | null): Omit<ShopifyOrderEvidence, "orderGid" | "missing"> {
  if (!order) {
    return { shopifyTestOrder: null, protectedFinancialHistory: false };
  }
  const shopifyTestOrder =
    order.test === true ? true : order.test === false ? false : null;
  const protectedFinancialHistory = snapshotHasProtectedFinancialHistory({
    issuePaidAmount: moneyFromShopify(order.totalReceivedSet?.shopMoney),
    issueRefundedAmount: moneyFromShopify(order.totalRefundedSet?.shopMoney),
    issueFinancialStatus: order.displayFinancialStatus ?? null,
  });
  return { shopifyTestOrder, protectedFinancialHistory };
}

function isMissingRelationOrColumn(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\b42P01\b/.test(message) ||
    /\b42703\b/.test(message) ||
    /does not exist/i.test(message)
  );
}

export async function recordInvoiceReservationEvidence(
  shop: string,
  invoiceId: string,
  snapshot: Record<string, unknown> | null,
  options?: { unissued?: boolean; db?: QueryClient },
): Promise<void> {
  const db = options?.db ?? prisma;
  const shopifyTestOrder =
    snapshot?.shopifyTestOrder === true
      ? true
      : snapshot?.shopifyTestOrder === false
        ? false
        : null;
  const protectedFinancialHistory = snapshotHasProtectedFinancialHistory(snapshot);
  const unissued = options?.unissued === true && !snapshot;
  try {
    await db.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET
        "shopifyTestOrder" = ${shopifyTestOrder},
        "protectedFinancialHistory" = ${protectedFinancialHistory},
        "unissued" = ${unissued}
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "documentId" = ${invoiceId}
    `;
  } catch (error) {
    if (!isMissingRelationOrColumn(error)) throw error;
  }
}

async function loadLiveInvoiceCount(shop: string, db: QueryClient): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM "OrderInvoiceStatus"
    WHERE shop = ${shop}
  `;
  return rows[0]?.n ?? 0;
}

export async function evaluateInvoiceTestReset(
  shop: string,
  db: QueryClient = prisma,
): Promise<InvoiceTestResetEligibility> {
  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  const peek = await peekNextDocumentNumber(shop, "invoice", series, db);
  const start = startingSequence(series);
  const numberAfterReset = formatNumberSeriesValue(series, start);
  const liveCount = await loadLiveInvoiceCount(shop, db);
  const lastAllocatedNumber =
    peek.lastAllocatedSequence == null
      ? null
      : formatNumberSeriesValue(series, peek.lastAllocatedSequence);
  const suggestedPrefix = suggestedIsolatedPrefix(series.prefix);
  const seriesState = await readDocumentNumberSeriesState(
    shop,
    "invoice",
    seriesKey,
    db,
  );
  const testScopeActive = seriesState.generation > 1;
  const baseFields = {
    documentType: "invoice" as const,
    prefix: series.prefix,
    startingNumber: series.startingNumber,
    currentNextNumber: peek.documentNumber,
    currentDocumentCount: liveCount,
    numberAfterReset,
    lastAllocatedNumber,
    suggestedPrefix,
    generation: seriesState.generation,
    testScopeActive,
  };
  const blocked = (
    reason: string,
    options?: {
      alternative?: string | null;
      canOpenTestScope?: boolean;
    },
  ): InvoiceTestResetEligibility => ({
    eligible: false,
    canOpenTestScope: options?.canOpenTestScope === true,
    reason,
    alternative:
      options?.alternative === undefined
        ? developmentStoreAlternative(series.prefix)
        : options.alternative,
    ...baseFields,
  });

  if (liveCount > 0) {
    return blocked(
      `Reset is blocked because ${liveCount} live invoice${liveCount === 1 ? "" : "s"} still exist.`,
      { alternative: null, canOpenTestScope: false },
    );
  }

  const creditNotes = await db.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM "OrderCreditNoteStatus"
    WHERE shop = ${shop}
  `;
  if ((creditNotes[0]?.n ?? 0) > 0) {
    return blocked(
      "Reset is blocked because credit-note financial history still exists for this shop.",
      { canOpenTestScope: false },
    );
  }

  let reservations: Array<{
    documentNumber: string;
    orderGid: string | null;
    lifecycleStatus: string;
    shopifyTestOrder: boolean | null;
    protectedFinancialHistory: boolean | null;
    unissued: boolean | null;
    generation: number | null;
  }> = [];
  try {
    reservations = await db.$queryRaw`
      SELECT "documentNumber", "orderGid", "lifecycleStatus", "shopifyTestOrder",
             "protectedFinancialHistory", unissued, generation
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "seriesKey" = ${seriesKey}
    `;
  } catch (error) {
    if (!isMissingRelationOrColumn(error)) throw error;
    reservations = await db.$queryRaw`
      SELECT "documentNumber", "orderGid", "lifecycleStatus",
             NULL::boolean AS "shopifyTestOrder",
             NULL::boolean AS "protectedFinancialHistory",
             NULL::boolean AS unissued,
             1 AS generation
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "seriesKey" = ${seriesKey}
    `;
  }

  const currentGenerationReservations = reservations.filter(
    (row) => (row.generation ?? 1) === seriesState.generation,
  );
  const hasSealableLiveHistory =
    !testScopeActive &&
    (seriesState.lastAllocatedSequence != null ||
      reservations.length > 0 ||
      currentGenerationReservations.length > 0);

  const verifiedTestOrderGids = new Set<string>();
  const genuineOrderGids = new Set<string>();
  for (const row of currentGenerationReservations) {
    const orderGid = row.orderGid?.trim() || "";
    if (row.shopifyTestOrder === true && orderGid) {
      verifiedTestOrderGids.add(orderGid);
    }
    if (row.shopifyTestOrder === false && orderGid) {
      genuineOrderGids.add(orderGid);
    }
  }

  for (const row of currentGenerationReservations) {
    if (row.protectedFinancialHistory === true) {
      return blocked(
        `Reset is blocked because ${row.documentNumber} has protected payment or refund history.`,
        {
          canOpenTestScope: hasSealableLiveHistory,
          alternative: hasSealableLiveHistory
            ? testScopeAlternative(series.prefix)
            : developmentStoreAlternative(series.prefix),
        },
      );
    }
    if (row.shopifyTestOrder === true) {
      continue;
    }
    if (row.unissued === true && row.shopifyTestOrder !== false) {
      continue;
    }
    if (row.shopifyTestOrder === false) {
      return blocked(
        `Reset is blocked because ${row.documentNumber} is a genuine issued invoice.`,
        {
          canOpenTestScope: hasSealableLiveHistory,
          alternative: hasSealableLiveHistory
            ? testScopeAlternative(series.prefix)
            : developmentStoreAlternative(series.prefix),
        },
      );
    }
    return blocked(
      `Reset is blocked because ${row.documentNumber} has unknown historical test status. Recover evidence from Shopify Admin, or open an isolated ${series.prefix || "INV-"} test numbering scope on this shop.`,
      {
        canOpenTestScope: hasSealableLiveHistory,
        alternative: hasSealableLiveHistory
          ? testScopeAlternative(series.prefix)
          : developmentStoreAlternative(series.prefix),
      },
    );
  }

  const events = await db.$queryRaw<
    Array<{ documentNumber: string | null; orderGid: string | null }>
  >`
    SELECT DISTINCT "documentNumber", "orderGid"
    FROM "DocumentEventLog"
    WHERE shop = ${shop}
      AND "documentKind" = 'invoice'
      AND "documentNumber" IS NOT NULL
  `;
  const verifiedNumbers = new Set(
    currentGenerationReservations
      .filter(
        (row) =>
          row.shopifyTestOrder === true ||
          (row.unissued === true && row.shopifyTestOrder !== false),
      )
      .map((row) => row.documentNumber),
  );
  for (const event of events) {
    const documentNumber = event.documentNumber?.trim() || "";
    if (!documentNumber) continue;
    if (series.prefix && !documentNumber.startsWith(series.prefix)) continue;
    if (series.suffix && !documentNumber.endsWith(series.suffix)) continue;
    if (verifiedNumbers.has(documentNumber)) continue;

    const orderGid = event.orderGid?.trim() || "";
    if (orderGid && genuineOrderGids.has(orderGid)) {
      return blocked(
        `Reset is blocked because historical invoice ${documentNumber} belongs to a genuine Shopify order.`,
        {
          canOpenTestScope: hasSealableLiveHistory || !testScopeActive,
          alternative:
            hasSealableLiveHistory || !testScopeActive
              ? testScopeAlternative(series.prefix)
              : developmentStoreAlternative(series.prefix),
        },
      );
    }
    if (orderGid && verifiedTestOrderGids.has(orderGid)) {
      // Same Shopify order already verified as test via reservation evidence.
      continue;
    }

    if (seriesState.generation > 1) {
      const resetRows = await db.$queryRaw<Array<{ createdAt: Date }>>`
        SELECT "createdAt"
        FROM "DocumentNumberResetEvent"
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
          AND "seriesKey" = ${seriesKey}
        ORDER BY "createdAt" DESC
        LIMIT 1
      `;
      const resetAt = resetRows[0]?.createdAt;
      if (resetAt) {
        const recent = await db.$queryRaw<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n
          FROM "DocumentEventLog"
          WHERE shop = ${shop}
            AND "documentKind" = 'invoice'
            AND "documentNumber" = ${documentNumber}
            AND "createdAt" >= ${resetAt}
        `;
        if ((recent[0]?.n ?? 0) === 0) continue;
      }
    }
    return blocked(
      `Reset is blocked because historical invoice ${documentNumber} has unknown test status. Recover evidence from Shopify Admin, or open an isolated ${series.prefix || "INV-"} test numbering scope on this shop.`,
      {
        canOpenTestScope: hasSealableLiveHistory || !testScopeActive,
        alternative:
          hasSealableLiveHistory || !testScopeActive
            ? testScopeAlternative(series.prefix)
            : developmentStoreAlternative(series.prefix),
      },
    );
  }

  if (
    seriesState.generation === 1 &&
    seriesState.lastAllocatedSequence != null &&
    currentGenerationReservations.length === 0
  ) {
    return blocked(
      "Reset is blocked because permanent invoice numbering history exists without verified test evidence.",
      {
        canOpenTestScope: true,
        alternative: testScopeAlternative(series.prefix),
      },
    );
  }

  if (
    peek.lastAllocatedSequence == null &&
    currentGenerationReservations.length === 0 &&
    liveCount === 0
  ) {
    return {
      eligible: true,
      canOpenTestScope: false,
      reason: testScopeActive
        ? "The isolated INV- test numbering scope is empty and eligible for reset."
        : "This invoice series has no protected numbering history.",
      alternative: null,
      ...baseFields,
    };
  }

  return {
    eligible: true,
    canOpenTestScope: false,
    reason:
      "Every historical invoice in this series is a verified test or unissued document.",
    alternative: null,
    ...baseFields,
  };
}

export type InvoiceTestEvidenceRecoveryResult = {
  scannedReservations: number;
  updatedReservations: number;
  missingOrders: string[];
  blockedByProtectedHistory: string[];
  verifiedTestNumbers: string[];
  genuineNumbers: string[];
  stillUnknown: string[];
  invoiceTestReset: InvoiceTestResetEligibility;
};

/**
 * Fill null reservation evidence from authenticated Shopify Admin Order fields only.
 * Never removes reservations, never overwrites known true/false, never resets numbering.
 */
export async function recoverInvoiceTestEvidenceFromShopify(
  shop: string,
  admin: AdminGraphql,
  db: QueryClient = prisma,
): Promise<InvoiceTestEvidenceRecoveryResult> {
  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  let reservations: Array<{
    id: string;
    documentNumber: string;
    orderGid: string | null;
    shopifyTestOrder: boolean | null;
    protectedFinancialHistory: boolean | null;
  }> = [];
  try {
    reservations = await db.$queryRaw`
      SELECT id, "documentNumber", "orderGid", "shopifyTestOrder",
             "protectedFinancialHistory"
      FROM "DocumentNumberReservation"
      WHERE shop = ${shop}
        AND "documentType" = 'invoice'
        AND "seriesKey" = ${seriesKey}
    `;
  } catch (error) {
    if (!isMissingRelationOrColumn(error)) throw error;
    return {
      scannedReservations: 0,
      updatedReservations: 0,
      missingOrders: [],
      blockedByProtectedHistory: [],
      verifiedTestNumbers: [],
      genuineNumbers: [],
      stillUnknown: [],
      invoiceTestReset: await evaluateInvoiceTestReset(shop, db),
    };
  }

  const orderCache = new Map<string, ShopifyOrderEvidence>();
  let updatedReservations = 0;
  const missingOrders: string[] = [];

  for (const row of reservations) {
    const orderGid = row.orderGid?.trim() || "";
    if (!orderGid) continue;
    if (
      row.shopifyTestOrder != null &&
      row.protectedFinancialHistory != null
    ) {
      continue;
    }

    let evidence = orderCache.get(orderGid);
    if (!evidence) {
      try {
        const response = await admin.graphql(ORDER_TEST_EVIDENCE_QUERY, {
          variables: { id: orderGid },
        });
        const json = (await response.json()) as {
          data?: { order?: Parameters<typeof orderEvidenceFromShopifyOrder>[0] };
          errors?: Array<{ message?: string }>;
        };
        if (json.errors?.length) {
          evidence = {
            orderGid,
            shopifyTestOrder: null,
            protectedFinancialHistory: false,
            missing: true,
          };
        } else if (!json.data?.order) {
          evidence = {
            orderGid,
            shopifyTestOrder: null,
            protectedFinancialHistory: false,
            missing: true,
          };
        } else {
          const parsed = orderEvidenceFromShopifyOrder(json.data.order);
          evidence = { orderGid, missing: false, ...parsed };
        }
      } catch {
        evidence = {
          orderGid,
          shopifyTestOrder: null,
          protectedFinancialHistory: false,
          missing: true,
        };
      }
      orderCache.set(orderGid, evidence);
      if (evidence.missing) missingOrders.push(orderGid);
    }

    const nextTest =
      row.shopifyTestOrder != null
        ? row.shopifyTestOrder
        : evidence.shopifyTestOrder;
    const nextProtected =
      row.protectedFinancialHistory != null
        ? row.protectedFinancialHistory
        : evidence.protectedFinancialHistory;

    if (
      nextTest === row.shopifyTestOrder &&
      nextProtected === row.protectedFinancialHistory
    ) {
      continue;
    }

    await db.$executeRaw`
      UPDATE "DocumentNumberReservation"
      SET
        "shopifyTestOrder" = ${nextTest},
        "protectedFinancialHistory" = ${nextProtected}
      WHERE id = ${row.id}
        AND shop = ${shop}
        AND "documentType" = 'invoice'
    `;
    updatedReservations += 1;
    row.shopifyTestOrder = nextTest;
    row.protectedFinancialHistory = nextProtected;
  }

  const invoiceTestReset = await evaluateInvoiceTestReset(shop, db);
  const blockedByProtectedHistory = reservations
    .filter((row) => row.protectedFinancialHistory === true)
    .map((row) => row.documentNumber);
  const verifiedTestNumbers = reservations
    .filter((row) => row.shopifyTestOrder === true)
    .map((row) => row.documentNumber);
  const genuineNumbers = reservations
    .filter((row) => row.shopifyTestOrder === false)
    .map((row) => row.documentNumber);
  const stillUnknown = reservations
    .filter(
      (row) =>
        row.shopifyTestOrder == null &&
        row.protectedFinancialHistory !== true,
    )
    .map((row) => row.documentNumber);

  return {
    scannedReservations: reservations.length,
    updatedReservations,
    missingOrders: [...new Set(missingOrders)],
    blockedByProtectedHistory,
    verifiedTestNumbers,
    genuineNumbers,
    stillUnknown,
    invoiceTestReset,
  };
}

/**
 * Apply trusted financial-snapshot evidence onto null reservation fields only.
 * Used by tests and authenticated recovery paths — never invents Order.test.
 */
export async function applyTrustedSnapshotEvidenceToReservations(
  shop: string,
  snapshotsByDocumentNumber: Record<
    string,
    Record<string, unknown> | null | undefined
  >,
  db: QueryClient = prisma,
): Promise<number> {
  let updated = 0;
  for (const [documentNumber, snapshot] of Object.entries(
    snapshotsByDocumentNumber,
  )) {
    if (!snapshot) continue;
    const shopifyTestOrder =
      snapshot.shopifyTestOrder === true
        ? true
        : snapshot.shopifyTestOrder === false
          ? false
          : null;
    const protectedFinancialHistory =
      snapshotHasProtectedFinancialHistory(snapshot);
    if (shopifyTestOrder == null && !protectedFinancialHistory) continue;
    try {
      const result = await db.$executeRaw`
        UPDATE "DocumentNumberReservation"
        SET
          "shopifyTestOrder" = COALESCE("shopifyTestOrder", ${shopifyTestOrder}),
          "protectedFinancialHistory" = COALESCE(
            "protectedFinancialHistory",
            ${protectedFinancialHistory}
          )
        WHERE shop = ${shop}
          AND "documentType" = 'invoice'
          AND "documentNumber" = ${documentNumber}
          AND (
            "shopifyTestOrder" IS NULL
            OR "protectedFinancialHistory" IS NULL
          )
      `;
      void result;
      updated += 1;
    } catch (error) {
      if (!isMissingRelationOrColumn(error)) throw error;
    }
  }
  return updated;
}

async function advanceInvoiceNumberingGeneration(
  shop: string,
  tx: QueryClient,
  series: NumberSeriesEntry,
  seriesKey: string,
  state: {
    generation: number;
    lastAllocatedSequence: number | null;
  },
): Promise<{ nextGeneration: number; nextDocumentNumber: string }> {
  const start = startingSequence(series);
  const nextGeneration = state.generation + 1;
  const nextDocumentNumber = formatNumberSeriesValue(series, start);

  await tx.$executeRaw`
    INSERT INTO "DocumentNumberHighWater" (
      id, shop, "documentType", "seriesKey", "lastAllocatedSequence",
      generation, "activeLastAllocatedSequence", "createdAt", "updatedAt"
    )
    VALUES (
      ${randomUUID()},
      ${shop},
      'invoice',
      ${seriesKey},
      ${state.lastAllocatedSequence ?? 0},
      ${nextGeneration},
      NULL,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("shop", "documentType", "seriesKey") DO UPDATE
    SET
      generation = ${nextGeneration},
      "activeLastAllocatedSequence" = NULL,
      "updatedAt" = CURRENT_TIMESTAMP
  `;

  await tx.$executeRaw`
    INSERT INTO "DocumentNumberResetEvent" (
      id, shop, "documentType", "seriesKey", generation, "previousGeneration",
      "previousLastAllocatedSequence", "startingNumber", "nextDocumentNumber",
      "createdAt"
    )
    VALUES (
      ${randomUUID()},
      ${shop},
      'invoice',
      ${seriesKey},
      ${nextGeneration},
      ${state.generation},
      ${state.lastAllocatedSequence},
      ${series.startingNumber},
      ${nextDocumentNumber},
      CURRENT_TIMESTAMP
    )
  `;

  const settingsRows = await tx.$queryRaw<Array<{ numberSeries: unknown }>>`
    SELECT "numberSeries"
    FROM "ShopSettings"
    WHERE shop = ${shop}
    LIMIT 1
  `;
  const current = await loadNumberSeriesForShop(shop);
  const nextSeries = {
    ...current,
    invoice: {
      ...current.invoice,
      nextSequence: start,
    },
  };
  if (settingsRows[0]) {
    await tx.$executeRaw`
      UPDATE "ShopSettings"
      SET "numberSeries" = ${JSON.stringify(nextSeries)}::jsonb,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE shop = ${shop}
    `;
  }

  return { nextGeneration, nextDocumentNumber };
}

/**
 * Seal generation-1 live/unknown/protected INV- history and open an empty
 * isolated test numbering scope (same prefix). Does not classify historical
 * invoices as test data and does not delete financial history.
 */
export async function openInvoiceTestNumberingScope(
  shop: string,
  options?: { confirmed?: boolean },
): Promise<InvoiceTestResetEligibility> {
  if (options?.confirmed !== true) {
    const eligibility = await evaluateInvoiceTestReset(shop);
    return {
      ...eligibility,
      eligible: false,
      canOpenTestScope: false,
      reason:
        "Opening an INV- test numbering scope requires explicit confirmation.",
    };
  }

  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  const start = startingSequence(series);
  const { setInvoiceNumberingMode, getInvoiceNumberingMode } = await import(
    "./invoice-numbering-mode.server"
  );

  // Re-enter an already sealed test generation without bumping again.
  const existingMode = await getInvoiceNumberingMode(shop);
  const stateProbe = await readDocumentNumberSeriesState(
    shop,
    "invoice",
    seriesKey,
  );
  if (stateProbe.generation > 1 && existingMode !== "test") {
    await setInvoiceNumberingMode(shop, "test");
    const current = await loadNumberSeriesForShop(shop);
    await saveNumberSeriesForShop(shop, {
      ...current,
      invoice: {
        ...current.invoice,
        startingNumber: series.startingNumber,
        nextSequence:
          typeof current.invoice.nextSequence === "number"
            ? current.invoice.nextSequence
            : start,
      },
    });
    return evaluateInvoiceTestReset(shop);
  }

  await withBoundedDatabaseRetry(() =>
    prisma.$transaction(async (tx) => {
      await acquireDocumentNumberLock(tx, shop, "invoice", seriesKey);
      const eligibility = await evaluateInvoiceTestReset(shop, tx);
      if (!eligibility.canOpenTestScope && !eligibility.eligible) {
        throw new Error(eligibility.reason);
      }
      if (eligibility.eligible && !eligibility.canOpenTestScope) {
        throw new Error(
          "Use Reset Test Numbering for the current eligible test scope.",
        );
      }

      const state = await readDocumentNumberSeriesState(
        shop,
        "invoice",
        seriesKey,
        tx,
      );
      if (state.generation > 1) {
        throw new Error(
          "An INV- test numbering scope is already sealed. Switch to Test Mode instead.",
        );
      }

      await advanceInvoiceNumberingGeneration(
        shop,
        tx,
        series,
        seriesKey,
        state,
      );
    }),
  );

  await setInvoiceNumberingMode(shop, "test");

  const current = await loadNumberSeriesForShop(shop);
  await saveNumberSeriesForShop(shop, {
    ...current,
    invoice: {
      ...current.invoice,
      startingNumber: series.startingNumber,
      nextSequence: start,
    },
  });
  return evaluateInvoiceTestReset(shop);
}

export async function resetVerifiedTestInvoiceNumbering(
  shop: string,
  options?: { confirmed?: boolean; spoofedTestConfirmation?: boolean },
): Promise<InvoiceTestResetEligibility> {
  void options?.spoofedTestConfirmation;
  if (options?.confirmed !== true) {
    const eligibility = await evaluateInvoiceTestReset(shop);
    return {
      ...eligibility,
      eligible: false,
      canOpenTestScope: false,
      reason: "Reset Test Numbering requires explicit confirmation.",
    };
  }

  const series = (await loadNumberSeriesForShop(shop)).invoice;
  const seriesKey = seriesKeyFromEntry(series);
  const start = startingSequence(series);

  await withBoundedDatabaseRetry(() => prisma.$transaction(async (tx) => {
    await acquireDocumentNumberLock(tx, shop, "invoice", seriesKey);
    const eligibility = await evaluateInvoiceTestReset(shop, tx);
    if (!eligibility.eligible) {
      throw new Error(eligibility.reason);
    }

    const state = await readDocumentNumberSeriesState(
      shop,
      "invoice",
      seriesKey,
      tx,
    );
    await advanceInvoiceNumberingGeneration(
      shop,
      tx,
      series,
      seriesKey,
      state,
    );
  }));

  const { setInvoiceNumberingMode } = await import(
    "./invoice-numbering-mode.server"
  );
  await setInvoiceNumberingMode(shop, "test");

  const current = await loadNumberSeriesForShop(shop);
  await saveNumberSeriesForShop(shop, {
    ...current,
    invoice: {
      ...current.invoice,
      startingNumber: series.startingNumber,
      nextSequence: start,
    },
  });
  return evaluateInvoiceTestReset(shop);
}

export function invoiceResetFailedClosed(error: unknown): string {
  if (error instanceof RetryableDatabaseError) {
    return "Reset could not lock numbering. Try again.";
  }
  return error instanceof Error
    ? error.message
    : "Reset Test Numbering could not be completed.";
}

export function parseResetStartingSequence(entry: NumberSeriesEntry): number {
  return (
    parseNumberSeriesDigits(entry.startingNumber, {
      prefix: "",
      startingNumber: entry.startingNumber,
      suffix: "",
    })?.sequence ?? startingSequence(entry)
  );
}
