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
