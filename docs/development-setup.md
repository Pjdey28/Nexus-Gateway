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

Build the dashboard with `pnpm --filter dashboard build`. Open `apps/dashboard/dist/index.html`, or serve that directory with any static HTTP server. It connects to the gateway using an administrator key entered in memory only.
