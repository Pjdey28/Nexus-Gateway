import { describe, expect, it } from "vitest";
import { generateApiKey, hashApiKey, verifyApiKey } from "./api-key.js";

describe("API key utilities", () => {
  it("creates recognizable secrets and verifies them", () => {
    const pepper = "test-pepper";
    const created = generateApiKey(pepper);
    expect(created.secret.startsWith("ngw_live_")).toBe(true);
    expect(created.prefix).toBe("ngw_live");
    expect(verifyApiKey(created.secret, created.hash, pepper)).toBe(true);
  });

  it("rejects a modified secret", () => {
    const pepper = "test-pepper";
    const created = generateApiKey(pepper);
    expect(verifyApiKey(`${created.secret}-changed`, created.hash, pepper)).toBe(false);
  });

  it("produces stable HMAC hashes", () => {
    expect(hashApiKey("ngw_live_test", "pepper")).toBe(
      hashApiKey("ngw_live_test", "pepper")
    );
  });
});
