import { randomUUID } from "node:crypto";

import prisma from "./db.server";
import { InvoiceIssuanceError } from "./invoice-financial-snapshot";
import {
  withBoundedDatabaseRetry,
} from "./db-retry.server";

export type InvoiceNumberingMode = "live" | "test";
export type InvoiceNumberingScope = "live" | "test";

export const TEST_INVOICE_BANNER =
  "TEST INVOICE — NOT A FINANCIAL DOCUMENT";

type AdminGraphql = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

const ORDER_TEST_QUERY = `#graphql
  query BilloxiOrderTestFlag($id: ID!) {
    order(id: $id) {
      id
      test
    }
  }
`;

function isMissingRelation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /does not exist|relation .* does not exist|column .* does not exist/i.test(
      message,
    ) || /P2021|P2022/i.test(message)
  );
}

export async function getInvoiceNumberingMode(
  shop: string,
): Promise<InvoiceNumberingMode> {
  try {
    const rows = await prisma.$queryRaw<Array<{ mode: string }>>`
      SELECT mode
      FROM "ShopInvoiceNumberingMode"
      WHERE shop = ${shop}
      LIMIT 1
    `;
    return rows[0]?.mode === "test" ? "test" : "live";
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return "live";
  }
}

export async function setInvoiceNumberingMode(
  shop: string,
  mode: InvoiceNumberingMode,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ShopInvoiceNumberingMode" (shop, mode, "updatedAt")
    VALUES (${shop}, ${mode}, CURRENT_TIMESTAMP)
    ON CONFLICT (shop) DO UPDATE
    SET mode = ${mode}, "updatedAt" = CURRENT_TIMESTAMP
  `;
}

export function numberingScopeForMode(
  mode: InvoiceNumberingMode,
): InvoiceNumberingScope {
  return mode === "test" ? "test" : "live";
}

/** Server-side Shopify Order.test — never trust client/snapshot flags alone. */
export async function fetchShopifyOrderTestFlag(
  admin: AdminGraphql,
  orderGid: string,
): Promise<boolean | null> {
  try {
    const response = await admin.graphql(ORDER_TEST_QUERY, {
      variables: { id: orderGid },
    });
    const json = (await response.json()) as {
      data?: { order?: { test?: boolean | null } | null };
    };
    const value = json.data?.order?.test;
    if (value === true) return true;
    if (value === false) return false;
    return null;
  } catch {
    return null;
  }
}

export async function enqueuePendingGenuineInvoiceEvent(args: {
  shop: string;
  orderGid: string;
  source: string;
}): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO "PendingGenuineInvoiceEvent" (
        id, shop, "orderGid", source, "createdAt"
      )
      VALUES (
        ${randomUUID()},
        ${args.shop},
        ${args.orderGid},
        ${args.source},
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("shop", "orderGid", source) DO NOTHING
    `;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
}

export async function countPendingGenuineInvoiceEvents(
  shop: string,
): Promise<number> {
  try {
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n
      FROM "PendingGenuineInvoiceEvent"
      WHERE shop = ${shop}
    `;
    return rows[0]?.n ?? 0;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return 0;
  }
}

export async function listPendingGenuineInvoiceEvents(shop: string) {
  try {
    return await prisma.$queryRaw<
      Array<{ orderGid: string; source: string; createdAt: Date }>
    >`
      SELECT "orderGid", source, "createdAt"
      FROM "PendingGenuineInvoiceEvent"
      WHERE shop = ${shop}
      ORDER BY "createdAt" ASC
    `;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return [];
  }
}

/**
 * Central gate: TEST mode only allows server-verified Shopify test orders.
 * Genuine automatic events are queued for Live Mode reconciliation.
 */
export async function assertInvoiceIssuanceAllowed(args: {
  shop: string;
  orderGid: string;
  admin?: AdminGraphql | null;
  automatic?: boolean;
  source?: string;
  /** Ignored for authorization — spoofed client flags must not pass. */
  clientClaimedTestOrder?: boolean | null;
}): Promise<{
  mode: InvoiceNumberingMode;
  scope: InvoiceNumberingScope;
  shopifyTestOrder: boolean | null;
}> {
  void args.clientClaimedTestOrder;
  const mode = await getInvoiceNumberingMode(args.shop);
  const scope = numberingScopeForMode(mode);

  if (mode !== "test") {
    const shopifyTestOrder = args.admin
      ? await fetchShopifyOrderTestFlag(args.admin, args.orderGid)
      : null;
    return { mode, scope, shopifyTestOrder };
  }

  if (!args.admin) {
    throw new InvoiceIssuanceError(
      "test-mode-admin-required",
      "Test Mode requires an authenticated Shopify Admin session to verify Order.test.",
      503,
    );
  }

  const shopifyTestOrder = await fetchShopifyOrderTestFlag(
    args.admin,
    args.orderGid,
  );

  if (shopifyTestOrder === true) {
    return { mode, scope, shopifyTestOrder };
  }

  if (args.automatic === true) {
    await enqueuePendingGenuineInvoiceEvent({
      shop: args.shop,
      orderGid: args.orderGid,
      source: args.source || "automatic",
    });
    throw new InvoiceIssuanceError(
      "genuine-deferred-in-test-mode",
      "Genuine order invoice was deferred while Test Mode is active. It will remain pending until Live Mode resumes.",
      202,
    );
  }

  throw new InvoiceIssuanceError(
    "genuine-blocked-in-test-mode",
    "Test Mode is active. Only Shopify test orders can be converted to invoices. Return to Live Mode to issue genuine invoices.",
    409,
  );
}

export async function returnToLiveInvoiceNumberingMode(
  shop: string,
): Promise<{
  mode: InvoiceNumberingMode;
  pendingGenuineEvents: number;
  nextDocumentNumber: string | null;
}> {
  await withBoundedDatabaseRetry(async () => {
    await setInvoiceNumberingMode(shop, "live");
  });

  // Clear the test-scope nextSequence override so Live Mode peeks from the
  // protected permanent floor — never a hardcoded display number.
  try {
    const { loadNumberSeriesForShop, saveNumberSeriesForShop } = await import(
      "./shop-settings.server"
    );
    const current = await loadNumberSeriesForShop(shop);
    if (typeof current.invoice.nextSequence === "number") {
      await saveNumberSeriesForShop(shop, {
        ...current,
        invoice: {
          ...current.invoice,
          nextSequence: null,
        },
      });
    }
  } catch {
    // Settings may be unavailable in constrained test harnesses; mode flip still holds.
  }

  let nextDocumentNumber: string | null = null;
  try {
    const { loadNumberSeriesEntryForShop } = await import(
      "./shop-settings.server"
    );
    const { peekNextDocumentNumber } = await import(
      "./transaction-number.server"
    );
    const entry = await loadNumberSeriesEntryForShop(shop, "invoice");
    nextDocumentNumber = (
      await peekNextDocumentNumber(shop, "invoice", entry)
    ).documentNumber;
  } catch {
    nextDocumentNumber = null;
  }

  return {
    mode: "live",
    pendingGenuineEvents: await countPendingGenuineInvoiceEvents(shop),
    nextDocumentNumber,
  };
}

export async function isTestScopedInvoice(args: {
  shop: string;
  invoiceId?: string | null;
  orderGid?: string | null;
  documentNumber?: string | null;
}): Promise<boolean> {
  try {
    if (args.invoiceId) {
      const rows = await prisma.$queryRaw<Array<{ numberingScope: string }>>`
        SELECT "numberingScope"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${args.shop}
          AND id = ${args.invoiceId}
        LIMIT 1
      `;
      if (rows[0]) return rows[0].numberingScope === "test";
    }
    if (args.orderGid && args.documentNumber) {
      const rows = await prisma.$queryRaw<Array<{ numberingScope: string }>>`
        SELECT "numberingScope"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${args.shop}
          AND "orderGid" = ${args.orderGid}
          AND "documentNumber" = ${args.documentNumber}
        ORDER BY "invoicedAt" DESC
        LIMIT 1
      `;
      if (rows[0]) return rows[0].numberingScope === "test";
    }
    if (args.orderGid) {
      const rows = await prisma.$queryRaw<Array<{ numberingScope: string }>>`
        SELECT "numberingScope"
        FROM "OrderInvoiceStatus"
        WHERE shop = ${args.shop}
          AND "orderGid" = ${args.orderGid}
          AND "voidedAt" IS NULL
          AND COALESCE("lifecycleStatus", 'issued') = 'issued'
        ORDER BY "invoicedAt" DESC
        LIMIT 1
      `;
      if (rows[0]) return rows[0].numberingScope === "test";
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return false;
}
