import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: {
    $queryRaw: vi.fn(),
    outboxEvent: { update: vi.fn() }
  },
  rabbit: { publish: vi.fn() },
  logger: { error: vi.fn() }
}));

vi.mock("@nexus/database", () => ({ database: mocks.database }));
vi.mock("@nexus/logger", () => ({ logger: mocks.logger }));

import { publishPendingOutboxEvents } from "./outbox.js";

const validPayload = {
  id: "c4c313bf-58b0-4dcc-bb45-93d5914ad515",
  type: "audit.action",
  occurredAt: "2026-06-24T12:00:00.000Z",
  actor: "administrator",
  action: "route.create",
  resource: "route"
};

describe("outbox publisher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.database.$queryRaw.mockResolvedValue([
      { id: validPayload.id, payload: validPayload, attempts: 1 }
    ]);
    mocks.database.outboxEvent.update.mockResolvedValue({});
    mocks.rabbit.publish.mockResolvedValue(undefined);
  });

  it("marks an event published only after the RabbitMQ publisher confirms it", async () => {
    expect(await publishPendingOutboxEvents(mocks.rabbit)).toBe(1);

    expect(mocks.rabbit.publish).toHaveBeenCalledWith(validPayload);
    expect(mocks.database.outboxEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: validPayload.id },
        data: expect.objectContaining({
          publishedAt: expect.any(Date),
          lockedAt: null,
          lastError: null
        })
      })
    );
  });

  it("releases a failed event with backoff instead of discarding it", async () => {
    mocks.rabbit.publish.mockRejectedValue(new Error("broker unavailable"));

    expect(await publishPendingOutboxEvents(mocks.rabbit)).toBe(1);

    expect(mocks.database.outboxEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: validPayload.id },
        data: expect.objectContaining({
          lockedAt: null,
          nextAttemptAt: expect.any(Date),
          lastError: "broker unavailable"
        })
      })
    );
    expect(mocks.logger.error).toHaveBeenCalled();
  });

  it("keeps malformed persisted events in the outbox for inspection", async () => {
    mocks.database.$queryRaw.mockResolvedValue([
      { id: validPayload.id, payload: { type: "unknown.event" }, attempts: 1 }
    ]);

    await publishPendingOutboxEvents(mocks.rabbit);

    expect(mocks.rabbit.publish).not.toHaveBeenCalled();
    expect(mocks.database.outboxEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: validPayload.id },
        data: expect.objectContaining({
          lockedAt: null,
          lastError: expect.any(String)
        })
      })
    );
  });
});
