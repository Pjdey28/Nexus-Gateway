import { createApp } from "./app.js";
import { env } from "@nexus/config";
import { RedisClient } from "@nexus/redis";
import { disconnectDatabase } from "@nexus/database";
import { CircuitBreaker } from "./resilience/circuit-breaker.js";

export async function startServer(): Promise<void> {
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

  const app = createApp({
    redisCheck: () => redis.healthCheck(),
    redisConsume: (key, limit, windowSeconds) =>
      redis.consumeRateLimit(key, limit, windowSeconds),
    circuitBreaker: new CircuitBreaker(redis)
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
    await redis.disconnect();
    await disconnectDatabase();
    process.exit(1);
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "Shutting down gateway");
    await app.close();
    await redis.disconnect();
    await disconnectDatabase();
  };

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
}