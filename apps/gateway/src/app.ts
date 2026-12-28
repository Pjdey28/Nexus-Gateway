import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance
} from "fastify";
import { logger } from "@nexus/logger";
import { env } from "@nexus/config";
import { HttpError } from "@nexus/errors";
import { ZodError } from "zod";

export function createApp(): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({
        success: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {})
        }
      });
    }

    if (error instanceof ZodError) {
      const details = Object.fromEntries(
        error.issues.map((issue, index) => [
          issue.path.join(".") || `item-${index}`,
          issue.message
        ])
      );
      return reply.status(400).send({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed",
          details
        }
      });
    }

    if (error.validation) {
      return reply.status(400).send({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed",
          details: error.validation
        }
      });
    }

    request.log.error({ err: error }, "Unhandled application error");
    return reply.status(500).send({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message:
          env.NODE_ENV === "production"
            ? "An unexpected error occurred"
            : "Internal server error"
      }
    });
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