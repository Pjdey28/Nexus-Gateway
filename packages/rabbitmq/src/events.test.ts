import { describe, expect, it } from "vitest";
import {
  consumerGroupForEvent,
  GatewayEventSchema,
  type GatewayEvent
} from "./events.js";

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

describe("Gateway event contracts", () => {
  it("validates request events and routes them to analytics", () => {
    expect(GatewayEventSchema.parse(requestEvent)).toEqual(requestEvent);
    expect(consumerGroupForEvent(requestEvent)).toBe("analytics");
  });

  it("routes operational events to the operations consumer", () => {
    const event: GatewayEvent = {
      id: "7d6a678c-c816-4893-9c70-73e31155cdb5",
      type: "circuit_breaker.state_changed",
      occurredAt: "2026-06-24T12:00:00.000Z",
      serviceId: "upstream-1",
      previousState: "closed",
      state: "open"
    };

    expect(consumerGroupForEvent(event)).toBe("operations");
  });

  it("accepts every supported typed event shape", () => {
    const events: GatewayEvent[] = [
      requestEvent,
      {
        ...requestEvent,
        id: "72a303d4-bae5-4db9-ad84-59bb8d1c2a61",
        type: "request.failed",
        statusCode: 502,
        errorCode: "UPSTREAM_UNAVAILABLE"
      },
      {
        id: "141ec778-f5a0-4821-9c73-9477e0564059",
        type: "rate_limit.exceeded",
        occurredAt: "2026-06-24T12:00:00.000Z",
        tenantId: "tenant-1",
        requestId: "request-2",
        route: "/v1/items",
        clientId: "key-1"
      },
      {
        id: "930931d0-bec5-4b89-9fe5-f36e7aa3ea23",
        type: "upstream.failure",
        occurredAt: "2026-06-24T12:00:00.000Z",
        tenantId: "tenant-1",
        requestId: "request-3",
        route: "/v1/items",
        serviceId: "upstream-1",
        errorCode: "ECONNRESET"
      },
      {
        id: "7d6a678c-c816-4893-9c70-73e31155cdb5",
        type: "circuit_breaker.state_changed",
        occurredAt: "2026-06-24T12:00:00.000Z",
        serviceId: "upstream-1",
        previousState: "closed",
        state: "open"
      },
      {
        id: "32be1794-3c22-464d-9a9d-b7d425c40f5f",
        type: "audit.action",
        occurredAt: "2026-06-24T12:00:00.000Z",
        actor: "administrator",
        action: "route.create",
        resource: "route",
        targetId: "route-1",
        details: { methods: ["GET", "POST"] }
      }
    ];

    for (const event of events) {
      expect(GatewayEventSchema.parse(event)).toEqual(event);
    }
  });

  it("rejects malformed or incomplete events", () => {
    expect(() => GatewayEventSchema.parse({ ...requestEvent, statusCode: 99 })).toThrow();
    expect(() => GatewayEventSchema.parse({ ...requestEvent, tenantId: undefined })).toThrow();
  });
});
