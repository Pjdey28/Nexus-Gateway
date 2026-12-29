import { env } from "@nexus/config";
import { database, disconnectDatabase } from "@nexus/database";
import { logger } from "@nexus/logger";
import { RabbitMQClient } from "@nexus/rabbitmq";
import { startTracing, stopTracing } from "@nexus/tracing";
import { processGatewayEvent } from "./processor.js";
import { publishPendingOutboxEvents } from "./outbox.js";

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

let stopping = false;

async function runOutboxPublisher(): Promise<void> {
  while (!stopping) {
    try {
      const claimed = await publishPendingOutboxEvents(rabbit);
      if (claimed === 0) {
        await new Promise((resolve) => setTimeout(resolve, env.WORKER_POLL_INTERVAL_MS));
      }
    } catch (error) {
      logger.error({ err: error }, "Outbox poll failed; retrying");
      await new Promise((resolve) => setTimeout(resolve, env.WORKER_POLL_INTERVAL_MS));
    }
  }
}

async function startWorker(): Promise<void> {
  await startTracing(env.OTEL_EXPORTER_OTLP_ENDPOINT, "nexus-worker");
  await database.$connect();
  await rabbit.start();
  await rabbit.consume("analytics", (event, attempt) =>
    processGatewayEvent(event, attempt, env.RABBITMQ_MAX_ATTEMPTS)
  );
  await rabbit.consume("operations", (event, attempt) =>
    processGatewayEvent(event, attempt, env.RABBITMQ_MAX_ATTEMPTS)
  );

  const publisher = runOutboxPublisher();
  logger.info("Nexus background worker started");

  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;
    logger.info({ signal }, "Shutting down background worker");
    await publisher;
    await rabbit.close();
    await disconnectDatabase();
    await stopTracing();
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

void startWorker().catch(async (error: unknown) => {
  logger.error({ err: error }, "Background worker failed to start");
  await rabbit.close();
  await disconnectDatabase();
  await stopTracing();
  process.exitCode = 1;
});
