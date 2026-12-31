import { describe, expect, it } from "vitest";
import { readCookieValue, signAdminSession, verifyAdminSession } from "./admin-session.js";

describe("admin session cookie signing", () => {
  const secret = "test-admin-session-secret-0123456789";

  it("signs and verifies valid sessions", () => {
    const token = signAdminSession({ actor: "ops-1", role: "operator" }, secret, 60, 1_000);
    expect(verifyAdminSession(token, secret, 1_030)).toEqual({
      actor: "ops-1",
      role: "operator",
      exp: 1_060
    });
  });

  it("rejects tampered, wrong-secret, and expired sessions", () => {
    const token = signAdminSession({ actor: "viewer-1", role: "viewer" }, secret, 60, 1_000);
    expect(verifyAdminSession(`${token}x`, secret, 1_010)).toBeNull();
    expect(verifyAdminSession(token, "other-secret", 1_010)).toBeNull();
    expect(verifyAdminSession(token, secret, 1_060)).toBeNull();
  });

  it("parses cookie values from single or multiple headers", () => {
    expect(readCookieValue("a=1; nexus_admin_session=tok.sig; b=2", "nexus_admin_session")).toBe(
      "tok.sig"
    );
    expect(readCookieValue(["a=1", "nexus_admin_session=xyz.abc"], "nexus_admin_session")).toBe(
      "xyz.abc"
    );
    expect(readCookieValue(undefined, "nexus_admin_session")).toBeUndefined();
  });
});
