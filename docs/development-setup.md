# Development Setup

## Prerequisites

- Node.js 22
- pnpm 10
- Docker and Docker Compose

## Local setup

```powershell
pnpm install
Copy-Item .env.example .env
pnpm dev
```

The gateway listens on `http://localhost:3000/health` by default.

## Dashboard

Start the gateway and Docker dependencies, then run the dashboard in another terminal:

```powershell
pnpm --filter dashboard dev
```

Open `http://127.0.0.1:5173`. The development server proxies API calls to the local gateway, so browser CORS settings are not needed. Enter the administrator key from `.env` in the dashboard; it remains in page memory and is not saved to browser storage. The production assets can be built with `pnpm --filter dashboard build`.
