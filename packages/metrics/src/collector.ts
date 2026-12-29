import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry
} from "@prometheus-io/client";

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

const knownMethods = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE"
]);

const validCircuitStates = new Set(["CLOSED", "OPEN", "HALF_OPEN"]);

export class MetricsCollector {
  private readonly records: MetricRecord[] = [];
  private readonly registry = new Registry();
  private readonly requests: Counter<"method" | "route" | "status_code">;
  private readonly requestDuration: Histogram<"method" | "route">;
  private readonly activeRequests: Gauge<string>;
  private readonly dependencyHealth: Gauge<"dependency">;
  private readonly circuitTransitions: Counter<"from" | "to">;
  private readonly upstreamDuration: Histogram<string>;
  private readonly upstreamFailures: Counter<string>;

  constructor(options: { collectProcessMetrics?: boolean; historyLimit?: number } = {}) {
    this.historyLimit = options.historyLimit ?? 10_000;
    if (!Number.isInteger(this.historyLimit) || this.historyLimit < 1) {
      throw new Error("Metrics history limit must be a positive integer");
    }

    this.requests = new Counter({
      name: "nexus_gateway_http_requests_total",
      help: "Total HTTP requests served by the gateway",
      labelNames: ["method", "route", "status_code"],
      registers: [this.registry]
    });
    this.requestDuration = new Histogram({
      name: "nexus_gateway_http_request_duration_seconds",
      help: "Gateway HTTP request duration in seconds",
      labelNames: ["method", "route"],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry]
    });
    this.activeRequests = new Gauge({
      name: "nexus_gateway_http_active_requests",
      help: "Number of HTTP requests currently being served",
      registers: [this.registry]
    });
    this.dependencyHealth = new Gauge({
      name: "nexus_gateway_dependency_up",
      help: "Whether a required gateway dependency is available",
      labelNames: ["dependency"],
      registers: [this.registry]
    });
    this.circuitTransitions = new Counter({
      name: "nexus_gateway_circuit_state_transitions_total",
      help: "Circuit breaker state transitions",
      labelNames: ["from", "to"],
      registers: [this.registry]
    });
    this.upstreamDuration = new Histogram({
      name: "nexus_gateway_upstream_request_duration_seconds",
      help: "Upstream request duration in seconds",
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry]
    });
    this.upstreamFailures = new Counter({
      name: "nexus_gateway_upstream_failures_total",
      help: "Failed upstream requests",
      registers: [this.registry]
    });

    if (options.collectProcessMetrics) {
      collectDefaultMetrics({
        register: this.registry,
        prefix: "nexus_gateway_"
      });
    }
  }

  private readonly historyLimit: number;

  record(record: MetricRecord): void {
    const method = knownMethods.has(record.method.toUpperCase())
      ? record.method.toUpperCase()
      : "OTHER";
    const route = record.route.startsWith("/") ? record.route : "unmatched";
    const statusCode =
      Number.isInteger(record.statusCode) && record.statusCode >= 100 && record.statusCode <= 599
        ? record.statusCode
        : 500;
    const latencyMs = Number.isFinite(record.latencyMs)
      ? Math.max(0, record.latencyMs)
      : 0;

    this.requests.labels(method, route, String(statusCode)).inc();
    this.requestDuration.labels(method, route).observe(latencyMs / 1000);
    this.records.push({ ...record, method, route, statusCode, latencyMs });
    if (this.records.length > this.historyLimit) {
      this.records.splice(0, this.records.length - this.historyLimit);
    }
  }

  requestStarted(): void {
    this.activeRequests.inc();
  }

  requestFinished(): void {
    this.activeRequests.dec();
  }

  setDependencyHealth(dependency: "postgres" | "redis" | "rabbitmq", available: boolean): void {
    this.dependencyHealth.set({ dependency }, available ? 1 : 0);
  }

  recordCircuitTransition(from: string, to: string): void {
    if (validCircuitStates.has(from) && validCircuitStates.has(to) && from !== to) {
      this.circuitTransitions.labels(from, to).inc();
    }
  }

  recordUpstreamResponse(latencyMs: number, failed: boolean): void {
    this.upstreamDuration.observe(Math.max(0, latencyMs) / 1000);
    if (failed) {
      this.upstreamFailures.inc();
    }
  }

  async prometheusMetrics(): Promise<string> {
    return this.registry.metrics();
  }

  get prometheusContentType(): string {
    return this.registry.contentType;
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
    this.registry.resetMetrics();
  }
}

export const metrics = new MetricsCollector({ collectProcessMetrics: true });
