import type { FastifyInstance } from "fastify";

const allowedMethods = new Set([
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT"
]);
const allowedHeaders = new Set([
  "authorization",
  "content-type",
  "traceparent",
  "tracestate",
  "x-api-key",
  "x-admin-key",
  "x-correlation-id",
  "x-request-id",
  "x-nexus-timestamp",
  "x-nexus-signature"
]);
const exposedHeaders = [
  "retry-after",
  "x-correlation-id",
  "x-nexus-cache",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-request-id"
];

export function corsPlugin(app: FastifyInstance, origins: string[]): void {
  app.addHook("onRequest", async (request, reply) => {
    const originHeader = request.headers.origin;
    const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (!origin) {
      return;
    }

    reply.header("Vary", "Origin");
    const isPreflight = request.method === "OPTIONS" &&
      request.headers["access-control-request-method"] !== undefined;
    if (!origins.includes(origin)) {
      if (isPreflight) {
        return reply.status(403).send({
          success: false,
          error: { code: "FORBIDDEN", message: "Origin is not allowed" }
        });
      }
      return;
    }

    reply.header("Access-Control-Allow-Origin", origin);
    reply.header("Access-Control-Allow-Credentials", "true");
    reply.header("Access-Control-Expose-Headers", exposedHeaders.join(", "));
    if (!isPreflight) {
      return;
    }

    const requestedMethodHeader = request.headers["access-control-request-method"];
    const requestedMethod = Array.isArray(requestedMethodHeader)
      ? requestedMethodHeader[0]
      : requestedMethodHeader;
    if (!requestedMethod || !allowedMethods.has(requestedMethod.toUpperCase())) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Requested method is not allowed" }
      });
    }

    const requestedHeadersHeader = request.headers["access-control-request-headers"];
    const requestedHeaders = (Array.isArray(requestedHeadersHeader)
      ? requestedHeadersHeader[0]
      : requestedHeadersHeader) ?? "";
    const headers: string[] = requestedHeaders
      .split(",")
      .map((header: string) => header.trim().toLowerCase())
      .filter(Boolean);
    if (headers.some((header: string) => !allowedHeaders.has(header))) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Requested headers are not allowed" }
      });
    }

    reply
      .header("Access-Control-Allow-Methods", [...allowedMethods].join(", "))
      .header("Access-Control-Allow-Headers", [...allowedHeaders].join(", "))
      .header("Access-Control-Max-Age", "600");
    return reply.status(204).send();
  });
}
