import type { Prisma } from "@prisma/client";
import { database } from "@nexus/database";
import {
  GatewayEventSchema,
  type GatewayEvent
} from "@nexus/rabbitmq";
import { logger } from "@nexus/logger";

interface ClaimedOutboxEvent {
  id: string;
  payload: Prisma.JsonValue;
  attempts: number;
}

const outboxBatchSize = 50;
type EventPublisher = { publish(event: GatewayEvent): Promise<void> };

async function claimOutboxEvents(): Promise<ClaimedOutboxEvent[]> {
  return database.$queryRaw<ClaimedOutboxEvent[]>`
    WITH claimed AS (
      SELECT "id"
      FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL
        AND "nextAttemptAt" <= NOW()
        AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - INTERVAL '30 seconds')
      ORDER BY "createdAt"
      LIMIT ${outboxBatchSize}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "OutboxEvent" AS outbox
    SET "lockedAt" = NOW(), "attempts" = outbox."attempts" + 1
    FROM claimed
    WHERE outbox."id" = claimed."id"
    RETURNING outbox."id", outbox."payload", outbox."attempts"
  `;
}

export async function publishPendingOutboxEvents(rabbit: EventPublisher): Promise<number> {
  const events = await claimOutboxEvents();
  for (const row of events) {
    try {
      const event: GatewayEvent = GatewayEventSchema.parse(row.payload);
      await rabbit.publish(event);
      await database.outboxEvent.update({
        where: { id: row.id },
        data: { publishedAt: new Date(), lockedAt: null, lastError: null }
      });
    } catch (error) {
      const now = Date.now();
      const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts, 6));
      const lastError = error instanceof Error ? error.message.slice(0, 1000) : "Unknown outbox error";
      try {
        await database.outboxEvent.update({
          where: { id: row.id },
          data: {
            lockedAt: null,
            nextAttemptAt: new Date(now + delayMs),
            lastError
          }
        });
      } catch (updateError) {
        logger.error(
          { err: updateError, eventId: row.id, publishError: error },
          "Could not release failed outbox event"
        );
        continue;
      }
      logger.error(
        { err: error, eventId: row.id, attempts: row.attempts },
        "Outbox event remains pending and will be retried"
      );
    }
  }
  return events.length;
}
