import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance
} from "fastify";
import { logger } from "@nexus/logger";
import { env } from "@nexus/config";
import { HttpError } from "@nexus/errors";
import { ZodError } from "zod";
import { loggingPlugin } from "./plugins/logging.js";
import { middlewarePlugin } from "./plugins/middleware.js";
import { ERROR_CODES, HTTP_STATUS } from "@nexus/constants";
import type { HealthResponse } from "@nexus/contracts";
import { healthQuerySchema } from "@nexus/validators";
import { checkDatabase } from "@nexus/database";

export interface AppDependencies {
  databaseCheck?: () => Promise<boolean>;
  redisCheck?: () => Promise<boolean>;
}

export function createApp(dependencies: AppDependencies = {}): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger
  });

  loggingPlugin(app);
  middlewarePlugin(app);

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
      return reply.status(HTTP_STATUS.BAD_REQUEST).send({
        success: false,
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Validation failed",
          details
        }
      });
    }

    if (error.validation) {
      return reply.status(HTTP_STATUS.BAD_REQUEST).send({
        success: false,
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Validation failed",
          details: error.validation
        }
      });
    }

    request.log.error({ err: error }, "Unhandled application error");
    return reply.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).send({
      success: false,
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message:
          env.NODE_ENV === "production"
            ? "An unexpected error occurred"
            : "Internal server error"
      }
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(HTTP_STATUS.NOT_FOUND).send({
      success: false,
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: "Route not found"
      }
    });
  });

  app.get("/health", async (request): Promise<HealthResponse> => {
    const query = healthQuerySchema.parse(request.query);
    return {
      success: true,
      data: {
        status: "healthy",
        service: "nexus-gateway",
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
        ...(query.verbose !== undefined ? { verbose: query.verbose } : {})
      }
    };
  });

  app.get("/ready", async (_request, reply) => {
    const databaseReady = dependencies.databaseCheck
      ? await dependencies.databaseCheck()
      : await checkDatabase();
    const redisReady = dependencies.redisCheck
      ? await dependencies.redisCheck()
      : true;

    if (!databaseReady || !redisReady) {
      return reply.status(503).send({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Gateway dependencies are not ready",
          details: {
            database: databaseReady ? "ready" : "unavailable",
            redis: redisReady ? "ready" : "unavailable"
          }
        }
      });
    }

    return {
      success: true,
      data: {
        database: "ready",
        redis: "ready"
      }
    };
  });

  return app;
}