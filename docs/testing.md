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
