export interface MetricRecord {
  tenantId?: string;
  method: string;
  route: string;
  statusCode: number;
  latencyMs: number;
  upstreamId?: string;
}

export interface MetricsSnapshot {
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  byMethod: Record<string, number>;
  byStatus: Record<string, number>;
  byRoute: Record<string, number>;
  byTenant: Record<string, number>;
  byUpstream: Record<string, number>;
  rateLimitRejections: number;
  upstreamFailures: number;
}

export class MetricsCollector {
  private readonly records: MetricRecord[] = [];

  record(record: MetricRecord): void {
    this.records.push(record);
  }

  snapshot(): MetricsSnapshot {
    const latencies = this.records.map((record) => record.latencyMs).sort((a, b) => a - b);
    const p95Index = latencies.length === 0 ? -1 : Math.ceil(latencies.length * 0.95) - 1;
    const countBy = (key: (record: MetricRecord) => string | undefined): Record<string, number> => {
      const result: Record<string, number> = {};
      for (const record of this.records) {
        const value = key(record);
        if (value) {
          result[value] = (result[value] ?? 0) + 1;
        }
      }
      return result;
    };
    return {
      total: this.records.length,
      successful: this.records.filter((record) => record.statusCode >= 200 && record.statusCode < 400).length,
      failed: this.records.filter((record) => record.statusCode >= 400).length,
      averageLatencyMs: latencies.length
        ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
        : 0,
      p95LatencyMs: p95Index >= 0 ? latencies[p95Index] : 0,
      byMethod: countBy((record) => record.method),
      byStatus: countBy((record) => String(record.statusCode)),
      byRoute: countBy((record) => record.route),
      byTenant: countBy((record) => record.tenantId),
      byUpstream: countBy((record) => record.upstreamId),
      rateLimitRejections: this.records.filter((record) => record.statusCode === 429).length,
      upstreamFailures: this.records.filter((record) => record.statusCode === 502).length
    };
  }

  clear(): void {
    this.records.length = 0;
  }
}

export const metrics = new MetricsCollector();
