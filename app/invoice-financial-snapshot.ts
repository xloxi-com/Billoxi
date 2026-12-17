/**
 * Immutable issued-invoice financial snapshot helpers.
 *
 * Newly issued invoices capture current Shopify Sales Order values.
 * Later Shopify edits must not rewrite those financial fields.
 * Payment status may still overlay from the live order.
 */

import { moneyEquals, moneyGreaterThan, subtractMoney } from "./money";
import type { SalesOrderDocumentData } from "./sales-order-document";

export const INVOICE_SNAPSHOT_VERSION = 1;

export type InvoiceFinancialSnapshot = {
  version: number;
  shop: string;
  orderGid: string;
  salesOrderName: string;
  capturedAt: string;
  currencyCode: string;
  billing: SalesOrderDocumentData["billing"];
  shipping: SalesOrderDocumentData["shipping"];
  customer: SalesOrderDocumentData["customer"];
  customerName: string;
  email: string | null;
  phone: string | null;
  lineItems: SalesOrderDocumentData["lineItems"];
  subtotal: string;
  discount: string;
  shippingPrice: string;
  tax: string;
  total: string;
  taxSummary: SalesOrderDocumentData["taxSummary"];
  issuePaidAmount: string;
  issueBalanceDue: string;
  issueRefundedAmount: string;
  issueFinancialStatus: string | null;
  /**
   * Shopify Order.test captured at issuance.
   * true = verified test order, false = genuine order, null/absent = unknown.
   */
  shopifyTestOrder?: boolean | null;
};

export class InvoiceIssuanceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 409) {
    super(message);
    this.name = "InvoiceIssuanceError";
    this.code = code;
    this.status = status;
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function assertInvoiceDocumentIssuable(
  document: SalesOrderDocumentData | null,
): asserts document is SalesOrderDocumentData {
  if (!document) {
    throw new InvoiceIssuanceError(
      "order-not-found",
      "Shopify order could not be loaded for invoice conversion.",
      404,
    );
  }
  if (document.reconciliationFailed) {
    throw new InvoiceIssuanceError(
      "reconciliation-failed",
      "Invoice totals do not reconcile with the current Shopify order. Wait for automatic sync to finish, then retry.",
    );
  }
  if (!document.lineItems.length) {
    throw new InvoiceIssuanceError(
      "no-billable-lines",
      "This order has no current billable products to invoice.",
    );
  }
  if (!document.total || !document.currencyCode) {
    throw new InvoiceIssuanceError(
      "missing-totals",
      "Current Shopify totals are incomplete. Invoice conversion was blocked.",
    );
  }
}

export function captureInvoiceFinancialSnapshot(args: {
  shop: string;
  orderGid: string;
  document: SalesOrderDocumentData;
  capturedAt?: string;
}): InvoiceFinancialSnapshot {
  assertInvoiceDocumentIssuable(args.document);
  return {
    version: INVOICE_SNAPSHOT_VERSION,
    shop: args.shop,
    orderGid: args.orderGid,
    salesOrderName: args.document.name,
    capturedAt: args.capturedAt || new Date().toISOString(),
    currencyCode: args.document.currencyCode,
    billing: cloneJson(args.document.billing),
    shipping: cloneJson(args.document.shipping),
    customer: cloneJson(args.document.customer),
    customerName: args.document.customerName,
    email: args.document.email,
    phone: args.document.phone,
    lineItems: cloneJson(args.document.lineItems),
    subtotal: args.document.subtotal,
    discount: args.document.discount,
    shippingPrice: args.document.shippingPrice,
    tax: args.document.tax,
    total: args.document.total,
    taxSummary: cloneJson(args.document.taxSummary),
    issuePaidAmount: args.document.paidAmount,
    issueBalanceDue: args.document.balanceDue,
    issueRefundedAmount: args.document.refundedAmount,
    issueFinancialStatus: args.document.financialStatus ?? null,
    shopifyTestOrder:
      args.document.shopifyTestOrder === true
        ? true
        : args.document.shopifyTestOrder === false
          ? false
          : null,
  };
}

export function parseInvoiceFinancialSnapshot(
  value: unknown,
): InvoiceFinancialSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const snapshot = value as Partial<InvoiceFinancialSnapshot>;
  if (snapshot.version !== INVOICE_SNAPSHOT_VERSION) return null;
  if (!snapshot.shop || !snapshot.orderGid || !snapshot.total) return null;
  if (!Array.isArray(snapshot.lineItems)) return null;
  return snapshot as InvoiceFinancialSnapshot;
}

export function invoiceSnapshotBelongsTo(
  snapshot: InvoiceFinancialSnapshot,
  shop: string,
  orderGid: string,
): boolean {
  return snapshot.shop === shop && snapshot.orderGid === orderGid;
}

function invoiceOutstandingFromPaid(
  snapshot: InvoiceFinancialSnapshot,
  paidAmount: string,
): string {
  const computedBalance =
    subtractMoney(snapshot.total, paidAmount || "0", snapshot.currencyCode) ??
    snapshot.issueBalanceDue;
  return computedBalance.startsWith("-") ? "0.00" : computedBalance;
}

export function applyIssuedCreditNotesToOutstanding(
  document: SalesOrderDocumentData,
  creditedAmount: string,
  snapshot: InvoiceFinancialSnapshot,
): SalesOrderDocumentData {
  const credited = creditedAmount || "0.00";
  if (!moneyGreaterThan(credited, "0.00", snapshot.currencyCode)) {
    return document;
  }
  const refundedSinceIssue =
    subtractMoney(
      document.refundedAmount || "0.00",
      snapshot.issueRefundedAmount || "0.00",
      snapshot.currencyCode,
    ) || "0.00";
  const unappliedCredit = moneyGreaterThan(
    credited,
    refundedSinceIssue,
    snapshot.currencyCode,
  )
    ? subtractMoney(credited, refundedSinceIssue, snapshot.currencyCode) ||
      credited
    : "0.00";
  const nextBalance =
    subtractMoney(document.balanceDue || "0.00", unappliedCredit, snapshot.currencyCode) ||
    "0.00";
  return {
    ...document,
    balanceDue: nextBalance.startsWith("-") ? "0.00" : nextBalance,
  };
}

export function applyInvoiceFinancialSnapshot(
  live: SalesOrderDocumentData | null,
  snapshot: InvoiceFinancialSnapshot,
): SalesOrderDocumentData {
  const base = live ? { ...live } : snapshotDocumentFallback(snapshot);
  const currencyMatches =
    !live || live.currencyCode === snapshot.currencyCode;
  const orderTotalMatches =
    Boolean(live) &&
    currencyMatches &&
    moneyEquals(live!.total, snapshot.total, snapshot.currencyCode);
  const receivedCoversInvoice =
    Boolean(live) &&
    currencyMatches &&
    (moneyEquals(live!.paidAmount, snapshot.total, snapshot.currencyCode) ||
      moneyGreaterThan(live!.paidAmount, snapshot.total, snapshot.currencyCode));

  let paidAmount = snapshot.issuePaidAmount;
  let refundedAmount = snapshot.issueRefundedAmount;
  let financialStatus = snapshot.issueFinancialStatus;
  let balanceDue = snapshot.issueBalanceDue;
  let syncLimitation: string | undefined;

  if (!live) {
    // Keep issuance payment fields when the live order cannot be loaded.
  } else if (!currencyMatches) {
    syncLimitation =
      "Shopify currency changed after invoice issuance. Invoice outstanding is held at issuance because later payments cannot be reliably attributed to this invoice.";
  } else if (orderTotalMatches) {
    paidAmount = live.paidAmount;
    refundedAmount = live.refundedAmount;
    financialStatus = live.financialStatus ?? snapshot.issueFinancialStatus;
    balanceDue = invoiceOutstandingFromPaid(snapshot, paidAmount);
  } else if (receivedCoversInvoice) {
    paidAmount = live.paidAmount;
    refundedAmount = live.refundedAmount;
    financialStatus = live.financialStatus ?? snapshot.issueFinancialStatus;
    balanceDue = "0.00";
    syncLimitation =
      "Shopify order totals changed after invoice issuance. Received payments cover the original invoice total, so outstanding is zero. The invoice total itself is unchanged.";
  } else {
    const refundsIncreased =
      moneyGreaterThan(
        live.refundedAmount || "0",
        snapshot.issueRefundedAmount || "0",
        snapshot.currencyCode,
      ) ||
      ["REFUNDED", "PARTIALLY_REFUNDED"].includes(
        String(live.financialStatus || "").toUpperCase(),
      );
    if (refundsIncreased) {
      paidAmount = live.paidAmount;
      refundedAmount = live.refundedAmount;
      financialStatus = live.financialStatus ?? snapshot.issueFinancialStatus;
      balanceDue = invoiceOutstandingFromPaid(snapshot, paidAmount);
    } else {
      syncLimitation =
        "Shopify order totals changed after invoice issuance. Later payments cannot be reliably attributed to this invoice, so outstanding is held at the last attributable invoice balance.";
    }
  }

  return {
    ...base,
    id: snapshot.orderGid,
    name: snapshot.salesOrderName || base.name,
    billing: cloneJson(snapshot.billing),
    shipping: cloneJson(snapshot.shipping),
    customer: cloneJson(snapshot.customer),
    customerName: snapshot.customerName,
    email: snapshot.email,
    phone: snapshot.phone,
    lineItems: cloneJson(snapshot.lineItems),
    subtotal: snapshot.subtotal,
    discount: snapshot.discount,
    shippingPrice: snapshot.shippingPrice,
    tax: snapshot.tax,
    total: snapshot.total,
    taxSummary: cloneJson(snapshot.taxSummary),
    currencyCode: snapshot.currencyCode,
    paidAmount,
    refundedAmount,
    financialStatus,
    balanceDue,
    reconciliationFailed: false,
    syncWarning: undefined,
    syncLimitation,
  };
}

function snapshotDocumentFallback(
  snapshot: InvoiceFinancialSnapshot,
): SalesOrderDocumentData {
  return {
    id: snapshot.orderGid,
    name: snapshot.salesOrderName,
    createdAt: snapshot.capturedAt,
    expectedShipmentDate: "",
    paymentMethod: "",
    email: snapshot.email,
    phone: snapshot.phone,
    customerId: null,
    customerName: snapshot.customerName,
    billing: cloneJson(snapshot.billing),
    shipping: cloneJson(snapshot.shipping),
    customer: cloneJson(snapshot.customer),
    terms: "Due on Receipt",
    orderNote: "",
    lineItems: cloneJson(snapshot.lineItems),
    subtotal: snapshot.subtotal,
    discount: snapshot.discount,
    shippingPrice: snapshot.shippingPrice,
    tax: snapshot.tax,
    total: snapshot.total,
    paidAmount: snapshot.issuePaidAmount,
    balanceDue: snapshot.issueBalanceDue,
    refundedAmount: snapshot.issueRefundedAmount,
    financialStatus: snapshot.issueFinancialStatus,
    currencyCode: snapshot.currencyCode,
    taxSummary: cloneJson(snapshot.taxSummary),
  };
}

export function invoiceSnapshotListTotal(
  snapshot: InvoiceFinancialSnapshot,
): { amount: string; currencyCode: string } {
  return {
    amount: snapshot.total,
    currencyCode: snapshot.currencyCode,
  };
}
