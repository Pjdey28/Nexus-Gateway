# Observability

The gateway exposes Prometheus text-format metrics at `/metrics/prometheus`. The endpoint uses bounded labels (HTTP method, Fastify route template, and status code); tenant IDs, API keys, raw paths, and upstream IDs are not exported as labels. The existing JSON snapshot remains available at `/metrics` for the management dashboard and retains only a bounded in-memory history.

Metrics include request totals and latency histograms, active requests, PostgreSQL and Redis readiness, upstream latency/failures, and circuit-state transitions. The Prometheus rules in `infrastructure/prometheus/alerts.yml` flag an unavailable scrape, sustained 5xx rates above 5%, p95 latency above 750 ms, unavailable dependencies, and repeated upstream failures. These are starter operational thresholds and should be tuned to the deployment's SLOs; Prometheus evaluates them but no notification receiver is configured.

## Local stack

Set `ADMIN_API_KEY` in the root `.env` before enabling the observability profile. Prometheus uses it as a bearer credential when scraping the protected metrics endpoint. Set a non-default `GRAFANA_ADMIN_PASSWORD` before starting Grafana. The UIs bind to loopback by default.

```powershell
pnpm docker:observability
```

Open Grafana at `http://127.0.0.1:3001` (the provisioned **Nexus Gateway** dashboard is under the Nexus Gateway folder), Prometheus at `http://127.0.0.1:9090`, and Jaeger at `http://127.0.0.1:16686`. The trace receiver remains on the internal Docker network.

To export traces, set `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318` in `.env`, then restart the gateway. This enables W3C trace-context extraction and propagation, request spans, and OTLP/HTTP export. Leave it unset to keep tracing disabled. For an external collector, use its OTLP/HTTP base endpoint; the gateway appends `/v1/traces`.

The Compose profile stores Prometheus and Grafana state in named volumes. `pnpm docker:down` preserves those volumes; remove them only when intentionally discarding monitoring history.
