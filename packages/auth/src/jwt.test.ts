import { describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { createTenantJwtVerifier } from "./jwt.js";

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
});
