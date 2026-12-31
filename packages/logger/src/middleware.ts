import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export function registerRequestLogging(app: FastifyInstance): void {
  app.addHook("onRequest", (request: FastifyRequest, _reply: FastifyReply, done) => {
    request.log.info(
      {
        event: "request_started",
        requestId: request.id,
        correlationId: request.id,
        method: request.method,
        url: request.url,
        clientIp: request.ip,
        userAgent: request.headers["user-agent"]
      },
      "HTTP request started"
    );
    done();
  });

  app.addHook("onResponse", (request: FastifyRequest, reply: FastifyReply, done) => {
    request.log.info(
      {
        event: "request_completed",
        requestId: request.id,
        correlationId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: reply.elapsedTime,
        clientIp: request.ip,
        userAgent: request.headers["user-agent"]
      },
      "HTTP request completed"
    );
    done();
  });
}
