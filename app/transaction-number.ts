import type { NumberSeriesEntry, NumberSeriesModuleId } from "./number-series";

export const DOCUMENT_NUMBER_TYPES: NumberSeriesModuleId[] = [
  "sales-order",
  "invoice",
  "draft",
  "return",
  "credit-note",
  "packing-slip",
];

export type DocumentNumberLifecycleStatus =
  | "reserved"
  | "issued"
  | "voided"
  | "archived"
  | "deleted-draft"
  | "deleted"
  | "released";

export const CLAIMED_DOCUMENT_NUMBER_STATUSES: DocumentNumberLifecycleStatus[] = [
  "reserved",
  "issued",
  "voided",
  "archived",
];

export function isClaimedDocumentNumberStatus(
  status: string | null | undefined,
): boolean {
  const value = (status || "issued").trim();
  return (
    value === "reserved" ||
    value === "issued" ||
    value === "voided" ||
    value === "archived" ||
    value === "credited"
  );
}

export function seriesKeyFromEntry(entry: Pick<NumberSeriesEntry, "prefix" | "suffix">): string {
  return `${entry.prefix ?? ""}\u001f${entry.suffix ?? ""}`;
}

export function documentNumberLockKey(
  shop: string,
  documentType: NumberSeriesModuleId,
  seriesKey: string,
): string {
  return `billoxi-number:${shop}:${documentType}:${seriesKey}`;
}

export function maxProtectedSequence(
  ...candidates: Array<number | null | undefined>
): number | null {
  let last: number | null = null;
  for (const candidate of candidates) {
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) continue;
    const value = Math.floor(candidate);
    if (value < 0) continue;
    last = last == null ? value : Math.max(last, value);
  }
  return last;
}

export function defaultNextSequence(
  startingNumber: string,
  lastAllocatedSequence: number | null,
): number {
  const startAt = Number.parseInt(startingNumber, 10);
  const start = Number.isFinite(startAt) && startAt >= 0 ? startAt : 1;
  if (lastAllocatedSequence == null) return start;
  return Math.max(start, lastAllocatedSequence + 1);
}

export function isAdvancedSequenceFloor(
  nextSequence: number | null | undefined,
  startingNumber: string,
  lastAllocatedSequence: number | null,
): boolean {
  if (typeof nextSequence !== "number" || !Number.isFinite(nextSequence)) {
    return false;
  }
  return Math.floor(nextSequence) > defaultNextSequence(startingNumber, lastAllocatedSequence);
}

export function rejectSequenceBelowFloor(args: {
  requested: number;
  lastAllocated: number | null;
  documentNumberFor: (sequence: number) => string;
}): string | null {
  if (args.lastAllocated == null) return null;
  if (args.requested > args.lastAllocated) return null;
  const used = args.documentNumberFor(args.requested);
  const min = args.documentNumberFor(args.lastAllocated + 1);
  return `${used} is already used. Enter ${min} or higher.`;
}
