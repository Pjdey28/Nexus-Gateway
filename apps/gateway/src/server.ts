import { createApp } from "./app.js";
import { randomUUID } from "node:crypto";
import { env } from "@nexus/config";
import { RedisClient } from "@nexus/redis";
import { appendOutboxEvent, database, disconnectDatabase } from "@nexus/database";
import { CircuitBreaker, type CircuitStateName } from "./resilience/circuit-breaker.js";
import { metrics } from "@nexus/metrics";
import { startTracing, stopTracing } from "@nexus/tracing";
import { RabbitMQClient } from "@nexus/rabbitmq";
import { logger } from "@nexus/logger";
import { UpstreamHealthMonitor } from "./resilience/upstream-health.js";

const rabbitStateName = (state: CircuitStateName): "closed" | "open" | "half-open" => {
  switch (state) {
    case "CLOSED":
      return "closed";
    case "OPEN":
      return "open";
    case "HALF_OPEN":
      return "half-open";
  }
};

export async function startServer(): Promise<void> {
  await startTracing(env.OTEL_EXPORTER_OTLP_ENDPOINT, env.OTEL_SERVICE_NAME);
  const redis = new RedisClient({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    tls: env.REDIS_TLS,
    connectTimeoutMs: env.REDIS_CONNECT_TIMEOUT_MS
  });

  try {
    redis.client.on("error", () => undefined);
    await redis.connect();
  } catch {
    // The readiness endpoint reports Redis availability; startup remains controlled.
    redis.client.on("error", () => undefined);
  }

  const rabbit = new RabbitMQClient({
    hostname: env.RABBITMQ_HOST,
    port: env.RABBITMQ_PORT,
    tls: env.RABBITMQ_TLS,
    username: env.RABBITMQ_USERNAME,
    password: env.RABBITMQ_PASSWORD,
    vhost: env.RABBITMQ_VHOST,
    managementUrl: env.RABBITMQ_MANAGEMENT_URL,
    heartbeatSeconds: env.RABBITMQ_HEARTBEAT_SECONDS,
    reconnectSeconds: env.RABBITMQ_RECONNECT_SECONDS,
    retryDelayMs: env.RABBITMQ_RETRY_DELAY_MS,
    maxAttempts: env.RABBITMQ_MAX_ATTEMPTS,
    prefetch: env.RABBITMQ_PREFETCH,
    connectTimeoutMs: env.RABBITMQ_CONNECT_TIMEOUT_MS,
    log: (level, fields, message) => logger[level](fields, message)
  });
  await rabbit.start();
  const upstreamHealth = new UpstreamHealthMonitor({
    listTargets: () => database.upstreamService.findMany({
      select: {
        id: true,
        baseUrl: true,
        healthCheckPath: true,
        healthy: true
      }
    }),
    updateHealth: async (id, healthy) => {
      await database.upstreamService.update({ where: { id }, data: { healthy } });
    },
    intervalMs: env.UPSTREAM_HEALTH_CHECK_INTERVAL_MS,
    timeoutMs: env.UPSTREAM_HEALTH_CHECK_TIMEOUT_MS
  });
  upstreamHealth.start();

  const app = createApp({
    rabbitmq: rabbit,
    rabbitCheck: async () => rabbit.isConnected(),
    enqueueEvent: (event) => appendOutboxEvent(database, event),
    redisCheck: () => redis.healthCheck(),
    redisConsume: (key, limit, windowSeconds) =>
      redis.consumeRateLimit(key, limit, windowSeconds),
    cacheGet: (key) => redis.get(key),
    cacheSet: (key, value, ttlSeconds) => redis.set(key, value, ttlSeconds),
    cacheDeleteByPrefix: (prefix) => redis.deleteByPrefix(prefix),
    circuitBreaker: new CircuitBreaker(
      redis,
      5,
      30000,
      (from, to, upstreamId) => {
        metrics.recordCircuitTransition(from, to);
        const event = {
          id: randomUUID(),
          type: "circuit_breaker.state_changed" as const,
          occurredAt: new Date().toISOString(),
          serviceId: upstreamId,
          previousState: rabbitStateName(from),
          state: rabbitStateName(to)
        };
        void appendOutboxEvent(database, event).catch((error: unknown) => {
          logger.error(
            { err: error, serviceId: upstreamId },
            "Could not persist circuit-breaker state change"
          );
        });
      }
    )
  });

  try {
    await app.listen({
      host: env.HOST,
      port: env.PORT
    });

    app.log.info(
      `Gateway listening on http://${env.HOST}:${env.PORT}`
    );
  } catch (error) {
    app.log.error(error);
    await upstreamHealth.close();
    await rabbit.close();
    await redis.disconnect();
    await disconnectDatabase();
    await stopTracing();
    process.exit(1);
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "Shutting down gateway");
    await app.close();
    await upstreamHealth.close();
    await rabbit.close();
    await redis.disconnect();
    await disconnectDatabase();
    await stopTracing();
  };

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
}