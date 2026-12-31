# API Reference

All JSON endpoints use the envelope `{ "success": true, "data": ... }` on success and `{ "success": false, "error": { "code", "message", "details?" } }` on error. Responses include `x-correlation-id` and `x-request-id`.

## Public and Observability Endpoints

- `GET /health?verbose=true|false`: Liveness probe.
- `GET /ready`: Checks PostgreSQL, Redis, and RabbitMQ connectivity (`200` or `503`).
- `GET /metrics`: Bounded in-memory JSON snapshot used by the dashboard.
- `GET /metrics/prometheus`: Prometheus exposition format. In production, requires `Authorization: Bearer <ADMIN_API_KEY>`.

## Administrator Authentication and RBAC

Authenticate using either:
- **Cookie session (browser):** `POST /admin/login` with `{ "key": "<key>" }` sets a signed `HttpOnly; SameSite=Lax` cookie (`nexus_admin_session`, `Secure` in production, 8h TTL). Clear with `POST /admin/logout`. Check active session with `GET /admin/session`.
- **Header (CLI/automation):** `x-admin-key: <key>`.

Failed authentication attempts are limited to 10 per IP per 60 seconds.

| Role | Permissions |
| --- | --- |
| `viewer` | Read-only access to status, metrics, tenants, keys (masked), routes, upstreams, analytics, logs, RabbitMQ, and audit logs. |
| `operator` | `viewer` plus create/edit/delete upstreams and routes, canary weights, blue-green switches, cache purge, and rate-limit updates. |
| `admin` (`ADMIN_API_KEY`) | `operator` plus create/update tenants and issue/revoke API keys. |

## Administrator Endpoints

- `GET /admin/status` (`viewer+`): Returns `{ authenticated, role, actor }`.
- `GET /admin/rabbitmq` (`viewer+`): Connection state, queue counts (via broker management API), retries, failures, dead letters, and pending outbox count.
- `GET /admin/audit-logs?tenantId=&action=&from=&to=&limit=&cursor=` (`viewer+`): Cursor-paginated audit trail.
- `GET /admin/tenants` (`viewer+`) / `GET /admin/tenants/:tenantId` (`viewer+`)
- `POST /admin/tenants` (`admin`) / `PATCH /admin/tenants/:tenantId` (`admin`)
- `GET /admin/tenants/:tenantId/api-keys` (`viewer+`)
- `POST /admin/tenants/:tenantId/api-keys` (`admin`): Body `{ name?, expiresAt? }`. Returns `secret` once.
- `POST /admin/tenants/:tenantId/api-keys/:keyId/revoke` (`admin`)
- `GET /admin/tenants/:tenantId/upstreams` (`viewer+`): Includes live Redis circuit state.
- `POST /admin/tenants/:tenantId/upstreams` (`operator+`): Body `{ name, baseUrl, timeoutMs?, weight?, healthCheckPath? }`.
- `PATCH /admin/tenants/:tenantId/upstreams/:upstreamId` (`operator+`): Updates any subset of `name`, `baseUrl`, `timeoutMs`, `weight`, `healthCheckPath`, `healthy`.
- `DELETE /admin/tenants/:tenantId/upstreams/:upstreamId` (`operator+`): Removes upstream and detaches it from routes.
- `GET /admin/tenants/:tenantId/routes` (`viewer+`)
- `POST /admin/tenants/:tenantId/routes` (`operator+`): Body `{ name, publicPath, methods, balancingStrategy?, retryCount?, requireRequestSignature?, responseTransform?, cacheTtlSeconds?, allowedIps?, deniedIps?, upstreamIds? }`. `publicPath` may be exact (`/catalog`) or end with a wildcard (`/v1/users/*`).
- `PATCH /admin/tenants/:tenantId/routes/:routeId` (`operator+`): Partial update including `active` (pause/resume) and `responseTransform: null` to clear.
- `DELETE /admin/tenants/:tenantId/routes/:routeId` (`operator+`): Deletes route and purges its cached responses.
- `PUT /admin/tenants/:tenantId/routes/:routeId/blue-green` (`operator+`): Body `{ activeUpstreamId }`.
- `POST /admin/tenants/:tenantId/routes/:routeId/cache/purge` (`operator+`): Purges cached Redis entries for that route only.
- `GET /admin/tenants/:tenantId/rate-limit` (`viewer+`) / `PUT /admin/tenants/:tenantId/rate-limit` (`operator+`)
- `GET /admin/tenants/:tenantId/analytics?from=&to=` (`viewer+`): Totals, P95/mean latency, distributions, and `timeseries` buckets.
- `GET /admin/tenants/:tenantId/request-logs` (`viewer+`): Latest 100 persisted logs.

## Tenant Self-Service Portal Endpoints

Send `x-api-key: <tenant-key>` (or `Authorization: Bearer <jwt>` when JWT/OIDC is configured). Every query is scoped strictly to the authenticated `tenantId`.

- `GET /tenant/me`: Returns `{ tenantId, tenantSlug, apiKeyId }`.
- `GET /tenant/routes`: Active routes for the tenant.
- `GET /tenant/rate-limit`: Active rate-limit policy.
- `GET /tenant/analytics?from=&to=`: Tenant analytics with `timeseries` buckets.
- `GET /tenant/request-logs`: Latest 100 persisted logs for the tenant.
- `GET /tenant/api-keys`: Masked key metadata (prefixes, expiration, last use).
- `POST /tenant/api-keys/rotate`: Atomically revokes the caller's API key and issues a new one (returns `secret` once). Rejected for JWT sessions.

## HMAC Request Signing

For routes with `requireRequestSignature: true`, send:
- `x-nexus-timestamp`: Unix timestamp in seconds (must be within 300 seconds of server time).
- `x-nexus-signature`: base64url HMAC-SHA256 keyed with the tenant API key over:

```text
{timestamp}\n{UPPERCASE_METHOD}\n{path_and_query}\n{body_sha256_hex}
```

`body_sha256_hex` is the lowercase hex SHA-256 digest of empty bytes when there is no body, raw UTF-8 for string payloads, or compact `JSON.stringify(body)` for parsed JSON payloads.
