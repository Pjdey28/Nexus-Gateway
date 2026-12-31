# Nexus Gateway

Multi-tenant API gateway and operational control plane built with TypeScript, Fastify 5, Node.js 22, Prisma, PostgreSQL, Redis, and RabbitMQ.

## Architecture

```text
Client / API Consumer
        |
        |  x-api-key | Bearer JWT/OIDC | HMAC signature
        v
+-------------------------------------------------------------+
|  Gateway (apps/gateway - Fastify 5, Node.js 22)             |
|  - Correlation IDs, Helmet, CORS, Gzip / SSE streaming      |
|  - Auth, IP allow/deny, Redis rate limiting                 |
|  - Route matching (exact + trailing /*), response transform |
|  - Redis response cache, HTTP keep-alive pool               |
|  - LB: RR, WRR, Least-Conn, Sticky, Canary, Blue-Green      |
|  - Retries, timeouts, Redis-backed circuit breaker          |
|  - Active upstream health monitor                           |
+------+------------------------+----------------------+------+
       |                        |                      |
       v                        v                      v
  PostgreSQL                 Redis                Upstream(s)
  (config, keys,        (rate limits,
   logs, audit,          circuit state,
   outbox events)        response cache)
       |
       |  transactional outbox poll
       v
  Worker (apps/worker) ---> RabbitMQ (events / retry / dead-letter)
       |
       v
  PostgreSQL (idempotent RequestLog & OperationalEvent)

Observability: OpenTelemetry (OTLP/HTTP -> Jaeger), Prometheus, Grafana
Dashboard:     React 19 + TypeScript + Vite (apps/dashboard)
```

## Capabilities

- **Core Gateway:** Reverse proxy (`@fastify/reply-from`), dynamic route registration, PostgreSQL service registry, exact and prefix-wildcard (`/*`) route matching, Zod request validation, JSON response transformation (remove headers/fields, rename fields), upstream HTTP keep-alive pooling, gzip compression with unbuffered SSE/streaming pass-through.
- **Traffic Management:** Round Robin, Weighted Round Robin, Least Connections, signed `HttpOnly` Sticky Sessions, Canary routing by upstream weight, Blue-Green switching, route pause/resume/edit/delete, upstream edit/delete.
- **Reliability:** Redis-backed circuit breaker (`CLOSED` / `OPEN` / `HALF_OPEN`), retry policies for idempotent bodyless requests (`GET`, `HEAD`, `OPTIONS` on transport errors or `502`/`503`/`504`), per-upstream timeouts, active `/health` probing with automatic failover/recovery, transactional outbox with RabbitMQ retries and dead-letter queues.
- **Security:** Multi-tenant isolation at DB, Redis, and API layers; HMAC-SHA256 hashed API keys with optional expiration and self-service rotation; RS256/ES256 JWT and OIDC discovery verification; optional timestamped HMAC-SHA256 request signing; IPv4/IPv6 CIDR allow/deny filters; atomic Redis Lua rate limiting; role-based admin access (`admin`, `operator`, `viewer`) with signed `HttpOnly` session cookies and failed-auth throttling; strict origin-based CORS.
- **Performance:** Tenant/key/route-scoped Redis JSON response caching (`x-nexus-cache: HIT/MISS`) with per-route cache purge (`SCAN` + `DEL`), streaming gzip compression, connection reuse.
- **Observability:** Correlation ID generation/validation/propagation (`x-correlation-id`, `x-request-id`), W3C trace context extraction/injection and OTLP export, bounded-label Prometheus endpoint (`/metrics/prometheus`) with alert rules, provisioned Grafana dashboard, Pino structured logging with secret redaction, immutable admin audit log.
- **Dashboard (`apps/dashboard`):** React + TypeScript console with light/dark themes, reload-safe `HttpOnly` cookie sessions, role-aware controls, route/upstream CRUD, cache purge, analytics time-series charts (`1h`/`24h`/`7d`/`All`), live request logs, RabbitMQ queue monitor, audit log pagination, one-click cURL/HMAC snippet generator, and an isolated **API consumer self-service portal**.

## Repository Layout

```text
apps/
  gateway/          Fastify API gateway and admin/tenant APIs
  worker/           Transactional outbox publisher and RabbitMQ consumer
  dashboard/        React 19 + TypeScript control plane and tenant portal
packages/
  auth/             API key hashing and JWT/OIDC verification
  config/           Zod-validated environment loader
  constants/        Shared HTTP constants and error codes
  contracts/        Typed API response envelopes
  database/         Prisma client, repositories, and outbox writer
  errors/           HttpError and validation error classes
  logger/           Pino structured logger with redaction
  metrics/          Bounded in-memory snapshot and Prometheus registry
  rabbitmq/         amqp-connection-manager client, topology, management API
  redis/            ioredis client, Lua rate limiter, prefix cache purge
  tracing/          OpenTelemetry NodeSDK and W3C propagation helpers
  validators/       Shared Zod schemas
prisma/             Schema, migrations, and seed script
infrastructure/     Dockerfile, Docker Compose, Prometheus, Grafana, Redis, RabbitMQ
scripts/            docker.ps1 convenience wrapper for Windows PowerShell
tests/load/         Bounded k6 smoke scenario
docs/               Focused technical references
```

## Quick Start (Local Docker)

Prerequisites: Node.js 22+, pnpm 10, Docker Desktop.

1. Install dependencies and create `.env`:

   ```powershell
   pnpm install
   Copy-Item .env.example .env
   ```

   Edit `.env` and set distinct values for `POSTGRES_PASSWORD`, `RABBITMQ_PASSWORD`, `ADMIN_API_KEY` (16+ chars), `API_KEY_PEPPER` (32+ chars), `STICKY_SESSION_SECRET` (32+ chars if using sticky sessions), and `GRAFANA_ADMIN_PASSWORD`.

2. Start the full stack (Postgres, Redis, RabbitMQ, Gateway, Worker, Prometheus, Grafana, Jaeger):

   ```powershell
   pnpm docker:observability
   ```

   On Linux/macOS (without `scripts/docker.ps1`), run:

   ```bash
   docker compose --env-file .env -f infrastructure/docker/docker-compose.yml --profile observability up -d --build
   ```

   Note: `scripts/docker.ps1` is a Windows PowerShell wrapper used by the `pnpm docker:*` scripts in `package.json`. It is optional if you invoke `docker compose` directly.

3. Check readiness:

   ```bash
   curl http://localhost:3000/health
   curl http://localhost:3000/ready
   ```

   Local UIs (bound to loopback):
   - Dashboard: run `pnpm --filter dashboard dev` and open `http://127.0.0.1:5173`
   - RabbitMQ Management: `http://127.0.0.1:15672`
   - Prometheus: `http://127.0.0.1:9090`
   - Grafana: `http://127.0.0.1:3001` (folder: **Nexus Gateway**)
   - Jaeger: `http://127.0.0.1:16686`

## Authentication and Multi-Tenancy

Every resource (`ApiKey`, `GatewayRoute`, `UpstreamService`, `RateLimitPolicy`, `RequestLog`, `AuditLog`) is scoped by `tenantId`, and Redis keys for rate limits, caching, and sticky cookies are tenant-isolated. Two tenants can register identical `publicPath` values pointing at different upstreams.

- **Administrator RBAC:** Use `ADMIN_API_KEY` for full admin access, or configure `ADMIN_CREDENTIALS` as a JSON array of `{ "id", "key", "role" }` entries where `role` is `admin`, `operator`, or `viewer`. Browser sign-ins call `POST /admin/login` and receive a signed `HttpOnly; SameSite=Lax` cookie (`nexus_admin_session`); API clients can still send `x-admin-key`.
- **API Consumers (End-Users):** Authenticate proxy requests and the `/tenant/*` self-service portal with `x-api-key: ngw_live_...` (or `Authorization: Bearer <jwt>` when JWT/OIDC is configured).

## Verification

```bash
pnpm prisma:generate
pnpm exec prisma validate
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

Integration tests for PostgreSQL and RabbitMQ are gated behind `DATABASE_TEST_INTEGRATION=true` and `RABBITMQ_TEST_INTEGRATION=true` and run automatically against isolated service containers in `.github/workflows/ci.yml`.

## Documentation

- [docs/architecture.md](docs/architecture.md) — Workspace boundaries, request pipeline, and event delivery flow.
- [docs/api-reference.md](docs/api-reference.md) — Public, admin, RBAC, tenant self-service, and HMAC signing reference.
- [docs/environment-variables.md](docs/environment-variables.md) — Gateway, worker, dashboard, and observability configuration.
- [docs/production-deployment.md](docs/production-deployment.md) — Production layout (Render, Vercel, managed Postgres/Redis/RabbitMQ), CI/CD, and k6 smoke testing.
