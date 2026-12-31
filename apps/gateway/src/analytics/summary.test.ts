import { describe, expect, it } from "vitest";
import { buildAnalyticsSummary } from "./summary.js";

describe("buildAnalyticsSummary", () => {
  it("computes totals, percentiles, distributions, and time-series buckets", () => {
    const base = new Date("2027-01-01T00:00:00.000Z");
    const summary = buildAnalyticsSummary(
      [
        { method: "GET", route: "/a", statusCode: 200, latencyMs: 10, createdAt: base },
        {
          method: "GET",
          route: "/a",
          statusCode: 200,
          latencyMs: 30,
          createdAt: new Date(base.getTime() + 60_000)
        },
        {
          method: "POST",
          route: "/b",
          statusCode: 502,
          latencyMs: 100,
          createdAt: new Date(base.getTime() + 10 * 60_000)
        }
      ],
      base,
      new Date(base.getTime() + 30 * 60_000)
    );

    expect(summary.total).toBe(3);
    expect(summary.successful).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.p95LatencyMs).toBe(100);
    expect(summary.routeDistribution).toEqual({ "/a": 2, "/b": 1 });
    expect(summary.timeseries).toHaveLength(2);
    expect(summary.timeseries[0]).toMatchObject({ total: 2, successful: 2, failed: 0, averageLatencyMs: 20 });
    expect(summary.timeseries[1]).toMatchObject({ total: 1, successful: 0, failed: 1, averageLatencyMs: 100 });
  });
});
