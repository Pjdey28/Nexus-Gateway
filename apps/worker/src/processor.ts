import type { Prisma } from "@prisma/client";
import { database } from "@nexus/database";
import type { GatewayEvent } from "@nexus/rabbitmq";

export async function processGatewayEvent(
  event: GatewayEvent,
  deliveryAttempt: number,
  maxAttempts: number
): Promise<void> {
  try {
    await database.$transaction(async (transaction) => {
      const current = await transaction.processedEvent.findUnique({
        where: { eventId: event.id }
      });
      if (current?.status === "processed") {
        return;
      }

      await transaction.processedEvent.upsert({
        where: { eventId: event.id },
        create: {
          eventId: event.id,
          eventType: event.type,
          status: "processing",
          attempts: deliveryAttempt
        },
        update: {
          eventType: event.type,
          status: "processing",
          attempts: deliveryAttempt
        }
      });

      if (event.type === "request.completed" || event.type === "request.failed") {
        await transaction.requestLog.upsert({
          where: { eventId: event.id },
          create: {
            eventId: event.id,
            tenantId: event.tenantId,
            method: event.method,
            route: event.route,
            statusCode: event.statusCode,
            latencyMs: Math.round(event.latencyMs),
            upstreamId: event.serviceId ?? null
          },
          update: {}
        });
      } else {
        await transaction.operationalEvent.upsert({
          where: { id: event.id },
          create: {
            id: event.id,
            eventType: event.type,
            payload: JSON.parse(JSON.stringify(event)) as Prisma.InputJsonValue,
            occurredAt: new Date(event.occurredAt)
          },
          update: {}
        });
      }

      await transaction.processedEvent.update({
        where: { eventId: event.id },
        data: {
          status: "processed",
          attempts: deliveryAttempt,
          lastError: null,
          processedAt: new Date()
        }
      });
    });
  } catch (error) {
    const terminalFailure = deliveryAttempt >= maxAttempts;
    const lastError = error instanceof Error ? error.message.slice(0, 1000) : "Unknown event processing error";
    await database.processedEvent.upsert({
      where: { eventId: event.id },
      create: {
        eventId: event.id,
        eventType: event.type,
        status: terminalFailure ? "failed" : "retrying",
        attempts: deliveryAttempt,
        failureCount: 1,
        retryCount: terminalFailure ? 0 : 1,
        lastError
      },
      update: {
        status: terminalFailure ? "failed" : "retrying",
        attempts: deliveryAttempt,
        failureCount: { increment: 1 },
        ...(terminalFailure ? {} : { retryCount: { increment: 1 } }),
        lastError
      }
    });
    throw error;
  }
}
