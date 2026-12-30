import { describe, expect, it } from "vitest";
import {
  selectRoundRobin,
  selectWeightedRoundRobin,
  type LoadBalancingTarget
} from "./load-balancer.js";

const targets: LoadBalancingTarget[] = [
  { id: "a", baseUrl: "http://a", timeoutMs: 1000, healthy: true, weight: 1 },
  { id: "b", baseUrl: "http://b", timeoutMs: 1000, healthy: true, weight: 3 }
];

describe("load balancing", () => {
  it("uses round-robin selection", () => {
    expect(selectRoundRobin("route", targets)?.id).toBe("a");
    expect(selectRoundRobin("route", targets)?.id).toBe("b");
  });

  it("distributes selections according to weights over each cycle", () => {
    const sequence = Array.from({ length: 4 }, () =>
      selectWeightedRoundRobin("weighted-route", targets)?.id
    );
    expect(sequence).toEqual(["b", "a", "b", "b"]);
  });

  it("removes inactive targets from weighted scheduling state", () => {
    selectWeightedRoundRobin("changing-route", targets);
    expect(selectWeightedRoundRobin("changing-route", [targets[0]])?.id).toBe("a");
  });
});
