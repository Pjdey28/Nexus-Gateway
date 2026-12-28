# Docker Deployment

Set required credentials in the root `.env`. The workspace Docker helper reads this file automatically; you do not need to set shell variables:

```text
POSTGRES_PASSWORD=change-me
REDIS_PASSWORD=change-me
```

Start infrastructure:

```powershell
.\scripts\docker.ps1 up
.\scripts\docker.ps1 ps
curl.exe http://localhost:3000/health
```

Stop containers while preserving volumes:

```powershell
.\scripts\docker.ps1 down
```

Restart:

```powershell
.\scripts\docker.ps1 restart
```

Start the optional local metrics, dashboards, and tracing stack with `pnpm docker:observability`. See [observability.md](./observability.md) for credentials, endpoints, and OTLP configuration.

The GitHub Actions workflows run validation and build the container on pull requests and pushes to `main`. The container workflow publishes to GHCR only when the repository variable `ENABLE_CONTAINER_PUBLISH` is set to `true`; it uses the workflow's scoped `GITHUB_TOKEN`. See [production deployment](./production-deployment.md) for Render, Vercel, managed PostgreSQL, and Redis setup.
