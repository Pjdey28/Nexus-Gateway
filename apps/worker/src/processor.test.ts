import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: {
    processedEvent: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn()
    },
    requestLog: { upsert: vi.fn() },
    operationalEvent: { upsert: vi.fn() }
  },
  database: {
    $transaction: vi.fn(),
    processedEvent: { upsert: vi.fn() }
  }
}));

vi.mock("@nexus/database", () => ({ database: mocks.database }));

import { processGatewayEvent } from "./processor.js";
import type { GatewayEvent } from "@nexus/rabbitmq";

const requestEvent: GatewayEvent = {
  id: "c4c313bf-58b0-4dcc-bb45-93d5914ad515",
  type: "request.completed",
  occurredAt: "2026-06-24T12:00:00.000Z",
  tenantId: "tenant-1",
  requestId: "request-1",
  method: "GET",
  route: "/v1/items",
  statusCode: 200,
  latencyMs: 8
};

describe("gateway event processing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.processedEvent.findUnique.mockResolvedValue(null);
    mocks.transaction.processedEvent.upsert.mockResolvedValue({});
    mocks.transaction.processedEvent.update.mockResolvedValue({});
    mocks.transaction.requestLog.upsert.mockResolvedValue({});
    mocks.transaction.operationalEvent.upsert.mockResolvedValue({});
    mocks.database.processedEvent.upsert.mockResolvedValue({});
    mocks.database.$transaction.mockImplementation(
      async (callback: (transaction: typeof mocks.transaction) => Promise<void>) =>
        callback(mocks.transaction)
    );
  });

  it("writes a request log once and acknowledges duplicate event IDs by status", async () => {
    await processGatewayEvent(requestEvent, 1, 5);
    mocks.transaction.processedEvent.findUnique.mockResolvedValue({ status: "processed" });
    await processGatewayEvent(requestEvent, 2, 5);

    expect(mocks.transaction.requestLog.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.transaction.processedEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId: requestEvent.id },
        data: expect.objectContaining({ status: "processed", attempts: 1 })
      })
    );
  });

  it("persists processing failures and records retry eligibility", async () => {
    mocks.database.$transaction.mockRejectedValue(new Error("database write failed"));

    await expect(processGatewayEvent(requestEvent, 1, 5)).rejects.toThrow("database write failed");

    expect(mocks.database.processedEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "retrying",
          failureCount: 1,
          retryCount: 1
        })
      })
    );
  });

  it("marks the final failed attempt without scheduling another retry", async () => {
    mocks.database.$transaction.mockRejectedValue(new Error("permanent failure"));

    await expect(processGatewayEvent(requestEvent, 5, 5)).rejects.toThrow("permanent failure");

    expect(mocks.database.processedEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: "failed",
          failureCount: 1,
          retryCount: 0
        }),
        update: expect.not.objectContaining({ retryCount: expect.anything() })
      })
    );
  });
});
