# Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `HOST` | `0.0.0.0` | HTTP bind host |
| `PORT` | `3000` | HTTP port |
| `LOG_LEVEL` | `info` | Pino log level |
| `DATABASE_URL` | Local development URL | PostgreSQL connection URL |
| `REDIS_HOST` | `127.0.0.1` | Redis hostname |
| `REDIS_PORT` | `6379` | Redis port |
| `REDIS_PASSWORD` | empty | Optional Redis password |
| `REDIS_TLS` | `false` | Enable Redis TLS |
| `REDIS_CONNECT_TIMEOUT_MS` | `5000` | Redis connection timeout |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | Optional OTLP/HTTP collector base URL; traces are sent to its `/v1/traces` endpoint |
| `OTEL_SERVICE_NAME` | `nexus-gateway` | Service name attached to exported traces |
| `ADMIN_API_KEY` | required in production | Administrator management credential |
| `API_KEY_PEPPER` | required in production | HMAC pepper for stored API-key hashes |
| `CORS_ORIGINS` | empty | Comma-separated exact HTTP(S) origins allowed to call the gateway from browsers; empty disables cross-origin access |
| `POSTGRES_DB` | `nexus_gateway` | Docker PostgreSQL database |
| `POSTGRES_USER` | `nexus` | Docker PostgreSQL user |
| `POSTGRES_PASSWORD` | required for Compose | Docker PostgreSQL password |
| `GRAFANA_ADMIN_USER` | `admin` | Local observability Grafana login |
| `GRAFANA_ADMIN_PASSWORD` | `local-only-change-me` | Local observability Grafana password; change before exposing Grafana beyond localhost |

`CORS_ORIGINS` accepts exact origins such as `https://console.example.com,http://localhost:5173`; paths, wildcards, and non-HTTP schemes are rejected. An empty value denies cross-origin browser requests. Same-origin requests and non-browser clients are unaffected.

The dashboard's build-time `VITE_API_URL` is separate from gateway runtime variables and contains no secret. Set it in `apps/dashboard/.env` or the static-host build environment to the gateway origin (for example, `https://api.example.com`); leave it unset locally to use the Vite `/api` development proxy. Cross-origin deployments must also allow the dashboard origin in `CORS_ORIGINS`.

`DATABASE_URL` is required in production. Do not commit `.env` or production secrets.
