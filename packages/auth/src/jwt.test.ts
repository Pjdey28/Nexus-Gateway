import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createOidcTenantJwtVerifier, createTenantJwtVerifier } from "./jwt.js";

describe("tenant JWT verification", () => {
  it("verifies issuer, audience, signature, expiry, and tenant claims", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const verifier = createTenantJwtVerifier(
      async () => publicKey,
      "https://issuer.example",
      "nexus-gateway"
    );
    const token = await new SignJWT({ tenant_id: "tenant-1" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("https://issuer.example")
      .setAudience("nexus-gateway")
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);

    await expect(verifier(token)).resolves.toEqual({
      subject: "user-1",
      tenantId: "tenant-1"
    });
  });

  it("rejects wrong audiences and missing tenant claims", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const verifier = createTenantJwtVerifier(
      async () => publicKey,
      "https://issuer.example",
      "nexus-gateway"
    );
    const wrongAudience = await new SignJWT({ tenant_id: "tenant-1" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("https://issuer.example")
      .setAudience("other-service")
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);
    const noTenant = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("https://issuer.example")
      .setAudience("nexus-gateway")
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);

    await expect(verifier(wrongAudience)).rejects.toThrow();
    await expect(verifier(noTenant)).rejects.toThrow("missing required tenant");
  });

  it("loads issuer metadata and signing keys from OIDC discovery", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...await exportJWK(publicKey), kid: "test-key", alg: "RS256", use: "sig" };
    let issuer = "";
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/.well-known/openid-configuration") {
        response.end(JSON.stringify({
          issuer,
          jwks_uri: `${issuer}/jwks`
        }));
      } else if (request.url === "/jwks") {
        response.end(JSON.stringify({ keys: [jwk] }));
      } else {
        response.statusCode = 404;
        response.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("OIDC test server did not start");
    }
    issuer = `http://127.0.0.1:${address.port}`;
    const token = await new SignJWT({ tenant_id: "tenant-2" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(issuer)
      .setAudience("nexus-gateway")
      .setSubject("user-2")
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);

    try {
      const verifier = createOidcTenantJwtVerifier(
        new URL(`${issuer}/.well-known/openid-configuration`),
        "nexus-gateway"
      );
      await expect(verifier(token)).resolves.toEqual({
        subject: "user-2",
        tenantId: "tenant-2"
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
