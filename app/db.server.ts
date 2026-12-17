import { PrismaClient } from "@prisma/client";

import { runtimeDatabaseUrl } from "./db-retry.server";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

function createPrismaClient() {
  const url = runtimeDatabaseUrl();
  return new PrismaClient({
    // Production serverless: avoid query logging overhead under load.
    log: process.env.NODE_ENV === "production" ? ["error"] : ["error", "warn"],
    // Survive brief Supabase blips (session load must not crash the page).
    transactionOptions: {
      maxWait: 8_000,
      timeout: 12_000,
    },
    ...(url ? { datasources: { db: { url } } } : {}),
  });
}

function clientHasRequiredModels(client: PrismaClient) {
  const c = client as {
    orderInvoiceStatus?: unknown;
    shopMonthlyUsage?: unknown;
    documentEventLog?: unknown;
  };
  return (
    typeof c.orderInvoiceStatus === "object" &&
    typeof c.shopMonthlyUsage === "object" &&
    typeof c.documentEventLog === "object"
  );
}

// After `prisma generate`, recreate the cached client so new models are available.
if (global.prismaGlobal && !clientHasRequiredModels(global.prismaGlobal)) {
  void global.prismaGlobal.$disconnect().catch(() => undefined);
  global.prismaGlobal = undefined;
}

const prisma = global.prismaGlobal ?? createPrismaClient();
// Always reuse across HMR / warm serverless invocations.
global.prismaGlobal = prisma;

export default prisma;
