# Testing

Run all workspace tests:

```powershell
pnpm test
```

Build and typecheck:

```powershell
pnpm build
pnpm typecheck
pnpm lint
```

Gateway HTTP integration tests use Fastify's `inject()` method. Unit tests cover configuration, errors, contracts, and validators.

## Prisma and Redis

```powershell
pnpm prisma:generate
pnpm prisma:migrate
pnpm prisma:migrate:deploy
pnpm prisma:seed
```

PostgreSQL and Redis integration tests use Docker Compose services. Do not run destructive database commands automatically.

Analytics tests cover metrics totals, latency, status distribution, and tenant-scoped persistence. Dashboard tests cover build inputs and API URL construction.
