import { PrismaClient } from "@prisma/client";

declare global {
  var nexusDatabase: PrismaClient | undefined;
}

export const database =
  globalThis.nexusDatabase ??
  new PrismaClient({
    log: process.env.NODE_ENV === "production" ? ["error"] : ["warn", "error"]
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.nexusDatabase = database;
}

export async function checkDatabase(): Promise<boolean> {
  try {
    await database.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await database.$disconnect();
}
