export interface AnalyticsLogRecord {
  method: string;
  route: string;
  statusCode: number;
  latencyMs: number;
  createdAt: Date;
}

export interface AnalyticsBucket {
  bucketStart: string;
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
}

export interface AnalyticsSummary {
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  statusDistribution: Record<string, number>;
  methodDistribution: Record<string, number>;
  routeDistribution: Record<string, number>;
  timeseries: AnalyticsBucket[];
}

function chooseBucketMs(from: Date | undefined, to: Date | undefined, logs: AnalyticsLogRecord[]): number {
  const startMs = from?.getTime() ?? (logs.length ? Math.min(...logs.map((log) => log.createdAt.getTime())) : Date.now() - 3_600_000);
  const endMs = to?.getTime() ?? Date.now();
  const spanMs = Math.max(60_000, endMs - startMs);
  if (spanMs <= 2 * 3_600_000) return 5 * 60_000;
  if (spanMs <= 36 * 3_600_000) return 3_600_000;
  return 6 * 3_600_000;
}

export function buildAnalyticsSummary(
  logs: AnalyticsLogRecord[],
  from?: Date,
  to?: Date
): AnalyticsSummary {
  const latencies = logs.map((log) => log.latencyMs).sort((a, b) => a - b);
  const p95Index = latencies.length === 0 ? -1 : Math.ceil(latencies.length * 0.95) - 1;
  const statusDistribution: Record<string, number> = {};
  const methodDistribution: Record<string, number> = {};
  const routeDistribution: Record<string, number> = {};

  const bucketMs = chooseBucketMs(from, to, logs);
  const buckets = new Map<number, { total: number; successful: number; failed: number; latencySum: number }>();

  for (const log of logs) {
    statusDistribution[String(log.statusCode)] = (statusDistribution[String(log.statusCode)] ?? 0) + 1;
    methodDistribution[log.method] = (methodDistribution[log.method] ?? 0) + 1;
    routeDistribution[log.route] = (routeDistribution[log.route] ?? 0) + 1;

    const key = Math.floor(log.createdAt.getTime() / bucketMs) * bucketMs;
    const entry = buckets.get(key) ?? { total: 0, successful: 0, failed: 0, latencySum: 0 };
    entry.total += 1;
    if (log.statusCode >= 200 && log.statusCode < 400) {
      entry.successful += 1;
    } else if (log.statusCode >= 400) {
      entry.failed += 1;
    }
    entry.latencySum += log.latencyMs;
    buckets.set(key, entry);
  }

  const timeseries = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-48)
    .map(([start, entry]) => ({
      bucketStart: new Date(start).toISOString(),
      total: entry.total,
      successful: entry.successful,
      failed: entry.failed,
      averageLatencyMs: entry.total ? entry.latencySum / entry.total : 0
    }));

  return {
    total: logs.length,
    successful: logs.filter((log) => log.statusCode >= 200 && log.statusCode < 400).length,
    failed: logs.filter((log) => log.statusCode >= 400).length,
    averageLatencyMs: latencies.length
      ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
      : 0,
    p95LatencyMs: p95Index >= 0 ? latencies[p95Index] : 0,
    statusDistribution,
    methodDistribution,
    routeDistribution,
    timeseries
  };
}
