import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { config as loadDotEnv } from "dotenv";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitMQClient } from "./client.js";
import type { GatewayEvent } from "./events.js";

loadDotEnv({ path: resolve(process.cwd(), "../../.env") });

const clients: RabbitMQClient[] = [];

function createClient(overrides: Partial<ConstructorParameters<typeof RabbitMQClient>[0]> = {}) {
  const client = new RabbitMQClient({
    hostname: "127.0.0.1",
    port: 5672,
    username: "nexus",
    password: "nexus",
    vhost: "/",
    managementUrl: "http://127.0.0.1:15672",
    retryDelayMs: 100,
    maxAttempts: 3,
    connectTimeoutMs: 1000,
    log: () => undefined,
    ...overrides
  });
  clients.push(client);
  return client;
}

const testEvent: GatewayEvent = {
  id: "ed2a4bb8-40ac-48e1-a718-8f856b274c3f",
  type: "request.completed",
  occurredAt: "2026-06-24T12:00:00.000Z",
  tenantId: "tenant-test",
  requestId: "request-test",
  method: "GET",
  route: "/items",
  statusCode: 200,
  latencyMs: 2
};

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe("RabbitMQClient unavailable behavior", () => {
  it("reports an unavailable broker and rejects publication so the outbox can retry", async () => {
    const client = createClient({ port: 1, connectTimeoutMs: 100 });
    await client.start();

    expect(client.isConnected()).toBe(false);
    await expect(client.publish(testEvent)).rejects.toThrow(/outbox/i);
    expect(client.metrics().publishFailures).toBe(1);
  });

  it("defaults missing queue statistic counters from RabbitMQ management API to zero", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify([{ name: "nexus.analytics" }]), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    );
    try {
      const client = createClient();
      const queues = await client.getQueueMetrics();
      expect(queues).toEqual([
        {
          name: "nexus.analytics",
          messagesReady: 0,
          messagesUnacknowledged: 0,
          consumers: 0
        }
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

const integrationEnabled = process.env.RABBITMQ_TEST_INTEGRATION === "true";
const integrationSuite = integrationEnabled ? describe : describe.skip;

integrationSuite("RabbitMQ broker integration", () => {
  it("confirms persistent messages, retries failures, dead-letters exhausted events, and reconnects", async () => {
    const client = createClient({
      hostname: process.env.RABBITMQ_HOST ?? "127.0.0.1",
      port: Number(process.env.RABBITMQ_PORT ?? 5672),
      tls: process.env.RABBITMQ_TLS === "true",
      username: process.env.RABBITMQ_USERNAME ?? "nexus",
      password: process.env.RABBITMQ_PASSWORD ?? "",
      vhost: process.env.RABBITMQ_VHOST ?? "/",
      managementUrl: process.env.RABBITMQ_MANAGEMENT_URL ?? "http://127.0.0.1:15672",
      retryDelayMs: Number(process.env.RABBITMQ_RETRY_DELAY_MS ?? 100),
      maxAttempts: 3
    });
    await client.start();
    await vi.waitFor(() => expect(client.isConnected()).toBe(true), { timeout: 10_000 });

    const initialQueues = await client.getQueueMetrics();
    const initialReady = initialQueues.find((item) => item.name === "nexus.analytics")?.messagesReady ?? 0;
    const retryEvent = { ...testEvent, id: randomUUID() };
    await client.publish(retryEvent);
    await vi.waitFor(async () => {
      const queue = (await client.getQueueMetrics()).find((item) => item.name === "nexus.analytics");
      expect(queue?.messagesReady).toBeGreaterThan(initialReady);
    }, { timeout: 10_000 });

    const heldEvent = { ...testEvent, id: randomUUID() };
    const deadLetterEvent = { ...testEvent, id: randomUUID() };
    let releaseHeld: () => void = () => undefined;
    const heldGate = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
    const calls = new Map<string, number>();
    const processedIds = new Set<string>();
    await client.consume("analytics", async (event) => {
      const count = (calls.get(event.id) ?? 0) + 1;
      calls.set(event.id, count);
      if (event.id === heldEvent.id) {
        await heldGate;
      }
      if (event.id === retryEvent.id && count === 1) {
        throw new Error("retry this test event once");
      }
      if (event.id === deadLetterEvent.id) {
        throw new Error("send this test event to the dead-letter queue");
      }
      processedIds.add(event.id);
    });
    await vi.waitFor(() => expect(calls.get(retryEvent.id)).toBe(2), { timeout: 10_000 });
    expect(client.metrics().retries).toBeGreaterThanOrEqual(1);

    const beforeHeld = (await client.getQueueMetrics())
      .find((item) => item.name === "nexus.analytics")?.messagesUnacknowledged ?? 0;
    await client.publish(heldEvent);
    await vi.waitFor(() => expect(calls.has(heldEvent.id)).toBe(true), { timeout: 10_000 });
    await vi.waitFor(async () => {
      const queue = (await client.getQueueMetrics()).find((item) => item.name === "nexus.analytics");
      expect(queue?.messagesUnacknowledged).toBeGreaterThan(beforeHeld);
    }, { timeout: 10_000 });
    releaseHeld();
    await vi.waitFor(() => expect(processedIds.has(heldEvent.id)).toBe(true), { timeout: 10_000 });

    const connectionGeneration = client.metrics().connectionGeneration;
    client.reconnect();
    await vi.waitFor(
      () => expect(client.metrics().connectionGeneration).toBeGreaterThan(connectionGeneration),
      { timeout: 10_000 }
    );
    expect(client.isConnected()).toBe(true);
    const afterReconnect = { ...testEvent, id: randomUUID() };
    await client.publish(afterReconnect);
    await vi.waitFor(() => expect(calls.has(afterReconnect.id)).toBe(true), { timeout: 10_000 });

    await client.publish(deadLetterEvent);
    await vi.waitFor(async () => {
      const queue = (await client.getQueueMetrics()).find((item) => item.name === "nexus.analytics.dead");
      expect(queue?.messagesReady).toBeGreaterThan(0);
      expect(client.metrics().deadLetters).toBeGreaterThanOrEqual(1);
    }, { timeout: 15_000 });
    expect(client.metrics().deadLetters).toBeGreaterThanOrEqual(1);
    await client.close();
    expect(client.isConnected()).toBe(false);
  }, 60_000);
});
