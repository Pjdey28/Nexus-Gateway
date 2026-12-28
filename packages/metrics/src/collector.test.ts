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

  it("bounds in-memory history and emits Prometheus metrics without tenant labels", async () => {
    const collector = new MetricsCollector({ historyLimit: 2 });
    collector.record({ tenantId: "tenant-a", method: "GET", route: "/echo", statusCode: 200, latencyMs: 10 });
    collector.record({ tenantId: "tenant-a", method: "POST", route: "/echo", statusCode: 429, latencyMs: 30 });
    collector.record({ tenantId: "tenant-b", method: "GET", route: "/echo", statusCode: 201, latencyMs: 20 });
    collector.requestStarted();
    collector.setDependencyHealth("redis", false);
    collector.recordCircuitTransition("CLOSED", "OPEN");
    collector.recordUpstreamResponse(50, true);

    expect(collector.snapshot().total).toBe(2);
    expect(collector.snapshot().byTenant).toEqual({ "tenant-a": 1, "tenant-b": 1 });
    const exposition = await collector.prometheusMetrics();
    expect(exposition).toContain("nexus_gateway_http_requests_total");
    expect(exposition).toContain("nexus_gateway_http_active_requests 1");
    expect(exposition).toContain('nexus_gateway_dependency_up{dependency="redis"} 0');
    expect(exposition).toContain('nexus_gateway_circuit_state_transitions_total{from="CLOSED",to="OPEN"} 1');
    expect(exposition).toContain("nexus_gateway_upstream_failures_total 1");
    expect(exposition).not.toContain("tenant-a");
    expect(exposition).not.toContain("tenant-b");
  });
});
