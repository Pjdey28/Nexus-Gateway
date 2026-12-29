import { Prisma, type PrismaClient } from "@prisma/client";

type OutboxWriter = Pick<Prisma.TransactionClient, "outboxEvent">;
export type DatabaseTransaction = Prisma.TransactionClient;

export interface OutboxPayload {
  id: string;
  type: string;
  occurredAt: string;
  [key: string]: unknown;
}

export async function appendOutboxEvent(
  client: OutboxWriter | PrismaClient,
  event: OutboxPayload
): Promise<void> {
  const payload = JSON.parse(JSON.stringify(event)) as Prisma.InputJsonValue;
  await client.outboxEvent.create({
    data: {
      id: event.id,
      eventType: event.type,
      payload,
      occurredAt: new Date(event.occurredAt)
    }
  });
}
