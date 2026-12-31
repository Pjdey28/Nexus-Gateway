# Environment Variables

Copy `.env.example` to `.env` for local development. In production, provide values via your platform's secret manager and never commit `.env`.

## Core Runtime

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `SERVICE_ROLE` | `gateway` | `gateway` or `worker` (allows worker to omit gateway-only secrets) |
| `HOST` | `0.0.0.0` | HTTP bind host |
| `PORT` | `3000` | HTTP listen port |
| `TRUST_PROXY` | empty | Comma-separated exact trusted proxy IPs for client IP resolution |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, or `trace` |
| `CORS_ORIGINS` | empty | Comma-separated exact HTTP(S) origins (no wildcards or paths) |

## Data Stores and Messaging

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | local URL | PostgreSQL connection string (required in production) |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | `nexus_gateway` / `nexus` / required | Docker Compose PostgreSQL initialization |
| `REDIS_HOST` / `REDIS_PORT` | `127.0.0.1` / `6379` | Redis endpoint |
| `REDIS_PASSWORD` | empty | Optional Redis password |
| `REDIS_TLS` | `false` | Enable TLS for Redis connections |
| `REDIS_CONNECT_TIMEOUT_MS` | `5000` | Redis connect timeout |
| `RABBITMQ_HOST` / `RABBITMQ_PORT` | `127.0.0.1` / `5672` | RabbitMQ AMQP endpoint (commonly `5671` with TLS) |
| `RABBITMQ_TLS` | `false` | Enable AMQPS |
| `RABBITMQ_USERNAME` / `RABBITMQ_PASSWORD` | `nexus` / required in prod | RabbitMQ credentials |
| `RABBITMQ_VHOST` | `/` | RabbitMQ virtual host |
| `RABBITMQ_MANAGEMENT_URL` | `http://127.0.0.1:15672` | Private management API URL (server-side only) |
| `RABBITMQ_HEARTBEAT_SECONDS` | `30` | AMQP heartbeat |
| `RABBITMQ_RECONNECT_SECONDS` | `5` | Reconnect interval |
| `RABBITMQ_RETRY_DELAY_MS` | `5000` | Retry queue TTL before redelivery |
| `RABBITMQ_MAX_ATTEMPTS` | `5` | Attempts before dead-lettering |
| `RABBITMQ_PREFETCH` | `20` | Consumer prefetch count |
| `RABBITMQ_CONNECT_TIMEOUT_MS` | `3000` | Broker connect timeout |
| `WORKER_POLL_INTERVAL_MS` | `1000` | Outbox poll interval when idle |

## Security and Authentication

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_API_KEY` | required in prod if no `ADMIN_CREDENTIALS` | Full administrator key (16+ chars); also used as bearer token for `/metrics/prometheus` |
| `ADMIN_CREDENTIALS` | `[]` | JSON array of `{ "id", "key", "role" }` entries (`admin`, `operator`, or `viewer`; unique IDs and keys, 16+ chars each) |
| `API_KEY_PEPPER` | required in prod | HMAC-SHA256 pepper for hashing tenant API keys (32+ chars) |
| `STICKY_SESSION_SECRET` | unset | Secret (32+ chars) for signing sticky session cookies and admin session cookies |
| `JWT_JWKS_URL` / `JWT_ISSUER` / `JWT_AUDIENCE` | unset | Explicit JWKS verification (must be set together; HTTPS in prod) |
| `JWT_TENANT_CLAIM` | `tenant_id` | JWT claim containing the tenant ID |
| `OIDC_DISCOVERY_URL` / `OIDC_AUDIENCE` | unset | OIDC discovery mode (mutually exclusive with explicit `JWT_*`; HTTPS in prod) |

## Upstreams and Observability

| Variable | Default | Description |
| --- | --- | --- |
| `UPSTREAM_KEEP_ALIVE` | `true` | Reuse upstream HTTP/HTTPS sockets |
| `UPSTREAM_MAX_SOCKETS` | `128` | Max sockets per host in agent pool |
| `UPSTREAM_KEEP_ALIVE_MSECS` | `1000` | TCP keep-alive probe delay |
| `UPSTREAM_HEALTH_CHECK_INTERVAL_MS` | `10000` | Upstream health probe interval |
| `UPSTREAM_HEALTH_CHECK_TIMEOUT_MS` | `2000` | Upstream health probe timeout |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | OTLP/HTTP collector base URL (gateway appends `/v1/traces`) |
| `OTEL_SERVICE_NAME` | `nexus-gateway` | OpenTelemetry service name |
| `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` | `admin` / change-me | Local Grafana credentials |

## Dashboard (Build-Time)

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_URL` | empty (uses `/api` Vite proxy) | Public gateway origin for static deployments (e.g., `https://api.example.com`). Contains no secrets. |
