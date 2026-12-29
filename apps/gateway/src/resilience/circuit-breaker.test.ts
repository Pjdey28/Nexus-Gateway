import { describe, expect, it } from "vitest";
import { CircuitBreaker, type CircuitStorage } from "./circuit-breaker.js";

function memoryStorage(): CircuitStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    }
  };
}

describe("CircuitBreaker", () => {
  it("opens after the failure threshold", async () => {
    const breaker = new CircuitBreaker(memoryStorage(), 2, 1000);
    expect(await breaker.recordFailure("upstream-a")).toBe("CLOSED");
    expect(await breaker.recordFailure("upstream-a")).toBe("OPEN");
  });

  it("moves open to half-open after reset timeout", async () => {
    const storage = memoryStorage();
    const breaker = new CircuitBreaker(storage, 1, 10);
    await breaker.recordFailure("upstream-a");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(await breaker.allow("upstream-a")).toEqual({
      allowed: true,
      state: "HALF_OPEN"
    });
  });

  it("resets on success", async () => {
    const breaker = new CircuitBreaker(memoryStorage(), 1, 1000);
    await breaker.recordFailure("upstream-a");
    await breaker.recordSuccess("upstream-a");
    expect(await breaker.allow("upstream-a")).toEqual({
      allowed: true,
      state: "CLOSED"
    });
  });

  it("reports actual circuit state transitions", async () => {
    const transitions: string[] = [];
    const breaker = new CircuitBreaker(
      memoryStorage(),
      1,
      1,
      (from, to, upstreamId) => transitions.push(`${from}:${to}:${upstreamId}`)
    );

    await breaker.recordFailure("upstream-a");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await breaker.allow("upstream-a");
    await breaker.recordSuccess("upstream-a");

    expect(transitions).toEqual([
      "CLOSED:OPEN:upstream-a",
      "OPEN:HALF_OPEN:upstream-a",
      "HALF_OPEN:CLOSED:upstream-a"
    ]);
  });
});
