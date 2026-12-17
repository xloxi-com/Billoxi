import { PrismaClient } from "@prisma/client";

const shop = "shopravi-nl.myshopify.com";
const url = "postgresql://postgres@127.0.0.1:55432/billoxi_shopravi_init_verify";
const prisma = new PrismaClient({ datasources: { db: { url } } });

const sessions = await prisma.$queryRaw`
  SELECT id, "accessToken", "scope", "expires"
  FROM "Session"
  WHERE shop = ${shop}
  ORDER BY id
  LIMIT 3
`;

const orderIds = [
  "gid://shopify/Order/19100548104506",
  "gid://shopify/Order/7458946449722",
];

if (!sessions[0]?.accessToken) {
  console.log(JSON.stringify({ ok: false, reason: "no-session" }));
  await prisma.$disconnect();
  process.exit(0);
}

const token = sessions[0].accessToken;
const results = [];
for (const id of orderIds) {
  const response = await fetch(
    `https://${shop}/admin/api/2025-10/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({
        query: `query($id: ID!) { order(id: $id) { id name test displayFinancialStatus cancelledAt createdAt } }`,
        variables: { id },
      }),
    },
  );
  const json = await response.json().catch(() => ({}));
  const errList = Array.isArray(json.errors)
    ? json.errors.map((e) => e.message)
    : json.errors
      ? [String(json.errors)]
      : null;
  results.push({
    id,
    http: response.status,
    order: json.data?.order ?? null,
    errors: errList,
  });
}

console.log(
  JSON.stringify(
    {
      ok: true,
      sessionPresent: true,
      scopeHasReadOrders: String(sessions[0].scope || "").includes("read_orders"),
      results,
    },
    null,
    2,
  ),
);
await prisma.$disconnect();
