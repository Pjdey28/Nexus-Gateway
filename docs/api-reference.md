# API Reference

## Public health endpoints

- `GET /health`: liveness response.
- `GET /ready`: PostgreSQL and Redis readiness response.

## Tenant authentication

Send `x-api-key: <key>` to tenant endpoints.

- `GET /tenant/me`: returns the authenticated tenant and API-key identifiers.

## Administrator endpoints

Send `x-admin-key: <administrator-key>` to administrator endpoints.

- `GET /admin/status`: verifies administrator authentication.
- `GET /admin/tenants`: lists tenants.
- `POST /admin/tenants`
- `GET /admin/tenants/:tenantId`
- `POST /admin/tenants/:tenantId/api-keys`
- `GET /admin/tenants/:tenantId/api-keys`
- `POST /admin/tenants/:tenantId/api-keys/:keyId/revoke`
- `POST /admin/tenants/:tenantId/upstreams`
- `GET /admin/tenants/:tenantId/upstreams`
- `POST /admin/tenants/:tenantId/routes`
- `GET /admin/tenants/:tenantId/routes`
- `GET /admin/tenants/:tenantId/rate-limit`
- `PUT /admin/tenants/:tenantId/rate-limit`

Routes may reference multiple upstreams. Healthy targets are selected with round-robin or weighted selection. Upstream failures update a shared Redis-backed circuit-breaker state.

## Analytics

- `GET /metrics`: in-memory gateway metrics.
- `GET /admin/tenants/:tenantId/analytics?from=&to=`: persisted tenant analytics with optional date range.
- `GET /admin/tenants/:tenantId/request-logs`: recent redacted request logs.

API-key creation returns the complete secret once. Subsequent list and detail responses omit key hashes and never return the original secret.
