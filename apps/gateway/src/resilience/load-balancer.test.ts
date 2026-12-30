import { describe, expect, it } from "vitest";
import {
  selectRoundRobin,
  selectLeastConnections,
  selectWeightedRoundRobin,
  createStickyCookieValue,
  findStickyTarget,
  stickyCookieName,
  trackUpstreamConnection,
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

  it("chooses the target with the fewest active connections and releases once", () => {
    const releaseA = trackUpstreamConnection("a");
    const releaseASecond = trackUpstreamConnection("a");
    expect(selectLeastConnections(targets)?.id).toBe("b");
    const releaseB = trackUpstreamConnection("b");
    expect(selectLeastConnections(targets)?.id).toBe("b");
    releaseB();
    expect(selectLeastConnections(targets)?.id).toBe("b");
    releaseA();
    releaseA();
    expect(selectLeastConnections(targets)?.id).toBe("b");
    releaseASecond();
    expect(selectLeastConnections(targets)?.id).toBe("a");
  });

  it("uses a signed route-specific sticky cookie only for available targets", () => {
    const cookieName = stickyCookieName("tenant-a", "/v1/items");
    const cookieValue = createStickyCookieValue("b", "test-secret");
    expect(findStickyTarget(
      targets,
      `${cookieName}=${cookieValue}`,
      cookieName,
      "test-secret"
    )?.id).toBe("b");
    expect(findStickyTarget(
      targets,
      `${cookieName}=${cookieValue.slice(0, -1)}x`,
      cookieName,
      "test-secret"
    )).toBeUndefined();
    expect(findStickyTarget(
      [targets[0]],
      `${cookieName}=${cookieValue}`,
      cookieName,
      "test-secret"
    )).toBeUndefined();
    expect(stickyCookieName("tenant-b", "/v1/items")).not.toBe(cookieName);
  });
});
