import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface TenantJwtClaims {
  subject: string;
  tenantId: string;
}

export type TenantJwtVerifier = (token: string) => Promise<TenantJwtClaims>;

export function createRemoteTenantJwtVerifier(
  jwksUrl: URL,
  issuer: string,
  audience: string,
  tenantClaim = "tenant_id"
): TenantJwtVerifier {
  return createTenantJwtVerifier(
    createRemoteJWKSet(jwksUrl),
    issuer,
    audience,
    tenantClaim
  );
}

export function createTenantJwtVerifier(
  getKey: JWTVerifyGetKey,
  issuer: string,
  audience: string,
  tenantClaim = "tenant_id"
): TenantJwtVerifier {
  return async (token) => {
    const { payload } = await jwtVerify(token, getKey, {
      issuer,
      audience,
      algorithms: ["RS256", "ES256"]
    });
    const subject = payload.sub;
    const tenantId = payload[tenantClaim];
    if (
      !subject ||
      typeof tenantId !== "string" ||
      tenantId.length === 0 ||
      typeof payload.exp !== "number"
    ) {
      throw new Error("JWT is missing required tenant, subject, or expiration claims");
    }
    return { subject, tenantId };
  };
}
