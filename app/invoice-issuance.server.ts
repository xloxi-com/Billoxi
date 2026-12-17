import { fetchSalesOrderDocument, invalidateSalesOrderDocumentCache } from "./sales-order-document.server";
import {
  applyInvoiceFinancialSnapshot,
  assertInvoiceDocumentIssuable,
  captureInvoiceFinancialSnapshot,
  InvoiceIssuanceError,
} from "./invoice-financial-snapshot";
import {
  invoiceSnapshotStoreReady,
  loadInvoiceFinancialSnapshot,
  loadInvoiceFinancialSnapshots,
} from "./invoice-snapshot.server";
import {
  canIssueReplacementInvoice,
  getInvoicedMetaByOrderGids,
  loadInvoicesForOrder,
  markOrderInvoicedWithSnapshot,
  orderHasDeletedInvoiceHistory,
} from "./order-invoice-status.server";
import {
  InvoiceLinkAmbiguousError,
  resolveInvoiceLinkTarget,
} from "./invoice-lifecycle.server";
import { invalidateSalesOrdersCache } from "./sales-orders.server";
import {
  adaptDocumentForCreditNote,
  type SalesOrderDocumentData,
} from "./sales-order-document";
import {
  getCreditNoteMetaByInvoiceId,
  getCreditNoteMetaByOrderGids,
} from "./order-credit-note-status.server";

type AdminClient = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

const issuanceInFlight = new Map<string, Promise<string>>();

function issuanceKey(shop: string, orderGid: string) {
  return `${shop}|${orderGid}`;
}

async function fetchCurrentSalesOrderForInvoice(
  admin: AdminClient,
  shop: string,
  orderGid: string,
) {
  invalidateSalesOrderDocumentCache(shop, orderGid);
  return fetchSalesOrderDocument(admin, orderGid, {
    shop,
    bypassCache: true,
    dataPolicy: "current-sales-order",
  });
}

/**
 * Convert a Sales Order to an issued invoice using the latest current Shopify
 * mapping, then persist an immutable financial snapshot.
 *
 * Already-issued invoices are returned as-is. Legacy invoices without a
 * snapshot are not reconstructed from today's Shopify order.
 */
export async function issueInvoiceFromCurrentSalesOrder(args: {
  admin: AdminClient;
  shop: string;
  orderGid: string;
  allowReplacement?: boolean;
  correctionReason?: string;
  automatic?: boolean;
}): Promise<string> {
  const key = issuanceKey(args.shop, args.orderGid);
  const existingFlight = issuanceInFlight.get(key);
  if (existingFlight) return existingFlight;

  const flight = issueInvoiceFromCurrentSalesOrderOnce(args).finally(() => {
    issuanceInFlight.delete(key);
  });
  issuanceInFlight.set(key, flight);
  return flight;
}

async function issueInvoiceFromCurrentSalesOrderOnce(args: {
  admin: AdminClient;
  shop: string;
  orderGid: string;
  allowReplacement?: boolean;
  correctionReason?: string;
  automatic?: boolean;
}): Promise<string> {
  const shop = args.shop.trim();
  const orderGid = args.orderGid.trim();
  if (!shop || !orderGid) {
    throw new InvoiceIssuanceError(
      "missing-identity",
      "Shop and order are required to convert an invoice.",
      400,
    );
  }

  const history = await loadInvoicesForOrder(shop, orderGid);
  if (
    args.automatic === true &&
    history.length === 0 &&
    (await orderHasDeletedInvoiceHistory(shop, orderGid))
  ) {
    return "";
  }
  const existingMeta = await getInvoicedMetaByOrderGids(shop, [orderGid]);
  const existing = existingMeta.get(orderGid);
  const existingSnapshot = await loadInvoiceFinancialSnapshot(
    shop,
    orderGid,
    existing?.id,
  );
  const replacement = await canIssueReplacementInvoice(shop, orderGid);
  const wantsReplacement =
    args.allowReplacement === true && history.length > 0 && replacement.allowed;

  if (!wantsReplacement && existing?.documentNumber && existingSnapshot) {
    return existing.documentNumber;
  }
  if (!wantsReplacement && existing?.documentNumber && !existingSnapshot) {
    // Issued before snapshot support, or snapshot storage is not migrated yet.
    // Do not rebuild historical invoices from the current Shopify order.
    return existing.documentNumber;
  }
  if (history.length > 0 && !replacement.allowed) {
    if (existing?.documentNumber) return existing.documentNumber;
    throw new InvoiceIssuanceError("replacement-blocked", replacement.reason, 409);
  }
  if (history.length > 0 && !args.allowReplacement) {
    if (existing?.documentNumber) return existing.documentNumber;
    throw new InvoiceIssuanceError(
      "replacement-requires-authorization",
      "A replacement invoice must be issued explicitly after the original invoice is voided or credited.",
      409,
    );
  }

  if (!(await invoiceSnapshotStoreReady())) {
    throw new InvoiceIssuanceError(
      "snapshot-store-unavailable",
      "Invoice snapshot storage is not available. Apply the additive invoice snapshot migration before converting.",
      503,
    );
  }

  let current: SalesOrderDocumentData | null;
  try {
    current = await fetchCurrentSalesOrderForInvoice(
      args.admin,
      shop,
      orderGid,
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Shopify order could not be loaded for invoice conversion.";
    throw new InvoiceIssuanceError("shopify-fetch-failed", message, 502);
  }

  assertInvoiceDocumentIssuable(current);

  const { assertInvoiceIssuanceAllowed } = await import(
    "./invoice-numbering-mode.server"
  );
  const issuanceGate = await assertInvoiceIssuanceAllowed({
    shop,
    orderGid,
    admin: args.admin,
    automatic: args.automatic === true,
    source: args.automatic === true ? "automatic" : "manual",
    clientClaimedTestOrder: current.shopifyTestOrder,
  });

  const snapshot = captureInvoiceFinancialSnapshot({
    shop,
    orderGid,
    document: {
      ...current,
      // Server-verified Order.test wins; never trust spoofed client flags.
      shopifyTestOrder: issuanceGate.shopifyTestOrder,
    },
  });

  const documentNumber = await markOrderInvoicedWithSnapshot(
    shop,
    orderGid,
    snapshot,
    {
      allowReplacement: args.allowReplacement === true,
      correctionReason:
        args.correctionReason ||
        (wantsReplacement ? replacement.reason : undefined),
    },
  );
  if (!documentNumber) {
    throw new InvoiceIssuanceError(
      "number-allocation-failed",
      "Invoice number could not be allocated.",
      500,
    );
  }

  const issuedMeta = await getInvoicedMetaByOrderGids(shop, [orderGid]);
  const stored = await loadInvoiceFinancialSnapshot(
    shop,
    orderGid,
    issuedMeta.get(orderGid)?.id,
  );
  if (!stored) {
    const racedMeta = await getInvoicedMetaByOrderGids(shop, [orderGid]);
    const raced = racedMeta.get(orderGid);
    // A concurrent winner may be a legacy invoice that must not be rewritten.
    if (raced?.documentNumber) return raced.documentNumber;
    throw new InvoiceIssuanceError(
      "snapshot-persist-failed",
      "Invoice issuance rolled back because the financial snapshot was not saved.",
      500,
    );
  }

  invalidateSalesOrderDocumentCache(shop, orderGid);
  invalidateSalesOrdersCache(shop);
  return documentNumber;
}

/** Render an issued invoice from its snapshot, or from legacy historical mapping. */
export async function loadIssuedInvoiceDocument(
  admin: AdminClient,
  orderGid: string,
  options: { shop: string; bypassCache?: boolean; invoiceId?: string | null },
): Promise<SalesOrderDocumentData | null> {
  const resolution = await resolveInvoiceLinkTarget(
    options.shop,
    orderGid,
    options.invoiceId,
  );
  if (resolution.status === "ambiguous") {
    throw new InvoiceLinkAmbiguousError(resolution.invoices);
  }
  const requested = resolution.status === "found" ? resolution.invoice : null;
  if (resolution.status === "missing" || (options.invoiceId && !requested)) {
    return null;
  }
  const snapshot = await loadInvoiceFinancialSnapshot(
    options.shop,
    orderGid,
    requested?.id,
  );
  if (!snapshot) {
    return fetchSalesOrderDocument(admin, orderGid, {
      shop: options.shop,
      bypassCache: options.bypassCache,
      dataPolicy: "issued-invoice",
    });
  }

  let live: SalesOrderDocumentData | null = null;
  try {
    live = await fetchSalesOrderDocument(admin, orderGid, {
      shop: options.shop,
      bypassCache: true,
      dataPolicy: "current-sales-order",
    });
  } catch {
    live = await fetchSalesOrderDocument(admin, orderGid, {
      shop: options.shop,
      bypassCache: true,
      dataPolicy: "issued-invoice",
    });
  }
  const rendered = applyInvoiceFinancialSnapshot(live, snapshot);
  const scoped: SalesOrderDocumentData = {
    ...rendered,
    numberingScope:
      requested?.numberingScope === "test"
        ? "test"
        : rendered.numberingScope === "test"
          ? "test"
          : "live",
    shopifyTestOrder:
      requested?.numberingScope === "test"
        ? true
        : rendered.shopifyTestOrder,
  };
  if (!requested?.id) return scoped;
  const { invoiceCreditedAmount } = await import("./invoice-lifecycle.server");
  const { applyIssuedCreditNotesToOutstanding } = await import(
    "./invoice-financial-snapshot"
  );
  const credited = await invoiceCreditedAmount(options.shop, requested.id);
  return applyIssuedCreditNotesToOutstanding(scoped, credited, snapshot);
}

export async function loadIssuedCreditNoteDocument(
  admin: AdminClient,
  orderGid: string,
  options: { shop: string; invoiceId?: string | null },
): Promise<SalesOrderDocumentData | null> {
  const resolution = await resolveInvoiceLinkTarget(
    options.shop,
    orderGid,
    options.invoiceId,
  );
  if (resolution.status === "ambiguous") {
    throw new InvoiceLinkAmbiguousError(resolution.invoices);
  }
  const invoiceMeta = resolution.status === "found" ? resolution.invoice : null;
  if (options.invoiceId && !invoiceMeta) {
    return null;
  }
  const credit = invoiceMeta?.id
    ? await getCreditNoteMetaByInvoiceId(options.shop, invoiceMeta.id)
    : (await getCreditNoteMetaByOrderGids(options.shop, [orderGid])).get(orderGid) ??
      null;
  if (!credit) return null;
  const invoice = await loadIssuedInvoiceDocument(admin, orderGid, {
    shop: options.shop,
    invoiceId: credit.invoiceId || invoiceMeta?.id,
  });
  if (!invoice) return null;
  const creditAmount = credit.creditAmount || invoice.total;
  const adapted = adaptDocumentForCreditNote(
    {
      ...invoice,
      refundedAmount: creditAmount,
    },
    null,
  );
  return {
    ...adapted,
    documentNumber: credit.documentNumber || adapted.documentNumber,
    orderNote: credit.reason || adapted.orderNote,
  };
}

export async function overlayInvoiceSnapshotListTotals<
  T extends {
    id: string;
    total: string;
    balanceDue?: string;
    paymentStatusKey?: string;
  },
>(shop: string, orders: T[]): Promise<T[]> {
  const snapshots = await loadInvoiceFinancialSnapshots(
    shop,
    orders.map((order) => order.id),
  );
  if (snapshots.size === 0) return orders;

  return orders.map((order) => {
    const snapshot = snapshots.get(order.id);
    if (!snapshot) return order;
    const status = String(order.paymentStatusKey || "").toUpperCase();
    const settled = status === "PAID" || status === "REFUNDED" || status === "VOIDED";
    let formatter: Intl.NumberFormat | null = null;
    try {
      formatter = new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: snapshot.currencyCode,
      });
    } catch {
      formatter = null;
    }
    const snapshotTotal = formatter
      ? formatter.format(Number(snapshot.total))
      : snapshot.total;
    const liveTotalMatches = order.total === snapshotTotal;
    const invoiceBalance = settled
      ? "0.00"
      : liveTotalMatches && order.balanceDue
        ? order.balanceDue
        : snapshot.issueBalanceDue;
    if (!formatter) {
      return {
        ...order,
        total: snapshot.total,
        ...(order.balanceDue != null ? { balanceDue: invoiceBalance } : {}),
      };
    }
    return {
      ...order,
      total: snapshotTotal,
      ...(order.balanceDue != null
        ? {
            balanceDue:
              invoiceBalance === order.balanceDue && liveTotalMatches
                ? order.balanceDue
                : formatter.format(Number(invoiceBalance)),
          }
        : {}),
    };
  });
}

export { InvoiceIssuanceError };
