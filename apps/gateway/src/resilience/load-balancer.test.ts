import { describe, expect, it } from "vitest";
import { selectRoundRobin, selectWeighted, type LoadBalancingTarget } from "./load-balancer.js";

const targets: LoadBalancingTarget[] = [
  { id: "a", baseUrl: "http://a", timeoutMs: 1000, healthy: true, weight: 1 },
  { id: "b", baseUrl: "http://b", timeoutMs: 1000, healthy: true, weight: 3 }
];

describe("load balancing", () => {
  it("uses round-robin selection", () => {
    expect(selectRoundRobin("route", targets)?.id).toBe("a");
    expect(selectRoundRobin("route", targets)?.id).toBe("b");
  });

  it("uses weighted selection", () => {
    expect(selectWeighted(targets, () => 0.1)?.id).toBe("a");
    expect(selectWeighted(targets, () => 0.9)?.id).toBe("b");
  });
});
