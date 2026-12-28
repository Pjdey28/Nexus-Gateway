import { database as prisma } from "@nexus/database";

async function main(): Promise<void> {
  const tenant = await prisma.tenant.upsert({
    where: { slug: "example-tenant" },
    update: {},
    create: {
      name: "Example Tenant",
      slug: "example-tenant",
      ratePolicies: {
        create: {
          name: "default",
          requests: 100,
          windowSec: 60
        }
      }
    }
  });

  await prisma.requestLog.deleteMany({ where: { tenantId: tenant.id } });
  console.log(`Seeded fictional tenant: ${tenant.slug}`);
}

main()
  .catch((error: unknown) => {
    console.error("Database seed failed");
    throw error;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
