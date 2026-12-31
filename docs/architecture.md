# Architecture

Nexus Gateway is organized as a pnpm workspace with three deployable applications and twelve shared packages.

## Applications

- `apps/gateway`: Fastify 5 HTTP server handling proxying, authentication, RBAC, rate limiting, response caching, response transformation, compression, streaming, active upstream health probing, metrics, and tracing.
- `apps/worker`: Background Node.js process that polls the PostgreSQL `OutboxEvent` table with `FOR UPDATE SKIP LOCKED`, publishes confirmed events to RabbitMQ, and consumes `analytics` and `operations` queues idempotently into `RequestLog` and `OperationalEvent`.
- `apps/dashboard`: React 19 + TypeScript + Vite operational console and isolated tenant self-service portal.

## Shared Packages

- `packages/auth`: HMAC-SHA256 API-key generation/verification and RS256/ES256 JWT / OIDC discovery verifiers.
- `packages/config`: Zod-validated runtime environment parser (`SERVICE_ROLE=gateway|worker`).
- `packages/constants`: Shared HTTP status codes, header names, and error codes.
- `packages/contracts`: Typed API success, error, and health response envelopes.
- `packages/database`: Prisma client, tenant repository, and transactional outbox helper.
- `packages/errors`: `HttpError` and validation error types.
- `packages/logger`: Pino structured logger with ISO timestamps and secret redaction.
- `packages/metrics`: Bounded in-memory JSON snapshot and Prometheus registry (bounded labels only; tenant IDs and raw paths are excluded from Prometheus labels).
- `packages/rabbitmq`: `amqp-connection-manager` client declaring durable `nexus.events`, `nexus.retry`, and `nexus.dead` exchanges/queues plus management API reader.
- `packages/redis`: `ioredis` client, atomic Lua rate limiter, and `SCAN`/`DEL` prefix cache purge helper.
- `packages/tracing`: OpenTelemetry `NodeSDK`, W3C `traceparent`/`tracestate` propagation, and OTLP/HTTP export.
- `packages/validators`: Reusable Zod schemas.

## Request Lifecycle (Proxy Path)

1. `correlationPlugin` validates an incoming `x-correlation-id` / `x-request-id` or generates a UUID, echoing both on the response.
2. `tracingPlugin` extracts W3C trace context and opens a server span.
3. `corsPlugin` enforces exact allowlisted origins (no wildcards) with credential support for admin session cookies.
4. `authenticateTenant` resolves `x-api-key` (HMAC lookup) or `Authorization: Bearer` (JWT/OIDC).
5. Atomic Redis Lua rate limiting runs per `(tenantId, apiKeyId)`; fails closed with `503` if Redis is unavailable.
6. Route matcher selects an exact `publicPath` match or the longest trailing wildcard prefix (`/*`).
7. IP allow/deny CIDR filtering runs (deny takes precedence) using `request.ip` and explicit `TRUST_PROXY`.
8. Optional HMAC-SHA256 request signature verification validates `x-nexus-timestamp` and `x-nexus-signature` within a 300s skew window.
9. Eligible JSON `GET` requests check the tenant/route/key-scoped Redis response cache (`x-nexus-cache: HIT|MISS`).
10. Load balancer filters out unhealthy upstreams and open Redis-backed circuit breakers, then selects a target via `ROUND_ROBIN`, `WEIGHTED_ROUND_ROBIN`, `LEAST_CONNECTIONS`, `CANARY`, `BLUE_GREEN`, or signed `STICKY_SESSION`.
11. `@fastify/reply-from` proxies over a keep-alive agent pool, strips credential and hop-by-hop headers, injects correlation and W3C trace headers, retries only idempotent bodyless requests (`GET`, `HEAD`, `OPTIONS`), and records circuit-breaker outcomes.
12. `compressionPlugin` gzips eligible responses >= 1 KiB while leaving `text/event-stream` and already-encoded payloads unbuffered.
13. `onSend` emits metrics and appends events (`request.completed`, `request.failed`, `rate_limit.exceeded`, `upstream.failure`) to the PostgreSQL outbox.

## Multi-Tenant Isolation

All configuration and log tables (`ApiKey`, `GatewayRoute`, `UpstreamService`, `RateLimitPolicy`, `RequestLog`, `AuditLog`) are keyed by `tenantId` with composite unique constraints (`[tenantId, publicPath]`, `[tenantId, name]`). Redis keys for rate limiting, response caching, and sticky session cookies are scoped per tenant and route/key.
