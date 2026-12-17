const RETRYABLE_PATTERNS = [
  /too many clients/i,
  /remaining connection slots/i,
  /Timed out fetching a new connection/i,
  /Can't reach database server/i,
  /Server has closed the connection/i,
  /Connection terminated/i,
  /ECONNRESET/i,
  /P1001/,
  /P1017/,
  /P2024/,
  /P2034/,
  /deadlock detected/i,
  /could not serialize/i,
  /advisory lock busy/i,
];

export class RetryableDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableDatabaseError";
  }
}

export function isRetryableDatabaseError(error: unknown): boolean {
  if (error instanceof RetryableDatabaseError) return true;
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === "object" && error && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  return RETRYABLE_PATTERNS.some(
    (pattern) => pattern.test(message) || pattern.test(code),
  );
}

export async function withBoundedDatabaseRetry<T>(
  operation: () => Promise<T>,
  options?: { attempts?: number; baseDelayMs?: number },
): Promise<T> {
  const attempts = options?.attempts ?? 12;
  const baseDelayMs = options?.baseDelayMs ?? 25;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isRetryableDatabaseError(error) || attempt === attempts - 1) {
        throw error;
      }
      const delay = Math.min(400, baseDelayMs * 2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

export function runtimeDatabaseUrl(rawUrl = process.env.DATABASE_URL): string | undefined {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("connection_limit")) {
      const isolated = /^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
      const limit = process.env.VERCEL ? "1" : isolated ? "8" : "5";
      parsed.searchParams.set("connection_limit", limit);
    }
    if (!parsed.searchParams.has("pool_timeout")) {
      parsed.searchParams.set("pool_timeout", "20");
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}
