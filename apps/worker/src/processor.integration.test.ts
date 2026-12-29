import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import "@nexus/config";
import { database } from "@nexus/database";
import type { GatewayEvent } from "@nexus/rabbitmq";
import { processGatewayEvent } from "./processor.js";

const integrationEnabled = process.env.DATABASE_TEST_INTEGRATION === "true";
const integrationSuite = integrationEnabled ? describe : describe.skip;

integrationSuite("PostgreSQL event persistence", () => {
  afterAll(async () => {
    await database.$disconnect();
  });

  it("persists analytics once after retry and ignores duplicate delivery", async () => {
    const tenantId = `rabbit-test-${randomUUID()}`;
    const eventId = randomUUID();
    const event: GatewayEvent = {
      id: eventId,
      type: "request.completed",
      occurredAt: new Date().toISOString(),
      tenantId,
      requestId: randomUUID(),
      method: "GET",
      route: "/integration-test",
      statusCode: 200,
      latencyMs: 4
    };

    try {
      await expect(processGatewayEvent(event, 1, 3)).rejects.toThrow();
      const failedAttempt = await database.processedEvent.findUniqueOrThrow({
        where: { eventId }
      });
      expect(failedAttempt).toMatchObject({
        status: "retrying",
        failureCount: 1,
        retryCount: 1
      });

      await database.tenant.create({
        data: {
          id: tenantId,
          name: "RabbitMQ integration test",
          slug: tenantId
        }
      });
      await processGatewayEvent(event, 2, 3);
      await processGatewayEvent(event, 3, 3);

      const [requestLogs, processedEvent] = await Promise.all([
        database.requestLog.findMany({ where: { eventId } }),
        database.processedEvent.findUniqueOrThrow({ where: { eventId } })
      ]);
      expect(requestLogs).toHaveLength(1);
      expect(processedEvent).toMatchObject({
        status: "processed",
        attempts: 2,
        failureCount: 1,
        retryCount: 1
      });
    } finally {
      await database.requestLog.deleteMany({ where: { eventId } });
      await database.processedEvent.deleteMany({ where: { eventId } });
      await database.tenant.deleteMany({ where: { id: tenantId } });
    }
  });

  it("persists operational events idempotently", async () => {
    const eventId = randomUUID();
    const event: GatewayEvent = {
      id: eventId,
      type: "audit.action",
      occurredAt: new Date().toISOString(),
      actor: "administrator",
      action: "integration.test",
      resource: "test",
      details: { source: "worker-integration" }
    };

    try {
      await processGatewayEvent(event, 1, 3);
      await processGatewayEvent(event, 2, 3);
      expect(await database.operationalEvent.count({ where: { id: eventId } })).toBe(1);
      expect(await database.processedEvent.count({ where: { eventId } })).toBe(1);
    } finally {
      await database.operationalEvent.deleteMany({ where: { id: eventId } });
      await database.processedEvent.deleteMany({ where: { eventId } });
    }
  });
});
