import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { env } from "@nexus/config";
import { appendOutboxEvent, database } from "@nexus/database";
import { RabbitMQClient, type GatewayEvent } from "@nexus/rabbitmq";
import { publishPendingOutboxEvents } from "./outbox.js";

const integrationEnabled =
  process.env.DATABASE_TEST_INTEGRATION === "true" &&
  process.env.RABBITMQ_TEST_INTEGRATION === "true";
const integrationSuite = integrationEnabled ? describe : describe.skip;

integrationSuite("transactional outbox delivery", () => {
  afterAll(async () => {
    await database.$disconnect();
  });

  it("publishes a committed outbox event and marks it only after confirmation", async () => {
    const event: GatewayEvent = {
      id: randomUUID(),
      type: "audit.action",
      occurredAt: new Date().toISOString(),
      actor: "administrator",
      action: "outbox.integration",
      resource: "test"
    };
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
      log: () => undefined
    });
    let received = false;

    try {
      await appendOutboxEvent(database, event);
      await rabbit.start();
      await rabbit.consume("operations", async (message) => {
        if (message.id === event.id) {
          received = true;
        }
      });
      await vi.waitFor(() => expect(rabbit.isConnected()).toBe(true), { timeout: 10_000 });

      expect(await publishPendingOutboxEvents(rabbit)).toBeGreaterThan(0);
      await vi.waitFor(() => expect(received).toBe(true), { timeout: 10_000 });
      const persisted = await database.outboxEvent.findUniqueOrThrow({
        where: { id: event.id }
      });
      expect(persisted.publishedAt).toBeInstanceOf(Date);
      expect(persisted.lastError).toBeNull();
    } finally {
      await rabbit.close();
      await database.outboxEvent.deleteMany({ where: { id: event.id } });
    }
  }, 30_000);
});
