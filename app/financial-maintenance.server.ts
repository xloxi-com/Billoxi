import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import prisma from "./db.server";

export const FINANCIAL_MAINTENANCE_MESSAGE =
  "Financial writes are paused for maintenance. This action was not completed.";

export type FinancialMaintenanceMode =
  | "normal"
  | "financial_write_pause"
  | "read_only"
  | "completing";

const FINANCIAL_MODES = new Set<FinancialMaintenanceMode>([
  "normal",
  "financial_write_pause",
  "read_only",
  "completing",
]);

const LEASE_TTL_MS = 5 * 60 * 1000;
const writeContext = new AsyncLocalStorage<boolean>();

export class FinancialMaintenanceError extends Error {
  status = 503;
  constructor(message = FINANCIAL_MAINTENANCE_MESSAGE) {
    super(message);
    this.name = "FinancialMaintenanceError";
  }
}

function isMissingMaintenanceRelation(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /relation .*(FinancialMaintenanceState|FinancialWriteLease|FinancialWebhookInbox).* does not exist|42P01/i.test(
    message,
  );
}

function normalizeMode(value: string | null | undefined): FinancialMaintenanceMode {
  if (value && FINANCIAL_MODES.has(value as FinancialMaintenanceMode)) {
    return value as FinancialMaintenanceMode;
  }
  return "normal";
}

export function financialWritesArePaused(mode: FinancialMaintenanceMode) {
  return mode !== "normal";
}

export async function getFinancialMaintenanceMode(): Promise<FinancialMaintenanceMode> {
  try {
    const rows = await prisma.$queryRaw<Array<{ mode: string }>>`
      SELECT mode
      FROM "FinancialMaintenanceState"
      WHERE id = 'global'
      LIMIT 1
    `;
    return normalizeMode(rows[0]?.mode);
  } catch (error) {
    if (isMissingMaintenanceRelation(error)) return "normal";
    throw error;
  }
}

export async function setFinancialMaintenanceMode(
  mode: FinancialMaintenanceMode,
): Promise<FinancialMaintenanceMode> {
  if (!FINANCIAL_MODES.has(mode)) {
    throw new Error("Unknown financial maintenance mode");
  }
  await prisma.$executeRaw`
    INSERT INTO "FinancialMaintenanceState" (id, mode, "updatedAt", "drainRequestedAt")
    VALUES (
      'global',
      ${mode},
      CURRENT_TIMESTAMP,
      ${mode === "normal" ? null : new Date()}
    )
    ON CONFLICT (id) DO UPDATE SET
      mode = EXCLUDED.mode,
      "updatedAt" = CURRENT_TIMESTAMP,
      "drainRequestedAt" = EXCLUDED."drainRequestedAt"
  `;
  return mode;
}

export async function countActiveFinancialWriteLeases(): Promise<number> {
  try {
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count
      FROM "FinancialWriteLease"
      WHERE "expiresAt" > CURRENT_TIMESTAMP
    `;
    return rows[0]?.count ?? 0;
  } catch (error) {
    if (isMissingMaintenanceRelation(error)) return 0;
    throw error;
  }
}

export async function waitForFinancialWriteDrain(options?: {
  pollMs?: number;
  timeoutMs?: number;
}): Promise<{ drained: boolean; remaining: number }> {
  const pollMs = options?.pollMs ?? 50;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const started = Date.now();
  let remaining = await countActiveFinancialWriteLeases();
  while (remaining > 0) {
    if (Date.now() - started >= timeoutMs) {
      return { drained: false, remaining };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    remaining = await countActiveFinancialWriteLeases();
  }
  return { drained: true, remaining: 0 };
}

export async function activateFinancialWritePause(options?: {
  pollMs?: number;
  timeoutMs?: number;
}): Promise<{
  mode: FinancialMaintenanceMode;
  drained: boolean;
  remaining: number;
}> {
  await setFinancialMaintenanceMode("financial_write_pause");
  const drain = await waitForFinancialWriteDrain(options);
  if (!drain.drained) {
    throw new FinancialMaintenanceError(
      "Financial writes are still draining. Schema migration was not started.",
    );
  }
  return { mode: "financial_write_pause", ...drain };
}

export async function activateReadOnlyFinancialAccess(options?: {
  pollMs?: number;
  timeoutMs?: number;
}): Promise<{
  mode: FinancialMaintenanceMode;
  drained: boolean;
  remaining: number;
}> {
  await setFinancialMaintenanceMode("read_only");
  const drain = await waitForFinancialWriteDrain(options);
  if (!drain.drained) {
    throw new FinancialMaintenanceError(
      "Financial writes are still draining. Read-only maintenance was not confirmed.",
    );
  }
  return { mode: "read_only", ...drain };
}

export async function completeFinancialMaintenance(): Promise<FinancialMaintenanceMode> {
  await setFinancialMaintenanceMode("completing");
  const drain = await waitForFinancialWriteDrain();
  if (!drain.drained) {
    throw new FinancialMaintenanceError(
      "Financial writes are still draining. Maintenance was not completed.",
    );
  }
  const mode = await setFinancialMaintenanceMode("normal");
  const { replayPendingFinancialWebhooks } = await import(
    "./financial-webhook-inbox.server"
  );
  await replayPendingFinancialWebhooks({ limit: 50 });
  return mode;
}

async function acquireFinancialWriteLease(shop: string, operation: string) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ mode: string }>>`
      SELECT mode
      FROM "FinancialMaintenanceState"
      WHERE id = 'global'
      FOR SHARE
    `;
    const mode = normalizeMode(rows[0]?.mode);
    if (financialWritesArePaused(mode)) {
      throw new FinancialMaintenanceError();
    }
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + LEASE_TTL_MS);
    await tx.$executeRaw`
      INSERT INTO "FinancialWriteLease" (id, shop, operation, "startedAt", "expiresAt")
      VALUES (${id}, ${shop}, ${operation}, CURRENT_TIMESTAMP, ${expiresAt})
    `;
    return id;
  });
}

async function releaseFinancialWriteLease(id: string) {
  try {
    await prisma.$executeRaw`
      DELETE FROM "FinancialWriteLease"
      WHERE id = ${id}
    `;
  } catch {
    // Lease expiry still unblocks the drain barrier.
  }
}

export async function withFinancialWrite<T>(
  shop: string,
  operation: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (writeContext.getStore()) {
    return fn();
  }

  const mode = await getFinancialMaintenanceMode();
  if (financialWritesArePaused(mode)) {
    throw new FinancialMaintenanceError();
  }

  let leaseId: string | null = null;
  try {
    leaseId = await acquireFinancialWriteLease(shop, operation);
  } catch (error) {
    if (error instanceof FinancialMaintenanceError) throw error;
    if (!isMissingMaintenanceRelation(error)) throw error;
  }

  try {
    const modeAfterLease = await getFinancialMaintenanceMode();
    if (financialWritesArePaused(modeAfterLease)) {
      throw new FinancialMaintenanceError();
    }
    return await writeContext.run(true, fn);
  } finally {
    if (leaseId) await releaseFinancialWriteLease(leaseId);
  }
}

export function maintenanceActionResult(error: unknown): {
  ok: false;
  error: string;
  status: number;
} | null {
  if (error instanceof FinancialMaintenanceError) {
    return { ok: false, error: error.message, status: error.status };
  }
  return null;
}

export function financialActionFailure(
  error: unknown,
  fallback: string,
  fallbackStatus = 400,
): { ok: false; error: string; status: number } {
  const maintenance = maintenanceActionResult(error);
  if (maintenance) return maintenance;
  const message = error instanceof Error ? error.message : fallback;
  return { ok: false, error: message, status: fallbackStatus };
}
