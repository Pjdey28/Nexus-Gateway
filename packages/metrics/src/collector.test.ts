import { describe, expect, it } from "vitest";
import { MetricsCollector } from "./collector.js";

describe("MetricsCollector", () => {
  it("calculates totals, status distribution, and latency", () => {
    const collector = new MetricsCollector();
    collector.record({ tenantId: "tenant-a", method: "GET", route: "/echo", statusCode: 200, latencyMs: 10 });
    collector.record({ tenantId: "tenant-a", method: "POST", route: "/echo", statusCode: 429, latencyMs: 30 });
    const snapshot = collector.snapshot();
    expect(snapshot.total).toBe(2);
    expect(snapshot.successful).toBe(1);
    expect(snapshot.failed).toBe(1);
    expect(snapshot.averageLatencyMs).toBe(20);
    expect(snapshot.p95LatencyMs).toBe(30);
    expect(snapshot.byStatus["429"]).toBe(1);
  });
});
