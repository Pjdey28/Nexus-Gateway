import Fastify, { FastifyBaseLogger, FastifyInstance } from "fastify";
import { logger } from "@nexus/logger";

export function createApp(): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger
  });

  app.get("/health", async () => {
    return {
      status: "healthy",
      service: "nexus-gateway",
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    };
  });

  return app;
}