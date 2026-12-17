/**
 * Explicit document data policies.
 *
 * Sales orders and issued accounting documents share one Shopify order fetch.
 * Mapping must follow the document type so current-order quantities never
 * overwrite historical invoice, credit-note, packing-slip, or return behavior.
 */

export type DocumentDataPolicy =
  | "current-sales-order"
  | "draft-invoice"
  | "issued-invoice"
  | "credit-note"
  | "packing-slip"
  | "return-document";

export type DocumentModeLike =
  | "sales-order"
  | "invoice"
  | "credit-note"
  | "packing-slip"
  | "return"
  | "draft";

export function resolveDocumentDataPolicy(
  mode: DocumentModeLike,
): DocumentDataPolicy {
  switch (mode) {
    case "sales-order":
      return "current-sales-order";
    case "draft":
      return "draft-invoice";
    case "invoice":
      return "issued-invoice";
    case "credit-note":
      return "credit-note";
    case "packing-slip":
      return "packing-slip";
    case "return":
      return "return-document";
    default:
      return "issued-invoice";
  }
}

/**
 * Current Shopify mapping is used for live Sales Orders and draft invoices.
 * Issued invoices render from a captured snapshot, or from historical mapping
 * when no snapshot exists.
 */
export function usesCurrentSalesOrderMapping(
  policy: DocumentDataPolicy | undefined,
): boolean {
  return policy === "current-sales-order" || policy === "draft-invoice";
}

/**
 * Default remains historical so invoice/packing/credit/return callers that omit
 * a policy keep existing issued-document behavior.
 */
export function resolveFetchDocumentDataPolicy(options?: {
  dataPolicy?: DocumentDataPolicy;
  asCreditNote?: boolean;
  asReturn?: boolean;
}): DocumentDataPolicy {
  if (options?.asCreditNote) return "credit-note";
  if (options?.asReturn) return "return-document";
  return options?.dataPolicy ?? "issued-invoice";
}
