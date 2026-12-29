import { z } from "zod";

const eventBase = z.object({
  id: z.string().uuid(),
  occurredAt: z.string().datetime(),
  traceparent: z.string().max(512).optional(),
  tracestate: z.string().max(512).optional()
});

const requestEventFields = {
  tenantId: z.string().min(1).max(128),
  requestId: z.string().min(1).max(128),
  method: z.string().min(1).max(32),
  route: z.string().min(1).max(2048),
  statusCode: z.number().int().min(100).max(599),
  latencyMs: z.number().finite().min(0),
  serviceId: z.string().min(1).max(128).optional()
};

export const GatewayEventSchema = z.discriminatedUnion("type", [
  eventBase.extend({
    type: z.literal("request.completed"),
    ...requestEventFields
  }),
  eventBase.extend({
    type: z.literal("request.failed"),
    ...requestEventFields,
    errorCode: z.string().max(128).optional()
  }),
  eventBase.extend({
    type: z.literal("rate_limit.exceeded"),
    tenantId: z.string().min(1).max(128),
    requestId: z.string().min(1).max(128),
    route: z.string().min(1).max(2048),
    clientId: z.string().max(128).optional()
  }),
  eventBase.extend({
    type: z.literal("upstream.failure"),
    tenantId: z.string().min(1).max(128),
    requestId: z.string().min(1).max(128),
    route: z.string().min(1).max(2048),
    serviceId: z.string().min(1).max(128),
    errorCode: z.string().max(128).optional()
  }),
  eventBase.extend({
    type: z.literal("circuit_breaker.state_changed"),
    serviceId: z.string().min(1).max(128),
    previousState: z.enum(["closed", "open", "half-open"]),
    state: z.enum(["closed", "open", "half-open"])
  }),
  eventBase.extend({
    type: z.literal("audit.action"),
    actor: z.string().min(1).max(256),
    action: z.string().min(1).max(128),
    resource: z.string().min(1).max(128),
    requestId: z.string().max(128).optional(),
    tenantId: z.string().max(128).optional(),
    targetId: z.string().max(128).optional(),
    details: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()])
    ).optional()
  })
]);

export type GatewayEvent = z.infer<typeof GatewayEventSchema>;
export type EventType = GatewayEvent["type"];
export type ConsumerGroup = "analytics" | "operations";

const analyticsEventTypes = new Set<EventType>([
  "request.completed",
  "request.failed",
  "rate_limit.exceeded",
  "upstream.failure"
]);

export function consumerGroupForEvent(event: GatewayEvent): ConsumerGroup {
  return analyticsEventTypes.has(event.type) ? "analytics" : "operations";
}
