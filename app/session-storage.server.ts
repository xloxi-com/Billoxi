import { Prisma, type PrismaClient } from "@prisma/client";
import type { Session } from "@shopify/shopify-api";
import {
  MissingSessionStorageError,
  MissingSessionTableError,
  PrismaSessionStorage,
} from "@shopify/shopify-app-session-storage-prisma";

/** Thrown when sessions cannot be read because the database is unreachable (not a missing table). */
export class SessionStorageUnavailableError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    const detail =
      cause instanceof Error
        ? cause.message.split("\n").filter(Boolean).pop()
        : String(cause);
    super(`Session storage database is unreachable: ${detail}`);
    this.name = "SessionStorageUnavailableError";
    this.cause = cause;
  }
}

function isReadinessError(error: unknown) {
  return (
    error instanceof MissingSessionTableError ||
    error instanceof MissingSessionStorageError
  );
}

/**
 * PrismaSessionStorage starts its table check as a background promise in its
 * constructor and caches a failure for the life of the process. On serverless
 * hosts a suspended instance can strand that check, so a single connection
 * timeout turns into "session table does not exist" on every later request.
 * This wrapper creates the storage on first use (inside a request that awaits
 * the check) and re-checks a cached failure against the real database error.
 */
export class ResilientPrismaSessionStorage {
  private inner: PrismaSessionStorage<PrismaClient> | null = null;

  constructor(private readonly prisma: PrismaClient) {}

  private storage() {
    this.inner ??= new PrismaSessionStorage(this.prisma, {
      connectionRetries: 1,
      connectionRetryIntervalMs: 1000,
    });
    return this.inner;
  }

  private async run<T>(
    operation: (storage: PrismaSessionStorage<PrismaClient>) => Promise<T>,
  ): Promise<T> {
    const storage = this.storage();
    try {
      return await operation(storage);
    } catch (error) {
      if (!isReadinessError(error)) throw error;

      try {
        await this.prisma.session.count();
      } catch (cause) {
        if (
          cause instanceof Prisma.PrismaClientKnownRequestError &&
          cause.code === "P2021"
        ) {
          throw error;
        }
        throw new SessionStorageUnavailableError(cause);
      }

      await storage.isReady();
      return operation(storage);
    }
  }

  storeSession(session: Session) {
    return this.run((storage) => storage.storeSession(session));
  }

  loadSession(id: string) {
    return this.run((storage) => storage.loadSession(id));
  }

  deleteSession(id: string) {
    return this.run((storage) => storage.deleteSession(id));
  }

  deleteSessions(ids: string[]) {
    return this.run((storage) => storage.deleteSessions(ids));
  }

  findSessionsByShop(shop: string) {
    return this.run((storage) => storage.findSessionsByShop(shop));
  }
}
