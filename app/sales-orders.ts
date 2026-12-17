/** Shared sales-order list view config (safe for client + server). */

/** Sentinel for app-owned Invoiced view (not a Shopify search term). */
export const INVOICED_VIEW_QUERY = "__invoiced__";

export const SALES_ORDER_VIEWS = [
  { id: "all", label: "All", query: "" },
  { id: "unpaid", label: "Unpaid", query: "financial_status:unpaid" },
  { id: "paid", label: "Paid", query: "financial_status:paid" },
  { id: "voided", label: "Voided", query: "financial_status:voided" },
  { id: "invoiced", label: "Invoiced", query: INVOICED_VIEW_QUERY },
  { id: "open", label: "Open", query: "status:open" },
] as const;

export type SalesOrderViewId = (typeof SALES_ORDER_VIEWS)[number]["id"];

export const INVOICED_VIEW_INDEX = SALES_ORDER_VIEWS.findIndex(
  (view) => view.id === "invoiced",
);

export const VIEW_QUERIES = SALES_ORDER_VIEWS.map((view) => view.query);

/** Invoice list tabs — filter by payment status (list is already invoiced-only). */
export const INVOICE_LIST_VIEWS = [
  { id: "all", label: "All", payment: "" },
  { id: "unpaid", label: "Unpaid", payment: "unpaid" },
  { id: "paid", label: "Paid", payment: "paid" },
  { id: "voided", label: "Voided", payment: "voided" },
  { id: "refunded", label: "Refunded", payment: "refunded" },
] as const;

/** Draft list tabs — Shopify DraftOrder status filters. */
export const DRAFT_LIST_VIEWS = [
  { id: "all", label: "All", payment: "" },
  { id: "open", label: "Open", payment: "open" },
  { id: "invoice_sent", label: "Invoice sent", payment: "invoice_sent" },
  { id: "completed", label: "Completed", payment: "completed" },
] as const;

/** Credit note list tabs — payment filters without an invoice archive view. */
export const CREDIT_NOTE_LIST_VIEWS = [
  { id: "all", label: "All", payment: "" },
  { id: "unpaid", label: "Unpaid", payment: "unpaid" },
  { id: "paid", label: "Paid", payment: "paid" },
  { id: "voided", label: "Voided", payment: "voided" },
  { id: "refunded", label: "Refunded", payment: "refunded" },
] as const;

/** Packing slip list tabs — fulfillment-focused. */
export const PACKING_SLIP_LIST_VIEWS = [
  { id: "all", label: "All", fulfillment: "" },
  { id: "unfulfilled", label: "Unfulfilled", fulfillment: "unfulfilled" },
  { id: "partial", label: "Partial", fulfillment: "partially_fulfilled" },
  { id: "fulfilled", label: "Fulfilled", fulfillment: "fulfilled" },
] as const;

/** Return list tabs — simple all view. */
export const RETURN_LIST_VIEWS = [
  { id: "all", label: "All", fulfillment: "" },
] as const;
