import type { PrismaClient, Tenant } from "@prisma/client";

export class TenantRepository {
  constructor(private readonly db: PrismaClient) {}

  create(input: { name: string; slug: string }): Promise<Tenant> {
    return this.db.tenant.create({ data: input });
  }

  findById(id: string): Promise<Tenant | null> {
    return this.db.tenant.findUnique({ where: { id } });
  }

  findBySlug(slug: string): Promise<Tenant | null> {
    return this.db.tenant.findUnique({ where: { slug } });
  }

  update(id: string, input: { name?: string; active?: boolean }): Promise<Tenant> {
    return this.db.tenant.update({ where: { id }, data: input });
  }

  delete(id: string): Promise<Tenant> {
    return this.db.tenant.delete({ where: { id } });
  }

  list(): Promise<Tenant[]> {
    return this.db.tenant.findMany({ orderBy: { createdAt: "asc" } });
  }
}
