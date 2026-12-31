import { describe, expect, it } from "vitest";
import { resolveCorrelationId } from "./correlation.js";

describe("resolveCorrelationId", () => {
  it("reuses a valid incoming x-correlation-id header", () => {
    expect(resolveCorrelationId({ "x-correlation-id": "corr_123:abc-456.7" })).toBe(
      "corr_123:abc-456.7"
    );
  });

  it("falls back to x-request-id when x-correlation-id is missing", () => {
    expect(resolveCorrelationId({ "x-request-id": "req-from-edge-01" })).toBe(
      "req-from-edge-01"
    );
  });

  it("generates a UUID when headers are missing or unsafe", () => {
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(resolveCorrelationId({})).toMatch(uuidPattern);
    expect(resolveCorrelationId({ "x-correlation-id": "bad\nvalue with spaces" })).toMatch(
      uuidPattern
    );
    expect(resolveCorrelationId({ "x-correlation-id": "a".repeat(200) })).toMatch(uuidPattern);
  });
});
