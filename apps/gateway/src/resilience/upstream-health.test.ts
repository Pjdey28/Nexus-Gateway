import { describe, expect, it, vi } from "vitest";
import { UpstreamHealthMonitor } from "./upstream-health.js";

describe("upstream health monitor", () => {
  it("marks an upstream unhealthy after consecutive failures and recovers it", async () => {
    const target = {
      id: "upstream-1",
      baseUrl: "http://service.internal/api",
      healthCheckPath: "/healthz",
      healthy: true
    };
    const updates: boolean[] = [];
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 200 }));
    const monitor = new UpstreamHealthMonitor({
      listTargets: async () => [target],
      updateHealth: async (_id, healthy) => {
        target.healthy = healthy;
        updates.push(healthy);
      },
      intervalMs: 60_000,
      timeoutMs: 100,
      fetch
    });

    await monitor.start();
    await monitor.close();
    expect(updates).toEqual([]);
    await monitor.start();
    await monitor.close();
    expect(updates).toEqual([false]);
    await monitor.start();
    await monitor.close();

    expect(updates).toEqual([false, true]);
    expect(fetch).toHaveBeenCalledWith(
      new URL("http://service.internal/api/healthz"),
      expect.objectContaining({ method: "GET", redirect: "manual" })
    );
  });
});
