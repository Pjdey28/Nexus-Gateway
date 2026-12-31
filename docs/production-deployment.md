# Production Deployment

## Recommended Layout

- **Gateway (Render Web Service):** Build from `infrastructure/docker/Dockerfile`. Use the default start command (`pnpm prisma:migrate:deploy && node apps/gateway/dist/index.js`), health check `/ready`, port `3000`, `NODE_ENV=production`, `SERVICE_ROLE=gateway`.
- **Worker (Render Background Worker):** Build from the same image. Override start command to `node apps/worker/dist/index.js`, `NODE_ENV=production`, `SERVICE_ROLE=worker`.
- **Dashboard (Vercel):** Root directory `apps/dashboard`, build command `pnpm build`, output directory `dist`. Set `VITE_API_URL` to the public gateway origin and add the exact Vercel HTTPS origin to the gateway's `CORS_ORIGINS`.
- **PostgreSQL 17+:** Managed TLS-enabled database (`DATABASE_URL`).
- **Redis:** Managed TLS-enabled instance (`REDIS_TLS=true`).
- **RabbitMQ:** Managed or private-network AMQPS broker (`RABBITMQ_TLS=true`, port `5671`, private `RABBITMQ_MANAGEMENT_URL`). Do not expose AMQP or management ports publicly.

## Release Checklist

1. Generate distinct production values for `API_KEY_PEPPER` (32+ chars), `STICKY_SESSION_SECRET` (32+ chars), `ADMIN_API_KEY` (16+ chars) and/or `ADMIN_CREDENTIALS`, and database/Redis/RabbitMQ credentials.
2. Set `CORS_ORIGINS` to exact HTTPS origins (required for `HttpOnly` cookie sessions with `Access-Control-Allow-Credentials: true`).
3. If deployed behind a load balancer or reverse proxy, set `TRUST_PROXY` to the proxy IP(s) so IP filtering uses the real client IP.
4. For JWT/OIDC, configure HTTPS `OIDC_DISCOVERY_URL` + `OIDC_AUDIENCE` (or `JWT_JWKS_URL` + `JWT_ISSUER` + `JWT_AUDIENCE`).
5. Optionally point `OTEL_EXPORTER_OTLP_ENDPOINT` to a private OTLP/HTTP collector.
6. Ensure `DATABASE_TEST_INTEGRATION` and `RABBITMQ_TEST_INTEGRATION` remain unset/`false`.
7. Never run `docker compose down -v` or `prisma migrate dev` against production data.

## CI/CD Workflows

- `.github/workflows/ci.yml`: Runs Prisma validate/migrate, workspace build, typecheck, lint, unit + Postgres/RabbitMQ integration tests, `pnpm audit --prod --audit-level high`, and Docker image build on PRs and pushes to `main`.
- `.github/workflows/container.yml`: Publishes to GHCR when repository variable `ENABLE_CONTAINER_PUBLISH=true`.
- `.github/workflows/deploy.yml`: Manual `workflow_dispatch` trigger calling `RENDER_DEPLOY_HOOK` from a protected `production` GitHub environment.

## Smoke Load Test

`tests/load/gateway.js` provides a bounded k6 baseline (max 25 VUs, 50s, thresholds: `p(95)<500ms`, `<1%` failure):

```powershell
$env:BASE_URL = "http://127.0.0.1:3000"
$env:VUS = "5"
k6 run --include-system-env-vars tests/load/gateway.js
```

To test a proxied route against an authorized staging target, also set `ALLOW_EXTERNAL_TARGET=true`, `PROXY_PATH`, and `API_KEY`, then clear `API_KEY` after the run.

## Broker Outage Recovery Check

1. Stop RabbitMQ: `docker compose --env-file .env -f infrastructure/docker/docker-compose.yml stop rabbitmq`
2. Confirm `GET /ready` returns `503` with `rabbitmq: unavailable`.
3. Send an authenticated request and confirm the dashboard **RabbitMQ** tab shows `Pending outbox` increasing.
4. Restart RabbitMQ with `start rabbitmq` and confirm `Pending outbox` drains to `0` and `/ready` returns `200`.
