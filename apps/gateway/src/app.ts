import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance
} from "fastify";
import { logger } from "@nexus/logger";
import { env } from "@nexus/config";
import { HttpError } from "@nexus/errors";
import { z, ZodError } from "zod";
import replyFrom from "@fastify/reply-from";
import { CircuitBreaker } from "./resilience/circuit-breaker.js";
import { selectRoundRobin, selectWeighted, type LoadBalancingTarget } from "./resilience/load-balancer.js";
import { metrics, type MetricRecord } from "@nexus/metrics";
import { loggingPlugin } from "./plugins/logging.js";
import { middlewarePlugin } from "./plugins/middleware.js";
import { tracingPlugin } from "./plugins/tracing.js";
import { injectTraceHeaders } from "@nexus/tracing";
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
  redisConsume?: (key: string, limit: number, windowSeconds: number) => Promise<RateLimitResult>;
  routeLookup?: (tenantId: string, publicPath: string) => Promise<GatewayRouteLookup | null>;
  ratePolicyLookup?: (tenantId: string) => Promise<{ requests: number; windowSec: number } | null>;
  circuitBreaker?: CircuitBreaker;
  analyticsRecorder?: (record: MetricRecord & { tenantId: string }) => Promise<void>;
  metricsBearerToken?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  resetSeconds: number;
}

export interface GatewayRouteLookup {
  publicPath: string;
  methods: string[];
  upstream: { id?: string; baseUrl: string; timeoutMs: number; healthy: boolean; weight?: number } | null;
  upstreams?: LoadBalancingTarget[];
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

  tracingPlugin(app);
  loggingPlugin(app);
  middlewarePlugin(app);
  app.register(replyFrom);

  const metricsBearerToken = dependencies.metricsBearerToken ?? env.ADMIN_API_KEY;
  const authenticateMetrics = async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply
  ): Promise<void> => {
    if (env.NODE_ENV !== "production" && !dependencies.metricsBearerToken) {
      return;
    }
    if (!metricsBearerToken) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Metrics authentication is not configured" }
      });
    }

    const header = request.headers.authorization;
    const authorization = Array.isArray(header) ? header[0] : header;
    const supplied = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    const suppliedBuffer = Buffer.from(supplied);
    const expectedBuffer = Buffer.from(metricsBearerToken);
    if (
      suppliedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(suppliedBuffer, expectedBuffer)
    ) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Invalid metrics credentials" }
      });
    }
  };

  const requestStarted = new WeakMap<object, number>();
  app.addHook("onRequest", (request, _reply, done) => {
    requestStarted.set(request, Date.now());
    metrics.requestStarted();
    done();
  });
  app.addHook("onSend", (request, reply, payload, done) => {
    const started = requestStarted.get(request) ?? Date.now();
    const latencyMs = Math.max(0, Date.now() - started);
    const record: MetricRecord & { tenantId?: string } = {
      ...(request.auth ? { tenantId: request.auth.tenantId } : {}),
      method: request.method,
      route: request.routeOptions.url ?? "unmatched",
      statusCode: reply.statusCode,
      latencyMs
    };
    metrics.record(record);

    if (request.auth) {
      const analyticsRecord: MetricRecord & { tenantId: string } = {
        tenantId: request.auth.tenantId,
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        statusCode: reply.statusCode,
        latencyMs
      };
      if (dependencies.analyticsRecorder) {
        void dependencies.analyticsRecorder(analyticsRecord).catch(() => undefined);
      } else if (process.env.NODE_ENV !== "test") {
        void database.requestLog.create({
          data: {
            tenantId: analyticsRecord.tenantId,
            method: analyticsRecord.method,
            route: analyticsRecord.route,
            statusCode: analyticsRecord.statusCode,
            latencyMs: analyticsRecord.latencyMs
          }
        }).catch(() => undefined);
      }
    }
    done(null, payload);
  });
  app.addHook("onResponse", (_request, _reply, done) => {
    metrics.requestFinished();
    done();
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
    metrics.setDependencyHealth("postgres", databaseReady);
    metrics.setDependencyHealth("redis", redisReady);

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

  app.get("/metrics", async () => {
    return {
      success: true,
      data: metrics.snapshot()
    };
  });

  app.get("/metrics/prometheus", {
    preHandler: authenticateMetrics
  }, async (_request, reply) => {
    reply.type(metrics.prometheusContentType);
    return metrics.prometheusMetrics();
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

  app.get("/admin/status", {
    preHandler: authenticateAdmin
  }, async () => ({
    success: true,
    data: { authenticated: true }
  }));

  app.get("/admin/tenants", {
    preHandler: authenticateAdmin
  }, async () => {
    const tenants = await database.tenant.findMany({
      orderBy: { createdAt: "desc" }
    });
    return { success: true, data: tenants };
  });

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

  app.get("/admin/tenants/:tenantId/analytics", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const query = z.object({
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional()
    }).parse(request.query);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const logs = await database.requestLog.findMany({
      where: {
        tenantId: tenant.id,
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {})
        }
      },
      orderBy: { createdAt: "desc" }
    });
    const latencies = logs.map((log) => log.latencyMs).sort((a, b) => a - b);
    const p95Index = latencies.length === 0 ? -1 : Math.ceil(latencies.length * 0.95) - 1;
    const statusDistribution: Record<string, number> = {};
    const methodDistribution: Record<string, number> = {};
    const routeDistribution: Record<string, number> = {};
    for (const log of logs) {
      statusDistribution[String(log.statusCode)] = (statusDistribution[String(log.statusCode)] ?? 0) + 1;
      methodDistribution[log.method] = (methodDistribution[log.method] ?? 0) + 1;
      routeDistribution[log.route] = (routeDistribution[log.route] ?? 0) + 1;
    }
    return {
      success: true,
      data: {
        total: logs.length,
        successful: logs.filter((log) => log.statusCode >= 200 && log.statusCode < 400).length,
        failed: logs.filter((log) => log.statusCode >= 400).length,
        averageLatencyMs: latencies.length
          ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
          : 0,
        p95LatencyMs: p95Index >= 0 ? latencies[p95Index] : 0,
        statusDistribution,
        methodDistribution,
        routeDistribution
      }
    };
  });

  app.get("/admin/tenants/:tenantId/request-logs", {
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
    const logs = await database.requestLog.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    return { success: true, data: logs };
  });

  app.post("/admin/tenants/:tenantId/upstreams", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      baseUrl: z.string().url(),
      timeoutMs: z.number().int().positive().max(120000).default(10000),
      weight: z.number().int().positive().max(100).default(1)
    }).parse(request.body);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const upstream = await database.upstreamService.create({
      data: { tenantId: tenant.id, ...body }
    });
    return reply.status(201).send({ success: true, data: upstream });
  });

  app.get("/admin/tenants/:tenantId/upstreams", {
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
    const upstreams = await database.upstreamService.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" }
    });
    const data = await Promise.all(upstreams.map(async (upstream) => {
      const circuit = dependencies.circuitBreaker
        ? await dependencies.circuitBreaker.allow(upstream.id)
        : { allowed: true, state: "CLOSED" as const };
      return {
        ...upstream,
        circuitState: circuit.state,
        acceptingRequests: circuit.allowed
      };
    }));
    return { success: true, data };
  });

  app.get("/admin/tenants/:tenantId/routes", {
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
    const routes = await database.gatewayRoute.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" }
    });
    return { success: true, data: routes };
  });

  app.get("/admin/tenants/:tenantId/rate-limit", {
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
    const policy = await database.rateLimitPolicy.findFirst({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" }
    });
    return {
      success: true,
      data: policy ?? { name: "default", requests: 100, windowSec: 60, source: "gateway default" }
    };
  });

  app.put("/admin/tenants/:tenantId/rate-limit", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      requests: z.number().int().positive().max(1000000),
      windowSec: z.number().int().positive().max(86400)
    }).parse(request.body);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const current = await database.rateLimitPolicy.findFirst({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: "asc" }
    });
    const policy = current
      ? await database.rateLimitPolicy.update({
          where: { id: current.id },
          data: body
        })
      : await database.rateLimitPolicy.create({
          data: { tenantId: tenant.id, name: "default", ...body }
        });
    return { success: true, data: policy };
  });

  app.post("/admin/tenants/:tenantId/routes", {
    preHandler: authenticateAdmin
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      publicPath: z.string().trim().startsWith("/"),
      methods: z.array(z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])).min(1),
      upstreamId: z.string().min(1).optional(),
      upstreamIds: z.array(z.string().min(1)).optional()
    }).parse(request.body);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const upstreamIds = body.upstreamIds?.length
      ? body.upstreamIds
      : body.upstreamId
        ? [body.upstreamId]
        : [];
    const upstreams = upstreamIds.length
      ? await database.upstreamService.findMany({
          where: { tenantId: tenant.id, id: { in: upstreamIds } }
        })
      : [];
    if (upstreams.length !== upstreamIds.length) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Upstream not found" }
      });
    }
    const route = await database.gatewayRoute.create({
      data: {
        tenantId: tenant.id,
        name: body.name,
        publicPath: body.publicPath,
        methods: body.methods,
        upstreamId: upstreamIds[0],
        upstreamIds
      }
    });
    return reply.status(201).send({ success: true, data: route });
  });

  app.all("/*", async (request, reply) => {
    const header = request.headers["x-api-key"];
    const secret = Array.isArray(header) ? header[0] : header;
    if (!secret) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Gateway route not found" }
      });
    }

    await authenticateTenant(request, reply);
    if (reply.sent) {
      return;
    }

    if (!request.auth) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Authentication required" }
      });
    }

    let policy: { requests: number; windowSec: number } | null = null;
    try {
      policy = dependencies.ratePolicyLookup
        ? await dependencies.ratePolicyLookup(request.auth.tenantId)
        : await database.rateLimitPolicy.findFirst({
            where: { tenantId: request.auth.tenantId },
            orderBy: { createdAt: "asc" }
          });
    } catch {
      policy = null;
    }
    const limit = policy?.requests ?? 100;
    const windowSeconds = policy?.windowSec ?? 60;

    if (!dependencies.redisConsume) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Rate limit service unavailable" }
      });
    }

    let rateLimit: RateLimitResult;
    try {
      rateLimit = await dependencies.redisConsume(
        `nexus:ratelimit:${request.auth.tenantId}:${request.auth.apiKeyId}`,
        limit,
        windowSeconds
      );
    } catch {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Rate limit service unavailable" }
      });
    }

    reply.header("X-RateLimit-Limit", String(limit));
    reply.header("X-RateLimit-Remaining", String(rateLimit.remaining));
    reply.header("X-RateLimit-Reset", String(rateLimit.resetSeconds));
    if (!rateLimit.allowed) {
      reply.header("Retry-After", String(rateLimit.resetSeconds));
      return reply.status(429).send({
        success: false,
        error: { code: "RATE_LIMITED", message: "Rate limit exceeded", details: { retryAfterSeconds: rateLimit.resetSeconds } }
      });
    }

    let route: {
      publicPath: string;
      methods: string[];
      upstream: { id?: string; baseUrl: string; timeoutMs: number; healthy: boolean; weight?: number } | null;
      upstreams?: LoadBalancingTarget[];
    } | null = null;
    try {
      const publicPath = request.url.split("?")[0];
      route = dependencies.routeLookup
        ? await dependencies.routeLookup(request.auth.tenantId, publicPath)
        : await database.gatewayRoute.findFirst({
            where: {
              tenantId: request.auth.tenantId,
              publicPath,
              active: true
            },
            include: { upstream: true }
          });
    } catch {
      route = null;
    }

    if (!route || !route.methods.includes(request.method)) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Gateway route not found" }
      });
    }
    let candidates: LoadBalancingTarget[] = route.upstreams ?? [];
    if (candidates.length === 0 && route.upstream) {
      candidates = [{
        id: route.upstream.id ?? route.upstream.baseUrl,
        baseUrl: route.upstream.baseUrl,
        timeoutMs: route.upstream.timeoutMs,
        healthy: route.upstream.healthy,
        weight: route.upstream.weight ?? 1
      }];
    }

    if (candidates.length === 0) {
      candidates = route.upstream
        ? [{
            id: route.upstream.id ?? route.upstream.baseUrl,
            baseUrl: route.upstream.baseUrl,
            timeoutMs: route.upstream.timeoutMs,
            healthy: route.upstream.healthy,
            weight: route.upstream.weight ?? 1
          }]
        : [];
    }

    const available: LoadBalancingTarget[] = [];
    for (const candidate of candidates) {
      if (!candidate.healthy) {
        continue;
      }
      if (!dependencies.circuitBreaker) {
        available.push(candidate);
        continue;
      }
      const circuit = await dependencies.circuitBreaker.allow(candidate.id);
      if (circuit.allowed) {
        available.push(candidate);
      }
    }

    if (available.length === 0) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "No healthy upstream available" }
      });
    }
    const selected =
      available.some((candidate) => (candidate.weight ?? 1) > 1)
        ? selectWeighted(available)
        : selectRoundRobin(request.auth.tenantId + ":" + route.publicPath, available);
    if (!selected) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "No healthy upstream available" }
      });
    }

    const target = new URL(selected.baseUrl);
    const incoming = new URL(request.url, "http://gateway.invalid");
    target.pathname = `${target.pathname.replace(/\/$/, "")}${incoming.pathname}`;
    target.search = incoming.search;

    const upstreamStarted = Date.now();
    return reply.from(target.toString(), {
      rewriteRequestHeaders: (_originalRequest, headers) => {
        const safe = { ...headers };
        delete safe.authorization;
        delete safe["x-api-key"];
        delete safe.host;
        delete safe.connection;
        delete safe["keep-alive"];
        delete safe["transfer-encoding"];
        delete safe.te;
        delete safe.trailer;
        delete safe.upgrade;
        return injectTraceHeaders(safe);
      },
      timeout: selected.timeoutMs,
      onResponse: (_originalRequest, upstreamReply, response) => {
        const failed = response.statusCode >= 500;
        metrics.recordUpstreamResponse(Date.now() - upstreamStarted, failed);
        if (dependencies.circuitBreaker) {
          if (failed) {
            void dependencies.circuitBreaker.recordFailure(selected.id).catch((error: unknown) => {
              logger.error({ err: error }, "Failed to record upstream circuit failure");
            });
          } else {
            void dependencies.circuitBreaker.recordSuccess(selected.id).catch((error: unknown) => {
              logger.error({ err: error }, "Failed to record upstream circuit success");
            });
          }
        }
        upstreamReply.send(response.stream);
      },
      onError: (response, error) => {
        metrics.recordUpstreamResponse(Date.now() - upstreamStarted, true);
        if (dependencies.circuitBreaker) {
          void dependencies.circuitBreaker.recordFailure(selected.id).catch((failure: unknown) => {
            logger.error({ err: failure }, "Failed to record upstream circuit failure");
          });
        }
        response.status(502).send({
          success: false,
          error: {
            code: "BAD_GATEWAY",
            message: "Upstream request failed",
            details: {
              reason:
                typeof error.error === "object" && error.error && "code" in error.error
                  ? String(error.error.code)
                  : "UPSTREAM_UNAVAILABLE"
            }
          }
        });
      }
    });
  });

  return app;
}