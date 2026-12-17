import assert from "node:assert/strict";
import { describe, it } from "node:test";

const isolated =
  process.env.BILLOXI_ISOLATED_PG === "1" &&
  /127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL || "");
const bridgeUrl = process.env.BILLOXI_BRIDGE_DATABASE_URL || "";
const bridgeIsolated =
  isolated && /127\.0\.0\.1|localhost/.test(bridgeUrl);

describe("isolated postgres maintenance bridge schema", { skip: !bridgeIsolated }, () => {
  it("keeps the pre-lifecycle unique invoice identity and additive maintenance tables", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({
      datasources: { db: { url: bridgeUrl } },
    });
    const migrations = await prisma.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name FROM "_prisma_migrations" ORDER BY finished_at
    `;
    const names = migrations.map((row) => row.migration_name);
    assert.equal(names.includes("20261217180000_add_invoice_number_high_water"), true);
    assert.equal(names.includes("20261217190000_financial_write_maintenance"), true);
    assert.equal(
      names.includes("20261217200000_invoice_lifecycle_and_document_numbers"),
      false,
    );
    const unique = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'OrderInvoiceStatus'
        AND indexname = 'OrderInvoiceStatus_shop_orderGid_key'
    `;
    assert.equal(unique.length, 1);
    const archived = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'OrderInvoiceStatus' AND column_name = 'archivedAt'
    `;
    assert.equal(archived.length, 0);
    await prisma.$executeRaw`
      INSERT INTO "FinancialMaintenanceState" (id, mode, "updatedAt")
      VALUES ('global', 'normal', CURRENT_TIMESTAMP)
      ON CONFLICT (id) DO UPDATE SET mode = 'financial_write_pause', "updatedAt" = CURRENT_TIMESTAMP
    `;
    const mode = await prisma.$queryRaw<Array<{ mode: string }>>`
      SELECT mode FROM "FinancialMaintenanceState" WHERE id = 'global'
    `;
    assert.equal(mode[0]?.mode, "financial_write_pause");
    await prisma.$executeRaw`
      UPDATE "FinancialMaintenanceState"
      SET mode = 'normal', "updatedAt" = CURRENT_TIMESTAMP
      WHERE id = 'global'
    `;
    await prisma.$disconnect();
  });
});
