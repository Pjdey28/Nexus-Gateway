import { describe, expect, it, vi } from "vitest";
import type { PrismaClient, Tenant } from "@prisma/client";
import { TenantRepository } from "./tenant-repository.js";

function tenant(overrides: Partial<Tenant> = {}): Tenant {
  return {
    id: "tenant-1",
    name: "Test Tenant",
    slug: "test-tenant",
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides
  };
}

describe("TenantRepository", () => {
  it("creates and reads a tenant", async () => {
    const expected = tenant();
    const db = {
      tenant: {
        create: vi.fn().mockResolvedValue(expected),
        findUnique: vi.fn().mockResolvedValue(expected)
      }
    } as unknown as PrismaClient;

    const repository = new TenantRepository(db);
    expect(await repository.create({ name: "Test Tenant", slug: "test-tenant" })).toEqual(expected);
    expect(await repository.findBySlug("test-tenant")).toEqual(expected);
  });

  it("updates and deletes a tenant", async () => {
    const updated = tenant({ active: false });
    const deleted = tenant();
    const db = {
      tenant: {
        update: vi.fn().mockResolvedValue(updated),
        delete: vi.fn().mockResolvedValue(deleted)
      }
    } as unknown as PrismaClient;

    const repository = new TenantRepository(db);
    expect(await repository.update("tenant-1", { active: false })).toEqual(updated);
    expect(await repository.delete("tenant-1")).toEqual(deleted);
  });

  it("lists tenants in a stable order", async () => {
    const db = {
      tenant: {
        findMany: vi.fn().mockResolvedValue([tenant()])
      }
    } as unknown as PrismaClient;

    await new TenantRepository(db).list();
    expect(db.tenant.findMany).toHaveBeenCalledWith({ orderBy: { createdAt: "asc" } });
  });
});
