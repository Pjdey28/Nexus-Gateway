import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

const SAFE_CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function resolveCorrelationId(
  headers: Record<string, string | string[] | undefined>
): string {
  const candidate =
    firstHeaderValue(headers["x-correlation-id"])?.trim() ??
    firstHeaderValue(headers["x-request-id"])?.trim();
  if (candidate && SAFE_CORRELATION_ID.test(candidate)) {
    return candidate;
  }
  return randomUUID();
}

export function correlationPlugin(app: FastifyInstance): void {
  app.addHook("onRequest", (request, reply, done) => {
    reply.header("x-correlation-id", request.id);
    reply.header("x-request-id", request.id);
    done();
  });
}
