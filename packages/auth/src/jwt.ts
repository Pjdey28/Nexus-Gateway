import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";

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

export function createOidcTenantJwtVerifier(
  discoveryUrl: URL,
  audience: string,
  tenantClaim = "tenant_id"
): TenantJwtVerifier {
  let verifier: Promise<TenantJwtVerifier> | undefined;
  return async (token) => {
    verifier ??= (async () => {
      const response = await fetch(discoveryUrl, {
        redirect: "error",
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) {
        throw new Error(`OIDC discovery returned HTTP ${response.status}`);
      }
      const metadata = z.object({
        issuer: z.string().url(),
        jwks_uri: z.string().url()
      }).parse(await response.json());
      const jwksUrl = new URL(metadata.jwks_uri);
      const localDiscovery = discoveryUrl.hostname === "127.0.0.1" ||
        discoveryUrl.hostname === "localhost";
      const localJwks = jwksUrl.hostname === "127.0.0.1" ||
        jwksUrl.hostname === "localhost";
      if (
        (jwksUrl.protocol !== "https:" && !(localDiscovery && localJwks)) ||
        jwksUrl.username ||
        jwksUrl.password
      ) {
        throw new Error("OIDC JWKS endpoint must use HTTPS");
      }
      return createRemoteTenantJwtVerifier(
        jwksUrl,
        metadata.issuer,
        audience,
        tenantClaim
      );
    })();
    return (await verifier)(token);
  };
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
