import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance
} from "fastify";
import { logger } from "@nexus/logger";
import { env } from "@nexus/config";
import { HttpError } from "@nexus/errors";
import { z, ZodError } from "zod";
import { loggingPlugin } from "./plugins/logging.js";
import { middlewarePlugin } from "./plugins/middleware.js";
import { ERROR_CODES, HTTP_STATUS } from "@nexus/constants";
import type { HealthResponse } from "@nexus/contracts";
import { healthQuerySchema } from "@nexus/validators";
import { checkDatabase, database } from "@nexus/database";
import { generateApiKey, hashApiKey } from "@nexus/auth";
import { randomBytes, timingSafeEqual } from "node:crypto";

export interface AppDependencies {
  databaseCheck?: () => Promise<boolean>;
  redisCheck?: () => Promise<boolean>;
  apiKeyLookup?: (hash: string) => Promise<ApiKeyLookup | null>;
}

export interface ApiKeyLookup {
  id: string;
  tenantId: string;
  tenant: { id: string; slug: string; active: boolean };
  revokedAt: Date | null;
  expiresAt: Date | null;
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: {
      tenantId: string;
      tenantSlug: string;
      apiKeyId: string;
    };
  }
}

const developmentPepper = randomBytes(32).toString("hex");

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

  const pepper = env.API_KEY_PEPPER ?? developmentPepper;
  const toSafeApiKey = (key: {
    id: string;
    tenantId: string;
    name: string | null;
    prefix: string;
    metadata: unknown;
    revokedAt: Date | null;
    expiresAt: Date | null;
    lastUsedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }) => ({
    id: key.id,
    tenantId: key.tenantId,
    name: key.name,
    prefix: key.prefix,
    metadata: key.metadata,
    revokedAt: key.revokedAt,
    expiresAt: key.expiresAt,
    lastUsedAt: key.lastUsedAt,
    createdAt: key.createdAt,
    updatedAt: key.updatedAt
  });

  const authenticateTenant = async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply): Promise<void> => {
    const header = request.headers["x-api-key"];
    const secret = Array.isArray(header) ? header[0] : header;
    if (!secret) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Missing API key" }
      });
    }

    const hash = hashApiKey(secret, pepper);
    const record = dependencies.apiKeyLookup
      ? await dependencies.apiKeyLookup(hash)
      : await database.apiKey.findUnique({
          where: { keyHash: hash },
          include: { tenant: true }
        }).catch(() => null);

    if (
      !record ||
      record.revokedAt ||
      (record.expiresAt && record.expiresAt.getTime() <= Date.now()) ||
      !record.tenant.active
    ) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Invalid or inactive API key" }
      });
    }

    request.auth = {
      tenantId: record.tenantId,
      tenantSlug: record.tenant.slug,
      apiKeyId: record.id
    };

    if (!dependencies.apiKeyLookup) {
      await database.apiKey.update({
        where: { id: record.id },
        data: { lastUsedAt: new Date() }
      }).catch(() => undefined);
    }
  };

  app.get("/tenant/me", {
    preHandler: authenticateTenant
  }, async (request) => {
    return {
      success: true,
      data: request.auth
    };
  });

  const authenticateAdmin = async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply
  ): Promise<void> => {
    if (!env.ADMIN_API_KEY) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Administrator authentication is not configured" }
      });
    }

    const header = request.headers["x-admin-key"];
    const supplied = Array.isArray(header) ? header[0] : header;
    if (!supplied) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Missing administrator key" }
      });
    }

    const suppliedBuffer = Buffer.from(supplied);
    const expectedBuffer = Buffer.from(env.ADMIN_API_KEY);
    if (
      suppliedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Invalid administrator key" }
      });
    }
  };

  app.post("/admin/tenants", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      slug: z.string().trim().regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens")
    }).parse(request.body);

    try {
      const tenant = await database.tenant.create({ data: body });
      return reply.status(201).send({ success: true, data: tenant });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
        return reply.status(409).send({
          success: false,
          error: { code: "CONFLICT", message: "Tenant slug already exists" }
        });
      }
      throw error;
    }
  });

  app.get("/admin/tenants/:tenantId", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const tenant = await database.tenant.findUnique({
      where: { id: params.tenantId },
      include: { apiKeys: true }
    });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    return {
      success: true,
      data: {
        ...tenant,
        apiKeys: tenant.apiKeys.map((key) => toSafeApiKey(key))
      }
    };
  });

  app.post("/admin/tenants/:tenantId/api-keys", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().max(200).optional(),
      expiresAt: z.string().datetime().optional()
    }).parse(request.body);

    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }

    const created = generateApiKey(pepper);
    const apiKey = await database.apiKey.create({
      data: {
        tenantId: tenant.id,
        name: body.name,
        keyHash: created.hash,
        prefix: created.prefix,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : null
      }
    });

    return reply.status(201).send({
      success: true,
      data: {
        id: apiKey.id,
        name: apiKey.name,
        prefix: apiKey.prefix,
        tenantId: apiKey.tenantId,
        expiresAt: apiKey.expiresAt,
        secret: created.secret
      }
    });
  });

  app.get("/admin/tenants/:tenantId/api-keys", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const keys = await database.apiKey.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" }
    });
    return {
      success: true,
      data: keys.map((key) => toSafeApiKey(key))
    };
  });

  app.post("/admin/tenants/:tenantId/api-keys/:keyId/revoke", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      keyId: z.string().min(1)
    }).parse(request.params);
    const key = await database.apiKey.findFirst({
      where: { id: params.keyId, tenantId: params.tenantId }
    });
    if (!key) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "API key not found" }
      });
    }
    const revoked = await database.apiKey.update({
      where: { id: key.id },
      data: { revokedAt: key.revokedAt ?? new Date() }
    });
    return { success: true, data: toSafeApiKey(revoked) };
  });

  return app;
}