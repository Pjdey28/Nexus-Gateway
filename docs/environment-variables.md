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
| `ADMIN_API_KEY` | required in production | Administrator management credential |
| `API_KEY_PEPPER` | required in production | HMAC pepper for stored API-key hashes |
| `POSTGRES_DB` | `nexus_gateway` | Docker PostgreSQL database |
| `POSTGRES_USER` | `nexus` | Docker PostgreSQL user |
| `POSTGRES_PASSWORD` | required for Compose | Docker PostgreSQL password |

`DATABASE_URL` is required in production. Do not commit `.env` or production secrets.
