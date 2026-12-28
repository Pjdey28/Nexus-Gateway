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
