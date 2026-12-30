import { describe, expect, it } from "vitest";
import { createRequestSignature, verifyRequestSignature } from "./request-signing.js";

describe("request signing", () => {
  it("verifies signatures bound to method, target, body, and timestamp", () => {
    const timestamp = "1798680000";
    const signature = createRequestSignature(
      "ngw_live_example_secret",
      timestamp,
      "POST",
      "/orders?limit=2",
      { orderId: "order-1" }
    );

    expect(verifyRequestSignature(
      "ngw_live_example_secret",
      timestamp,
      signature,
      "POST",
      "/orders?limit=2",
      { orderId: "order-1" },
      1798680000
    )).toBe(true);
    expect(verifyRequestSignature(
      "ngw_live_example_secret",
      timestamp,
      signature,
      "POST",
      "/orders?limit=3",
      { orderId: "order-1" },
      1798680000
    )).toBe(false);
    expect(verifyRequestSignature(
      "ngw_live_example_secret",
      timestamp,
      signature,
      "POST",
      "/orders?limit=2",
      { orderId: "order-2" },
      1798680000
    )).toBe(false);
  });

  it("rejects malformed, stale, and invalid signatures", () => {
    expect(verifyRequestSignature("key", "not-a-timestamp", "signature", "GET", "/", undefined))
      .toBe(false);
    expect(verifyRequestSignature(
      "key",
      "1798680000",
      "signature",
      "GET",
      "/",
      undefined,
      1798680301
    )).toBe(false);
  });
});
