import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface CreatedApiKey {
  secret: string;
  prefix: string;
  hash: string;
}

export function generateApiKey(pepper: string): CreatedApiKey {
  const random = randomBytes(32).toString("base64url");
  const prefix = "ngw_live";
  const secret = `${prefix}_${random}`;
  return {
    secret,
    prefix,
    hash: hashApiKey(secret, pepper)
  };
}

export function hashApiKey(secret: string, pepper: string): string {
  return createHmac("sha256", pepper).update(secret).digest("hex");
}

export function verifyApiKey(secret: string, storedHash: string, pepper: string): boolean {
  const candidate = Buffer.from(hashApiKey(secret, pepper), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}
