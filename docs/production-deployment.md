# Production deployment

This repository does not contain production credentials. Deploy only after creating the managed services and adding each secret in the provider's secret manager; do not copy local `.env` values into source control.

## Suggested provider layout

- **API:** Render Web Service, using the `infrastructure/docker/Dockerfile` container. Configure the health check as `/ready`, expose port `3000`, and set the service start command to the image default so Prisma migrations run before the gateway starts.
- **Dashboard:** Vercel project rooted at `apps/dashboard`. Set the build-time `VITE_API_URL` to the public API origin and set the gateway's exact `CORS_ORIGINS` to the dashboard origin. The admin key is entered in the dashboard and held only in page memory.
- **Database:** managed PostgreSQL 17 or newer. Set `DATABASE_URL` to the provider's TLS-enabled connection URL.
- **Rate limits and circuits:** managed Redis with TLS enabled. Configure `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, and `REDIS_TLS=true`.
- **Required gateway secrets:** `ADMIN_API_KEY` (at least 16 characters), `API_KEY_PEPPER` (at least 32 characters), the database URL, and Redis credentials. Rotate them through the respective secret managers.
- **CORS:** set `CORS_ORIGINS` to exact HTTPS dashboard origins. Never use `*` for an authenticated management console.
- **Tracing:** optionally point `OTEL_EXPORTER_OTLP_ENDPOINT` to the provider's private OTLP/HTTP collector. Do not expose collector ingestion ports publicly.

Apply database changes using the release image's migration step (`pnpm prisma:migrate:deploy`); do not use `prisma migrate dev` in production. Ensure the database backup and restore procedure is tested before first deployment.

The `container.yml` workflow builds on pushes and supports manual dispatch. Set repository variable `ENABLE_CONTAINER_PUBLISH=true` only after granting the workflow `packages: write` permission; otherwise it builds without publishing. After the image publish succeeds, the manual `deploy.yml` workflow can trigger Render from `main`; it requires `RENDER_DEPLOY_HOOK` in a protected GitHub `production` environment. Configure the provider's webhook outside source control; no deploy hook is configured by default.

## Local setup and verification

1. Copy `.env.example` to `.env` and edit the file. Set distinct values for `POSTGRES_PASSWORD`, `RABBITMQ_PASSWORD`, `ADMIN_API_KEY` (at least 16 characters), and `API_KEY_PEPPER` (at least 32 characters). Keep credentials in `.env` or a secret manager; do not put them in commands, source control, or dashboard build variables.
2. From the repository root, run `pnpm install`, `pnpm docker:config`, then `pnpm docker:up`. The gateway runs Prisma migrations before starting; the separate worker waits for the gateway and consumes events. Check `pnpm docker:ps` and `pnpm docker:logs`.
3. Confirm `http://localhost:3000/ready` reports PostgreSQL, Redis, and RabbitMQ as ready. Open RabbitMQ management at `http://localhost:15672` (local loopback only) and the dashboard at `http://127.0.0.1:5173` after running `pnpm --filter dashboard dev`. Connect the dashboard using `ADMIN_API_KEY` from `.env`; RabbitMQ credentials stay server-side.
4. In the dashboard, create a tenant and API key, add an upstream that is reachable from the gateway container, create a route to it, and send requests through the route using the new tenant API key. Check persisted request analytics, audit events, and the RabbitMQ page. The RabbitMQ panel refreshes every 10 seconds and reports queue counts from the broker management API, worker failures/retries from PostgreSQL, and pending outbox events.
5. To verify durable behavior during a broker outage, run `docker compose --env-file .env -f infrastructure/docker/docker-compose.yml stop rabbitmq`, send an authenticated request, and observe the gateway readiness become degraded and the dashboard's pending outbox count increase. Restore RabbitMQ with the matching `start rabbitmq` command; the gateway and worker reconnect, publish the pending events, and the outbox count drains. Do not remove Docker volumes while testing recovery.
6. To run database and broker integration tests without entering a password in the shell, set `RABBITMQ_TEST_INTEGRATION=true` and `DATABASE_TEST_INTEGRATION=true` in `.env` while the local stack is running. Then run `pnpm --filter @nexus/rabbitmq test` and `pnpm --filter worker test`; the tests read connection settings from `.env` and exercise confirmed publishing, acknowledgements, retry/DLQ routing, reconnection, shutdown, outbox delivery, PostgreSQL event persistence, and duplicate-delivery idempotency.
7. Run the repository checks with `pnpm prisma:generate`, `pnpm exec prisma validate`, `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test`. For local Prometheus and Grafana, run `pnpm docker:observability`; they are bound to loopback. RabbitMQ metrics are scraped internally on port `15692`.

The Compose file binds local AMQP and management ports to `127.0.0.1` only. In production, do not publish RabbitMQ ports; use a private service network or a managed broker reachable from both gateway and worker. Configure `RABBITMQ_TLS=true` with the provider's TLS port (commonly `5671`), a private `RABBITMQ_MANAGEMENT_URL`, and broker credentials in the provider's secret manager. The management API is queried only by the authenticated gateway backend and its credentials are never sent to the browser.

Deploy the gateway and worker from the same built image as separate services. Run `pnpm prisma:migrate:deploy` once as a release/migration job before switching traffic. Keep the gateway's default command for gateway instances; set the worker start command to `node apps/worker/dist/index.js`. Give both services the same database and RabbitMQ configuration, but only the gateway needs Redis and the administrator API key. Configure a persistent RabbitMQ volume for self-hosted deployments, health checks, alerts for growing outbox/retry/dead-letter queues, and a tested backup/restore procedure. Do not use `docker compose down -v` on data-bearing environments.
