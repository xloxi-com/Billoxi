import {
  parseNumberSeriesSequence,
  type NumberSeriesEntry,
} from "./number-series";

function maxSequence(
  current: number | null,
  candidate: number | null | undefined,
): number | null {
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) {
    return current;
  }
  const value = Math.floor(candidate);
  if (value < 0) return current;
  return current == null ? value : Math.max(current, value);
}

export function highestParsedInvoiceSequence(
  documentNumbers: Array<string | null | undefined>,
  entry: NumberSeriesEntry,
): { last: number | null; unparsed: string[] } {
  let last: number | null = null;
  const unparsed: string[] = [];
  for (const documentNumber of documentNumbers) {
    const value = documentNumber?.trim();
    if (!value) continue;
    const parsed = parseNumberSeriesSequence(value, entry);
    if (parsed == null) {
      unparsed.push(value);
      continue;
    }
    last = maxSequence(last, parsed);
  }
  return { last, unparsed };
}

export function resolveProtectedInvoiceLastSequence(args: {
  highWater?: number | null;
  invoiceRecords?: number | null;
  eventLogs?: number | null;
  seriesNextSequence?: number | null;
}): number | null {
  const seriesLast =
    typeof args.seriesNextSequence === "number" &&
    Number.isFinite(args.seriesNextSequence) &&
    args.seriesNextSequence > 0
      ? Math.floor(args.seriesNextSequence) - 1
      : null;
  return [
    args.highWater ?? null,
    args.invoiceRecords ?? null,
    args.eventLogs ?? null,
    seriesLast,
  ].reduce<number | null>(
    (current, candidate) => maxSequence(current, candidate),
    null,
  );
}

export function nextSafeInvoiceSequence(
  lastAllocatedSequence: number | null,
  startingNumber: string,
  seriesNextSequence?: number | null,
): number {
  const startAt = Number.parseInt(startingNumber, 10);
  const start = Number.isFinite(startAt) && startAt >= 0 ? startAt : 1;
  const fromLast =
    lastAllocatedSequence == null ? start : lastAllocatedSequence + 1;
  const seeded =
    typeof seriesNextSequence === "number" &&
    Number.isFinite(seriesNextSequence) &&
    seriesNextSequence >= 0
      ? Math.floor(seriesNextSequence)
      : null;
  if (seeded == null) return Math.max(start, fromLast);
  return Math.max(start, fromLast, seeded);
}
