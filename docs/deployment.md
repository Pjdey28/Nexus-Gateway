# Docker Deployment

Set required credentials in `.env`, for example:

```text
POSTGRES_PASSWORD=change-me
REDIS_PASSWORD=change-me
```

Start infrastructure:

```powershell
docker compose -f infrastructure/docker/docker-compose.yml up -d --build
docker compose -f infrastructure/docker/docker-compose.yml ps
curl.exe http://localhost:3000/health
```

Stop containers while preserving volumes:

```powershell
docker compose -f infrastructure/docker/docker-compose.yml down
```

Restart:

```powershell
docker compose -f infrastructure/docker/docker-compose.yml up -d
```
