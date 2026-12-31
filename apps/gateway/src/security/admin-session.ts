import { createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE = "nexus_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;

export interface AdminSessionPayload {
  actor: string;
  role: "admin" | "operator" | "viewer";
  exp: number;
}

export function signAdminSession(
  payload: Omit<AdminSessionPayload, "exp">,
  secret: string,
  ttlSeconds = ADMIN_SESSION_TTL_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000)
): string {
  const full: AdminSessionPayload = {
    actor: payload.actor,
    role: payload.role,
    exp: nowSeconds + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyAdminSession(
  token: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): AdminSessionPayload | null {
  if (!token) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, signature] = parts;
  if (!encoded || !signature) {
    return null;
  }
  const expected = createHmac("sha256", secret).update(encoded).digest();
  const supplied = Buffer.from(signature, "base64url");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<AdminSessionPayload>;
    if (
      typeof parsed.actor !== "string" ||
      parsed.actor.length === 0 ||
      (parsed.role !== "admin" && parsed.role !== "operator" && parsed.role !== "viewer") ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSeconds
    ) {
      return null;
    }
    return { actor: parsed.actor, role: parsed.role, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function readCookieValue(
  cookieHeader: string | string[] | undefined,
  name: string
): string | undefined {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
  if (!raw) {
    return undefined;
  }
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      return trimmed.slice(name.length + 1);
    }
  }
  return undefined;
}
