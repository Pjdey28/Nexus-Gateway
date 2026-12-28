# Nexus Gateway Architecture

Nexus Gateway is a TypeScript/Fastify API gateway organized as a pnpm workspace.

## Responsibilities

- `apps/gateway`: HTTP server, middleware, plugins, and application startup.
- `packages/config`: validated environment configuration.
- `packages/errors`: HTTP and validation error types.
- `packages/logger`: Pino logging and request access logging.
- `packages/constants`: shared HTTP status, headers, content types, and error codes.
- `packages/contracts`: typed API success, error, and health response shapes.
- `packages/validators`: reusable Zod schemas.
- `packages/database`: Prisma client and tenant repositories.
- `packages/redis`: shared Redis connection and operational helpers.
- `packages/auth`: cryptographic API-key generation and verification.
- `packages/metrics`: bounded in-memory request summaries and Prometheus metrics.
- `packages/tracing`: OpenTelemetry request spans and OTLP trace export.

Infrastructure is isolated under `infrastructure/`.
