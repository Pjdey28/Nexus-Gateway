import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance
} from "fastify";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { logger } from "@nexus/logger";
import { env } from "@nexus/config";
import { HttpError } from "@nexus/errors";
import { z, ZodError } from "zod";
import replyFrom from "@fastify/reply-from";
import helmet from "@fastify/helmet";
import { CircuitBreaker } from "./resilience/circuit-breaker.js";
import {
  selectLeastConnections,
  selectRoundRobin,
  selectWeightedRoundRobin,
  createStickyCookieValue,
  findStickyTarget,
  stickyCookieName,
  trackUpstreamConnection,
  type LoadBalancingTarget
} from "./resilience/load-balancer.js";
import { metrics, type MetricRecord } from "@nexus/metrics";
import { loggingPlugin } from "./plugins/logging.js";
import { middlewarePlugin } from "./plugins/middleware.js";
import { corsPlugin } from "./plugins/cors.js";
import { tracingPlugin } from "./plugins/tracing.js";
import { compressionPlugin } from "./plugins/compression.js";
import { correlationPlugin, resolveCorrelationId } from "./plugins/correlation.js";
import { injectTraceHeaders } from "@nexus/tracing";
import { ERROR_CODES, HTTP_STATUS } from "@nexus/constants";
import type { HealthResponse } from "@nexus/contracts";
import { healthQuerySchema } from "@nexus/validators";
import {
  appendOutboxEvent,
  checkDatabase,
  database,
  Prisma,
  type DatabaseTransaction
} from "@nexus/database";
import {
  createOidcTenantJwtVerifier,
  createRemoteTenantJwtVerifier,
  generateApiKey,
  hashApiKey,
  type TenantJwtVerifier
} from "@nexus/auth";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Transform } from "node:stream";
import type { GatewayEvent, RabbitMQClient } from "@nexus/rabbitmq";
import {
  ResponseTransformSchema,
  transformJsonResponse,
  type ResponseTransform
} from "./proxy/response-transform.js";
import { isValidRoutePath, selectMatchingRoute } from "./proxy/route-match.js";
import { buildAnalyticsSummary } from "./analytics/summary.js";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  readCookieValue,
  signAdminSession,
  verifyAdminSession
} from "./security/admin-session.js";
import { isClientIpAllowed, isIpNetwork } from "./security/ip-filter.js";
import { verifyRequestSignature } from "./security/request-signing.js";

export interface AppDependencies {
  databaseCheck?: () => Promise<boolean>;
  redisCheck?: () => Promise<boolean>;
  rabbitCheck?: () => Promise<boolean>;
  apiKeyLookup?: (hash: string) => Promise<ApiKeyLookup | null>;
  jwtVerifier?: TenantJwtVerifier;
  jwtTenantLookup?: (tenantId: string) => Promise<{ id: string; slug: string; active: boolean } | null>;
  redisConsume?: (key: string, limit: number, windowSeconds: number) => Promise<RateLimitResult>;
  cacheGet?: (key: string) => Promise<string | null>;
  cacheSet?: (key: string, value: string, ttlSeconds: number) => Promise<void>;
  cacheDeleteByPrefix?: (prefix: string) => Promise<number>;
  adminSessionSecret?: string;
  routeLookup?: (tenantId: string, publicPath: string) => Promise<GatewayRouteLookup | null>;
  ratePolicyLookup?: (tenantId: string) => Promise<{ requests: number; windowSec: number } | null>;
  circuitBreaker?: CircuitBreaker;
  enqueueEvent?: (event: GatewayEvent) => Promise<void>;
  rabbitmq?: RabbitMQClient;
  metricsBearerToken?: string;
  adminApiKey?: string;
  adminCredentials?: Array<{
    id: string;
    key: string;
    role: "admin" | "operator" | "viewer";
  }>;
  stickySessionSecret?: string;
  corsOrigins?: string[];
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
  balancingStrategy?: string;
  activeUpstreamId?: string | null;
  retryCount?: number;
  requireRequestSignature?: boolean;
  responseTransform?: ResponseTransform | null;
  cacheTtlSeconds?: number;
  upstreamIds?: string[];
  upstream: { id?: string; baseUrl: string; timeoutMs: number; healthy: boolean; weight?: number } | null;
  upstreams?: LoadBalancingTarget[];
  allowedIps?: string[];
  deniedIps?: string[];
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
    adminRole?: "admin" | "operator" | "viewer";
    adminActor?: string;
    auth?: {
      tenantId: string;
      tenantSlug: string;
      apiKeyId: string;
    };
  }
}

const developmentPepper = randomBytes(32).toString("hex");
const adminFailureLimit = 10;
const adminFailureWindowMs = 60_000;
const localAdminFailures = new Map<string, { count: number; expiresAt: number }>();

function consumeLocalAdminFailure(ip: string): RateLimitResult {
  const now = Date.now();
  for (const [key, value] of localAdminFailures) {
    if (value.expiresAt <= now) {
      localAdminFailures.delete(key);
    }
  }
  if (!localAdminFailures.has(ip) && localAdminFailures.size >= 10_000) {
    const oldestIp = localAdminFailures.keys().next().value;
    if (oldestIp) {
      localAdminFailures.delete(oldestIp);
    }
  }

  const current = localAdminFailures.get(ip);
  const attempt = current && current.expiresAt > now
    ? current
    : { count: 0, expiresAt: now + adminFailureWindowMs };
  attempt.count += 1;
  localAdminFailures.set(ip, attempt);
  const resetSeconds = Math.max(1, Math.ceil((attempt.expiresAt - now) / 1000));
  return {
    allowed: attempt.count <= adminFailureLimit,
    count: attempt.count,
    remaining: Math.max(0, adminFailureLimit - attempt.count),
    resetSeconds
  };
}

function secretsMatch(supplied: string, expected: string): boolean {
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(suppliedBuffer, expectedBuffer);
}

function responseCachePrefix(tenantId: string, routePublicPath: string): string {
  const scope = createHash("sha256")
    .update(`${tenantId}:${routePublicPath}`)
    .digest("hex")
    .slice(0, 16);
  return `nexus:response-cache:${scope}:`;
}

function responseCacheKey(
  tenantId: string,
  routePublicPath: string,
  apiKeyId: string,
  request: import("fastify").FastifyRequest,
  responseTransform: ResponseTransform | undefined
): string {
  const identity = JSON.stringify([
    tenantId,
    routePublicPath,
    apiKeyId,
    request.method,
    request.url,
    request.headers.accept ?? "",
    responseTransform ?? null
  ]);
  return `${responseCachePrefix(tenantId, routePublicPath)}${createHash("sha256").update(identity).digest("hex")}`;
}

const responseCacheEntrySchema = z.object({
  statusCode: z.number().int().min(200).max(299),
  headers: z.record(z.string(), z.string()),
  body: z.string()
});

export function createApp(dependencies: AppDependencies = {}): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
    genReqId: (request) => resolveCorrelationId(request.headers),
    trustProxy: env.TRUST_PROXY.length ? env.TRUST_PROXY : false
  });
  const agentOptions = {
    keepAlive: env.UPSTREAM_KEEP_ALIVE,
    keepAliveMsecs: env.UPSTREAM_KEEP_ALIVE_MSECS,
    maxSockets: env.UPSTREAM_MAX_SOCKETS
  };
  const upstreamAgents = {
    "http:": new HttpAgent(agentOptions),
    "https:": new HttpsAgent(agentOptions)
  };
  app.addHook("onClose", async () => {
    upstreamAgents["http:"].destroy();
    upstreamAgents["https:"].destroy();
  });

  const adminApiKey = dependencies.adminApiKey ?? env.ADMIN_API_KEY;
  const adminCredentials = dependencies.adminCredentials ?? env.ADMIN_CREDENTIALS;
  const adminSessionSecret =
    dependencies.adminSessionSecret ??
    env.STICKY_SESSION_SECRET ??
    (adminApiKey
      ? createHash("sha256").update(`nexus-admin-session:${adminApiKey}`).digest("hex")
      : developmentPepper);
  const jwtVerifier = dependencies.jwtVerifier ??
    (env.OIDC_DISCOVERY_URL && env.OIDC_AUDIENCE
      ? createOidcTenantJwtVerifier(
          new URL(env.OIDC_DISCOVERY_URL),
          env.OIDC_AUDIENCE,
          env.JWT_TENANT_CLAIM
        )
      : env.JWT_JWKS_URL && env.JWT_ISSUER && env.JWT_AUDIENCE
      ? createRemoteTenantJwtVerifier(
          new URL(env.JWT_JWKS_URL),
          env.JWT_ISSUER,
          env.JWT_AUDIENCE,
          env.JWT_TENANT_CLAIM
        )
      : undefined);
  const allowedOrigins = dependencies.corsOrigins ?? env.CORS_ORIGINS;
  app.register(helmet);
  correlationPlugin(app);
  compressionPlugin(app, 1024);
  tracingPlugin(app);
  loggingPlugin(app);
  middlewarePlugin(app);
  app.register(replyFrom, {
    http: { agents: upstreamAgents }
  });

  const metricsBearerToken = dependencies.metricsBearerToken ?? adminApiKey;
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
    if (!secretsMatch(supplied, metricsBearerToken)) {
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
  corsPlugin(app, allowedOrigins);
  const enqueueGatewayEvent = async (event: GatewayEvent): Promise<void> => {
    try {
      if (dependencies.enqueueEvent) {
        await dependencies.enqueueEvent(event);
      } else if (env.NODE_ENV !== "test") {
        await appendOutboxEvent(database, event);
      }
    } catch (error) {
      logger.error(
        { err: error, eventId: event.id, eventType: event.type },
        "Could not persist gateway event to the transactional outbox"
      );
    }
  };

  app.addHook("onSend", async (request, reply, payload) => {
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
      const occurredAt = new Date().toISOString();
      const traceparent = request.headers.traceparent;
      const tracestate = request.headers.tracestate;
      const requestFields = {
        id: randomUUID(),
        occurredAt,
        tenantId: request.auth.tenantId,
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        statusCode: reply.statusCode,
        latencyMs,
        ...(typeof traceparent === "string" ? { traceparent } : {}),
        ...(typeof tracestate === "string" ? { tracestate } : {})
      };
      if (reply.statusCode === 429) {
        await enqueueGatewayEvent({
          id: randomUUID(),
          type: "rate_limit.exceeded",
          occurredAt,
          tenantId: request.auth.tenantId,
          requestId: request.id,
          route: requestFields.route,
          clientId: request.auth.apiKeyId,
          ...(requestFields.traceparent ? { traceparent: requestFields.traceparent } : {}),
          ...(requestFields.tracestate ? { tracestate: requestFields.tracestate } : {})
        });
      }
      await enqueueGatewayEvent({
        ...requestFields,
        type: reply.statusCode >= 400 ? "request.failed" : "request.completed"
      });
    }
    return payload;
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

    if (
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return reply.status(error.statusCode).send({
        success: false,
        error: {
          code: error.code ?? "BAD_REQUEST",
          message: error.statusCode === 413 ? "Request body is too large" : error.message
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
    const rabbitReady = dependencies.rabbitCheck
      ? await dependencies.rabbitCheck()
      : true;
    metrics.setDependencyHealth("postgres", databaseReady);
    metrics.setDependencyHealth("redis", redisReady);
    metrics.setDependencyHealth("rabbitmq", rabbitReady);

    if (!databaseReady || !redisReady || !rabbitReady) {
      return reply.status(503).send({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Gateway dependencies are not ready",
          details: {
            database: databaseReady ? "ready" : "unavailable",
            redis: redisReady ? "ready" : "unavailable",
            rabbitmq: rabbitReady ? "ready" : "unavailable"
          }
        }
      });
    }

    return {
      success: true,
      data: {
        database: "ready",
        redis: "ready",
        rabbitmq: "ready"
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

  const adminAuditData = (
    request: import("fastify").FastifyRequest,
    action: string,
    targetType: string,
    targetId: string,
    tenantId: string | null,
    details?: Record<string, string | number | boolean | string[]>
  ) => ({
    actor: request.adminActor ?? "administrator",
    action,
    targetType,
    targetId,
    tenantId,
    requestId: request.id,
    ...(details ? { details } : {})
  });

  const recordAdminAudit = async (
    transaction: DatabaseTransaction,
    request: import("fastify").FastifyRequest,
    action: string,
    resource: string,
    targetId: string,
    tenantId: string | null,
    details?: Record<string, string | number | boolean | string[]>
  ): Promise<void> => {
    const auditData = adminAuditData(request, action, resource, targetId, tenantId, details);
    await transaction.auditLog.create({ data: auditData });
    const traceparent = request.headers.traceparent;
    const tracestate = request.headers.tracestate;
    await appendOutboxEvent(transaction, {
      id: randomUUID(),
      type: "audit.action",
      occurredAt: new Date().toISOString(),
      actor: auditData.actor,
      action: auditData.action,
      resource: auditData.targetType,
      requestId: auditData.requestId,
      ...(tenantId ? { tenantId } : {}),
      ...(targetId ? { targetId } : {}),
      ...(details ? { details } : {}),
      ...(typeof traceparent === "string" ? { traceparent } : {}),
      ...(typeof tracestate === "string" ? { tracestate } : {})
    });
  };

  const authenticateTenant = async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply): Promise<void> => {
    const header = request.headers["x-api-key"];
    const secret = Array.isArray(header) ? header[0] : header;
    const authorizationHeader = request.headers.authorization;
    const authorization = Array.isArray(authorizationHeader)
      ? authorizationHeader[0]
      : authorizationHeader;
    const bearerToken = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : undefined;
    if (!secret && bearerToken && jwtVerifier) {
      let claims: Awaited<ReturnType<TenantJwtVerifier>>;
      try {
        claims = await jwtVerifier(bearerToken);
      } catch {
        return reply.status(401).send({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Invalid or inactive bearer token" }
        });
      }
      const tenant = dependencies.jwtTenantLookup
        ? await dependencies.jwtTenantLookup(claims.tenantId)
        : await database.tenant.findUnique({ where: { id: claims.tenantId } });
      if (!tenant || !tenant.active) {
        return reply.status(401).send({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Invalid or inactive bearer token" }
        });
      }
      request.auth = {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        apiKeyId: `jwt:${claims.subject}`
      };
      return;
    }
    if (!secret) {
      return reply.status(401).send({
        success: false,
        error: { code: "UNAUTHORIZED", message: "API key or configured bearer token is required" }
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

  app.get("/tenant/routes", {
    preHandler: authenticateTenant
  }, async (request) => {
    const tenantId = request.auth!.tenantId;
    const routes = await database.gatewayRoute.findMany({
      where: { tenantId, active: true },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        publicPath: true,
        methods: true,
        balancingStrategy: true,
        retryCount: true,
        requireRequestSignature: true,
        cacheTtlSeconds: true,
        allowedIps: true,
        deniedIps: true,
        active: true,
        createdAt: true
      }
    });
    return { success: true, data: routes };
  });

  app.get("/tenant/rate-limit", {
    preHandler: authenticateTenant
  }, async (request) => {
    const tenantId = request.auth!.tenantId;
    const policy = await database.rateLimitPolicy.findFirst({
      where: { tenantId },
      orderBy: { createdAt: "asc" }
    });
    return {
      success: true,
      data: policy ?? { name: "default", requests: 100, windowSec: 60, source: "gateway default" }
    };
  });

  app.get("/tenant/analytics", {
    preHandler: authenticateTenant
  }, async (request) => {
    const tenantId = request.auth!.tenantId;
    const query = z.object({
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional()
    }).parse(request.query);
    const fromDate = query.from ? new Date(query.from) : undefined;
    const toDate = query.to ? new Date(query.to) : undefined;
    const logs = await database.requestLog.findMany({
      where: {
        tenantId,
        createdAt: {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {})
        }
      },
      orderBy: { createdAt: "desc" }
    });
    return {
      success: true,
      data: buildAnalyticsSummary(logs, fromDate, toDate)
    };
  });

  app.get("/tenant/request-logs", {
    preHandler: authenticateTenant
  }, async (request) => {
    const tenantId = request.auth!.tenantId;
    const logs = await database.requestLog.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    return { success: true, data: logs };
  });

  app.get("/tenant/api-keys", {
    preHandler: authenticateTenant
  }, async (request) => {
    const tenantId = request.auth!.tenantId;
    const keys = await database.apiKey.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" }
    });
    return {
      success: true,
      data: keys.map((key) => toSafeApiKey(key))
    };
  });

  app.post("/tenant/api-keys/rotate", {
    preHandler: authenticateTenant
  }, async (request, reply) => {
    const auth = request.auth!;
    if (auth.apiKeyId.startsWith("jwt:")) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "API key rotation requires an API key session" }
      });
    }
    const body = z.object({
      name: z.string().trim().max(200).optional(),
      expiresAt: z.string().datetime().optional()
    }).parse(request.body ?? {});
    const created = generateApiKey(pepper);
    const nextKey = await database.$transaction(async (transaction) => {
      await transaction.apiKey.update({
        where: { id: auth.apiKeyId },
        data: { revokedAt: new Date() }
      });
      const key = await transaction.apiKey.create({
        data: {
          tenantId: auth.tenantId,
          name: body.name ?? "rotated-key",
          keyHash: created.hash,
          prefix: created.prefix,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null
        }
      });
      await transaction.auditLog.create({
        data: {
          actor: `tenant:${auth.tenantSlug}`,
          action: "api_key.self_rotate",
          targetType: "api_key",
          targetId: key.id,
          tenantId: auth.tenantId,
          requestId: request.id,
          details: { revokedKeyId: auth.apiKeyId, prefix: key.prefix }
        }
      });
      return key;
    });
    return reply.status(201).send({
      success: true,
      data: {
        ...toSafeApiKey(nextKey),
        secret: created.secret
      }
    });
  });

  const matchAdminCredential = (supplied: string) => {
    const credential = adminCredentials.find((entry) => secretsMatch(supplied, entry.key));
    if (credential) {
      return { role: credential.role, actor: credential.id };
    }
    if (adminApiKey && secretsMatch(supplied, adminApiKey)) {
      return { role: "admin" as const, actor: "administrator" };
    }
    return null;
  };

  const buildSessionCookie = (value: string, maxAgeSeconds: number): string =>
    `${ADMIN_SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${env.NODE_ENV === "production" ? "; Secure" : ""}`;

  const authenticateAdmin = async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply
  ): Promise<void> => {
    if (!adminApiKey && adminCredentials.length === 0) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Administrator authentication is not configured" }
      });
    }

    const header = request.headers["x-admin-key"];
    const supplied = Array.isArray(header) ? header[0] : header;
    if (supplied) {
      const matched = matchAdminCredential(supplied);
      if (matched) {
        request.adminRole = matched.role;
        request.adminActor = matched.actor;
        return;
      }
    } else {
      const cookieToken = readCookieValue(request.headers.cookie, ADMIN_SESSION_COOKIE);
      const session = verifyAdminSession(cookieToken, adminSessionSecret);
      if (session) {
        request.adminRole = session.role;
        request.adminActor = session.actor;
        return;
      }
    }

    let attempt: RateLimitResult;
    try {
      attempt = dependencies.redisConsume
        ? await dependencies.redisConsume(
            `nexus:admin:failed-auth:${request.ip}`,
            adminFailureLimit,
            adminFailureWindowMs / 1000
          )
        : consumeLocalAdminFailure(request.ip);
    } catch (error) {
      request.log.error({ err: error }, "Administrator authentication rate limiter failed");
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Administrator authentication is temporarily unavailable" }
      });
    }
    if (!attempt.allowed) {
      reply.header("Retry-After", String(attempt.resetSeconds));
      return reply.status(429).send({
        success: false,
        error: { code: "RATE_LIMITED", message: "Too many failed administrator authentication attempts" }
      });
    }
    return reply.status(supplied ? 403 : 401).send({
      success: false,
      error: {
        code: supplied ? "FORBIDDEN" : "UNAUTHORIZED",
        message: supplied ? "Invalid administrator key" : "Missing administrator key"
      }
    });
  };

  app.post("/admin/login", async (request, reply) => {
    if (!adminApiKey && adminCredentials.length === 0) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Administrator authentication is not configured" }
      });
    }
    const body = z.object({
      key: z.string().min(1)
    }).parse(request.body);
    const matched = matchAdminCredential(body.key.trim());
    if (!matched) {
      let attempt: RateLimitResult;
      try {
        attempt = dependencies.redisConsume
          ? await dependencies.redisConsume(
              `nexus:admin:failed-auth:${request.ip}`,
              adminFailureLimit,
              adminFailureWindowMs / 1000
            )
          : consumeLocalAdminFailure(request.ip);
      } catch {
        return reply.status(503).send({
          success: false,
          error: { code: "SERVICE_UNAVAILABLE", message: "Administrator authentication is temporarily unavailable" }
        });
      }
      if (!attempt.allowed) {
        reply.header("Retry-After", String(attempt.resetSeconds));
        return reply.status(429).send({
          success: false,
          error: { code: "RATE_LIMITED", message: "Too many failed administrator authentication attempts" }
        });
      }
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Invalid administrator key" }
      });
    }
    const token = signAdminSession(matched, adminSessionSecret, ADMIN_SESSION_TTL_SECONDS);
    reply.header("Set-Cookie", buildSessionCookie(token, ADMIN_SESSION_TTL_SECONDS));
    return {
      success: true,
      data: {
        authenticated: true,
        role: matched.role,
        actor: matched.actor
      }
    };
  });

  app.post("/admin/logout", async (_request, reply) => {
    reply.header("Set-Cookie", buildSessionCookie("", 0));
    return { success: true, data: { authenticated: false } };
  });

  app.get("/admin/session", async (request) => {
    const cookieToken = readCookieValue(request.headers.cookie, ADMIN_SESSION_COOKIE);
    const session = verifyAdminSession(cookieToken, adminSessionSecret);
    if (!session) {
      return { success: true, data: { authenticated: false } };
    }
    return {
      success: true,
      data: {
        authenticated: true,
        role: session.role,
        actor: session.actor
      }
    };
  });
  const requireAdminPermission = (
    permission: "read" | "configure" | "admin"
  ) => async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply
  ): Promise<void> => {
    await authenticateAdmin(request, reply);
    if (reply.sent) {
      return;
    }
    const role = request.adminRole ?? "viewer";
    const allowed = permission === "read" ||
      role === "admin" ||
      (permission === "configure" && role === "operator");
    if (!allowed) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Administrator role does not permit this action" }
      });
    }
  };

  app.get("/admin/rabbitmq", {
    preHandler: requireAdminPermission("read")
  }, async () => {
    let queues: Awaited<ReturnType<RabbitMQClient["getQueueMetrics"]>> = [];
    let managementAvailable = false;
    if (dependencies.rabbitmq?.isConnected()) {
      try {
        queues = await dependencies.rabbitmq.getQueueMetrics();
        managementAvailable = true;
      } catch (error) {
        logger.error({ err: error }, "RabbitMQ queue metrics could not be retrieved");
      }
    }
    const [eventProcessing, pendingOutbox] = await Promise.all([
      database.processedEvent.aggregate({
        _sum: { failureCount: true, retryCount: true }
      }),
      database.outboxEvent.count({ where: { publishedAt: null } })
    ]);
    return {
      success: true,
      data: {
        connection: dependencies.rabbitmq?.isConnected() ? "connected" : "disconnected",
        managementAvailable,
        queues,
        processingFailures: eventProcessing._sum.failureCount ?? 0,
        retries: eventProcessing._sum.retryCount ?? 0,
        deadLetterReadyMessages: queues
          .filter((queue) => queue.name.endsWith(".dead"))
          .reduce((total, queue) => total + queue.messagesReady, 0),
        pendingOutbox
      }
    };
  });

  app.get("/admin/status", {
    preHandler: requireAdminPermission("read")
  }, async (request) => ({
    success: true,
    data: {
      authenticated: true,
      role: request.adminRole ?? "viewer",
      actor: request.adminActor ?? "administrator"
    }
  }));

  app.get("/admin/audit-logs", {
    preHandler: requireAdminPermission("read")
  }, async (request) => {
    const query = z.object({
      tenantId: z.string().min(1).optional(),
      action: z.string().trim().min(1).max(100).optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100),
      cursor: z.string().min(1).optional()
    }).parse(request.query);
    const logs = await database.auditLog.findMany({
      where: {
        ...(query.tenantId ? { tenantId: query.tenantId } : {}),
        ...(query.action ? { action: query.action } : {}),
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {})
        }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {})
    });
    return {
      success: true,
      data: {
        items: logs,
        nextCursor: logs.length === query.limit ? logs[logs.length - 1]?.id ?? null : null
      }
    };
  });

  app.get("/admin/tenants", {
    preHandler: requireAdminPermission("read")
  }, async () => {
    const tenants = await database.tenant.findMany({
      orderBy: { createdAt: "desc" }
    });
    return { success: true, data: tenants };
  });

  app.post("/admin/tenants", {
    preHandler: requireAdminPermission("admin")
  }, async (request, reply) => {
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      slug: z.string().trim().regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens")
    }).parse(request.body);

    try {
      const tenant = await database.$transaction(async (transaction) => {
        const created = await transaction.tenant.create({ data: body });
        await recordAdminAudit(transaction, request, "tenant.create", "tenant", created.id, created.id, {
          name: created.name,
          slug: created.slug
        });
        return created;
      });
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

  app.patch("/admin/tenants/:tenantId", {
    preHandler: requireAdminPermission("admin")
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200).optional(),
      active: z.boolean().optional()
    }).refine((value) => value.name !== undefined || value.active !== undefined).parse(request.body);
    const current = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!current) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }

    const tenant = await database.$transaction(async (transaction) => {
      const updated = await transaction.tenant.update({
        where: { id: current.id },
        data: body
      });
      await recordAdminAudit(transaction, request, "tenant.update", "tenant", updated.id, updated.id, {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.active !== undefined ? { active: body.active } : {})
      });
      return updated;
    });
    return { success: true, data: tenant };
  });

  app.get("/admin/tenants/:tenantId", {
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("admin")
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
    const apiKey = await database.$transaction(async (transaction) => {
      const key = await transaction.apiKey.create({
        data: {
          tenantId: tenant.id,
          name: body.name,
          keyHash: created.hash,
          prefix: created.prefix,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null
        }
      });
      await recordAdminAudit(transaction, request, "api_key.create", "api_key", key.id, tenant.id, {
        prefix: key.prefix,
        ...(key.name ? { name: key.name } : {})
      });
      return key;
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
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("admin")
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
    const revoked = await database.$transaction(async (transaction) => {
      const updated = await transaction.apiKey.update({
        where: { id: key.id },
        data: { revokedAt: key.revokedAt ?? new Date() }
      });
      await recordAdminAudit(transaction, request, "api_key.revoke", "api_key", updated.id, updated.tenantId, {
        prefix: updated.prefix
      });
      return updated;
    });
    return { success: true, data: toSafeApiKey(revoked) };
  });

  app.get("/admin/tenants/:tenantId/analytics", {
    preHandler: requireAdminPermission("read")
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
    const fromDate = query.from ? new Date(query.from) : undefined;
    const toDate = query.to ? new Date(query.to) : undefined;
    const logs = await database.requestLog.findMany({
      where: {
        tenantId: tenant.id,
        createdAt: {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {})
        }
      },
      orderBy: { createdAt: "desc" }
    });
    return {
      success: true,
      data: buildAnalyticsSummary(logs, fromDate, toDate)
    };
  });

  app.get("/admin/tenants/:tenantId/request-logs", {
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      baseUrl: z.string().url(),
      timeoutMs: z.number().int().positive().max(120000).default(10000),
      weight: z.number().int().positive().max(100).default(1),
      healthCheckPath: z.string().regex(/^\/[A-Za-z0-9._~/-]*$/).default("/health")
    }).parse(request.body);
    const tenant = await database.tenant.findUnique({ where: { id: params.tenantId } });
    if (!tenant) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Tenant not found" }
      });
    }
    const upstream = await database.$transaction(async (transaction) => {
      const created = await transaction.upstreamService.create({
        data: { tenantId: tenant.id, ...body }
      });
      await recordAdminAudit(transaction, request, "upstream.create", "upstream", created.id, tenant.id, {
        name: created.name
      });
      return created;
    });
    return reply.status(201).send({ success: true, data: upstream });
  });

  app.patch("/admin/tenants/:tenantId/upstreams/:upstreamId", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      upstreamId: z.string().min(1)
    }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200).optional(),
      baseUrl: z.string().url().optional(),
      timeoutMs: z.number().int().positive().max(120000).optional(),
      weight: z.number().int().positive().max(100).optional(),
      healthCheckPath: z.string().regex(/^\/[A-Za-z0-9._~/-]*$/).optional(),
      healthy: z.boolean().optional()
    }).strict().refine((value) => Object.keys(value).length > 0, "At least one field is required").parse(request.body);
    const upstream = await database.upstreamService.findFirst({
      where: { id: params.upstreamId, tenantId: params.tenantId }
    });
    if (!upstream) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Upstream not found" }
      });
    }
    const updated = await database.$transaction(async (transaction) => {
      const result = await transaction.upstreamService.update({
        where: { id: upstream.id },
        data: body
      });
      await recordAdminAudit(
        transaction,
        request,
        Object.keys(body).length === 1 && body.weight !== undefined
          ? "upstream.weight.update"
          : "upstream.update",
        "upstream",
        result.id,
        result.tenantId,
        {
          ...(body.weight !== undefined ? { previousWeight: upstream.weight, weight: result.weight } : {}),
          ...(body.name !== undefined ? { name: result.name } : {}),
          ...(body.healthy !== undefined ? { healthy: result.healthy } : {})
        }
      );
      return result;
    });
    return { success: true, data: updated };
  });

  app.delete("/admin/tenants/:tenantId/upstreams/:upstreamId", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      upstreamId: z.string().min(1)
    }).parse(request.params);
    const upstream = await database.upstreamService.findFirst({
      where: { id: params.upstreamId, tenantId: params.tenantId }
    });
    if (!upstream) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Upstream not found" }
      });
    }
    await database.$transaction(async (transaction) => {
      const routes = await transaction.gatewayRoute.findMany({
        where: { tenantId: params.tenantId }
      });
      for (const route of routes) {
        if (
          route.upstreamIds.includes(upstream.id) ||
          route.upstreamId === upstream.id ||
          route.activeUpstreamId === upstream.id
        ) {
          const nextIds = route.upstreamIds.filter((id) => id !== upstream.id);
          await transaction.gatewayRoute.update({
            where: { id: route.id },
            data: {
              upstreamIds: nextIds,
              upstreamId: route.upstreamId === upstream.id ? (nextIds[0] ?? null) : route.upstreamId,
              activeUpstreamId:
                route.activeUpstreamId === upstream.id
                  ? (nextIds[0] ?? null)
                  : route.activeUpstreamId
            }
          });
        }
      }
      await transaction.upstreamService.delete({ where: { id: upstream.id } });
      await recordAdminAudit(
        transaction,
        request,
        "upstream.delete",
        "upstream",
        upstream.id,
        upstream.tenantId,
        { name: upstream.name }
      );
    });
    return { success: true, data: { deleted: true, id: upstream.id } };
  });

  app.get("/admin/tenants/:tenantId/upstreams", {
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("read")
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
    preHandler: requireAdminPermission("configure")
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
    const policy = await database.$transaction(async (transaction) => {
      const updated = current
        ? await transaction.rateLimitPolicy.update({
            where: { id: current.id },
            data: body
          })
        : await transaction.rateLimitPolicy.create({
            data: { tenantId: tenant.id, name: "default", ...body }
          });
      await recordAdminAudit(
        transaction,
        request,
        "rate_limit.update",
        "rate_limit_policy",
        updated.id,
        tenant.id,
        { requests: updated.requests, windowSec: updated.windowSec }
      );
      return updated;
    });
    return { success: true, data: policy };
  });

  app.post("/admin/tenants/:tenantId/routes", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({ tenantId: z.string().min(1) }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200),
      publicPath: z.string().trim().refine(isValidRoutePath, "Path must start with / and may end with /*"),
      methods: z.array(z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])).min(1),
      balancingStrategy: z.enum([
        "ROUND_ROBIN",
        "WEIGHTED_ROUND_ROBIN",
        "CANARY",
        "BLUE_GREEN",
        "LEAST_CONNECTIONS",
        "STICKY_SESSION"
      ])
        .default("ROUND_ROBIN"),
      retryCount: z.number().int().min(0).max(5).default(0),
      requireRequestSignature: z.boolean().default(false),
      responseTransform: ResponseTransformSchema.optional(),
      cacheTtlSeconds: z.number().int().min(0).max(3600).default(0),
      allowedIps: z.array(z.string().refine(isIpNetwork, "Expected an IP address or CIDR")).default([]),
      deniedIps: z.array(z.string().refine(isIpNetwork, "Expected an IP address or CIDR")).default([]),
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
      ? [...new Set(body.upstreamIds)]
      : body.upstreamId
        ? [body.upstreamId]
        : [];
    if (body.balancingStrategy === "BLUE_GREEN" && upstreamIds.length < 2) {
      return reply.status(400).send({
        success: false,
        error: { code: "VALIDATION_ERROR", message: "Blue-green routes require at least two upstreams" }
      });
    }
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
    const route = await database.$transaction(async (transaction) => {
      const created = await transaction.gatewayRoute.create({
        data: {
          tenantId: tenant.id,
          name: body.name,
          publicPath: body.publicPath,
          methods: body.methods,
          balancingStrategy: body.balancingStrategy,
          retryCount: body.retryCount,
          requireRequestSignature: body.requireRequestSignature,
          cacheTtlSeconds: body.cacheTtlSeconds,
          allowedIps: body.allowedIps,
          deniedIps: body.deniedIps,
          ...(body.responseTransform ? { responseTransform: body.responseTransform } : {}),
          upstreamId: upstreamIds[0],
          activeUpstreamId: upstreamIds[0] ?? null,
          upstreamIds
        }
      });
      await recordAdminAudit(transaction, request, "route.create", "route", created.id, tenant.id, {
        name: created.name,
        methods: created.methods
      });
      return created;
    });
    return reply.status(201).send({ success: true, data: route });
  });

  app.put("/admin/tenants/:tenantId/routes/:routeId/blue-green", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      routeId: z.string().min(1)
    }).parse(request.params);
    const body = z.object({
      activeUpstreamId: z.string().min(1)
    }).strict().parse(request.body);
    const route = await database.gatewayRoute.findFirst({
      where: { id: params.routeId, tenantId: params.tenantId }
    });
    if (!route) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    }
    if (route.balancingStrategy !== "BLUE_GREEN") {
      return reply.status(409).send({
        success: false,
        error: { code: "CONFLICT", message: "Route is not configured for blue-green deployment" }
      });
    }
    const routeUpstreamIds = route.upstreamIds.length
      ? route.upstreamIds
      : route.upstreamId
        ? [route.upstreamId]
        : [];
    if (!routeUpstreamIds.includes(body.activeUpstreamId)) {
      return reply.status(400).send({
        success: false,
        error: { code: "VALIDATION_ERROR", message: "Active upstream must belong to this route" }
      });
    }
    const updated = await database.$transaction(async (transaction) => {
      const result = await transaction.gatewayRoute.update({
        where: { id: route.id },
        data: { activeUpstreamId: body.activeUpstreamId }
      });
      await recordAdminAudit(
        transaction,
        request,
        "route.blue_green.switch",
        "route",
        result.id,
        result.tenantId,
        {
          ...(route.activeUpstreamId ? { previousUpstreamId: route.activeUpstreamId } : {}),
          ...(result.activeUpstreamId ? { activeUpstreamId: result.activeUpstreamId } : {})
        }
      );
      return result;
    });
    return { success: true, data: updated };
  });

  app.patch("/admin/tenants/:tenantId/routes/:routeId", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      routeId: z.string().min(1)
    }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(1).max(200).optional(),
      publicPath: z.string().trim().refine(isValidRoutePath, "Path must start with / and may end with /*").optional(),
      methods: z.array(z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])).min(1).optional(),
      balancingStrategy: z.enum([
        "ROUND_ROBIN",
        "WEIGHTED_ROUND_ROBIN",
        "CANARY",
        "BLUE_GREEN",
        "LEAST_CONNECTIONS",
        "STICKY_SESSION"
      ]).optional(),
      retryCount: z.number().int().min(0).max(5).optional(),
      requireRequestSignature: z.boolean().optional(),
      responseTransform: ResponseTransformSchema.nullable().optional(),
      cacheTtlSeconds: z.number().int().min(0).max(3600).optional(),
      allowedIps: z.array(z.string().refine(isIpNetwork, "Expected an IP address or CIDR")).optional(),
      deniedIps: z.array(z.string().refine(isIpNetwork, "Expected an IP address or CIDR")).optional(),
      upstreamIds: z.array(z.string().min(1)).optional(),
      active: z.boolean().optional()
    }).strict().refine((value) => Object.keys(value).length > 0, "At least one field is required").parse(request.body);
    const route = await database.gatewayRoute.findFirst({
      where: { id: params.routeId, tenantId: params.tenantId }
    });
    if (!route) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    }
    const nextUpstreamIds = body.upstreamIds ? [...new Set(body.upstreamIds)] : undefined;
    if (nextUpstreamIds?.length) {
      const found = await database.upstreamService.findMany({
        where: { tenantId: params.tenantId, id: { in: nextUpstreamIds } }
      });
      if (found.length !== nextUpstreamIds.length) {
        return reply.status(404).send({
          success: false,
          error: { code: "NOT_FOUND", message: "Upstream not found" }
        });
      }
    }
    const effectiveStrategy = body.balancingStrategy ?? route.balancingStrategy;
    const effectiveUpstreamIds = nextUpstreamIds ?? route.upstreamIds;
    if (effectiveStrategy === "BLUE_GREEN" && effectiveUpstreamIds.length < 2) {
      return reply.status(400).send({
        success: false,
        error: { code: "VALIDATION_ERROR", message: "Blue-green routes require at least two upstreams" }
      });
    }
    const updated = await database.$transaction(async (transaction) => {
      const result = await transaction.gatewayRoute.update({
        where: { id: route.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.publicPath !== undefined ? { publicPath: body.publicPath } : {}),
          ...(body.methods !== undefined ? { methods: body.methods } : {}),
          ...(body.balancingStrategy !== undefined ? { balancingStrategy: body.balancingStrategy } : {}),
          ...(body.retryCount !== undefined ? { retryCount: body.retryCount } : {}),
          ...(body.requireRequestSignature !== undefined ? { requireRequestSignature: body.requireRequestSignature } : {}),
          ...(body.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: body.cacheTtlSeconds } : {}),
          ...(body.allowedIps !== undefined ? { allowedIps: body.allowedIps } : {}),
          ...(body.deniedIps !== undefined ? { deniedIps: body.deniedIps } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          ...(body.responseTransform !== undefined
            ? { responseTransform: body.responseTransform === null ? Prisma.DbNull : body.responseTransform }
            : {}),
          ...(nextUpstreamIds !== undefined
            ? {
                upstreamIds: nextUpstreamIds,
                upstreamId: nextUpstreamIds[0] ?? null,
                activeUpstreamId:
                  route.activeUpstreamId && nextUpstreamIds.includes(route.activeUpstreamId)
                    ? route.activeUpstreamId
                    : (nextUpstreamIds[0] ?? null)
              }
            : {})
        }
      });
      await recordAdminAudit(
        transaction,
        request,
        "route.update",
        "route",
        result.id,
        result.tenantId,
        {
          publicPath: result.publicPath,
          active: result.active
        }
      );
      return result;
    });
    return { success: true, data: updated };
  });

  app.delete("/admin/tenants/:tenantId/routes/:routeId", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      routeId: z.string().min(1)
    }).parse(request.params);
    const route = await database.gatewayRoute.findFirst({
      where: { id: params.routeId, tenantId: params.tenantId }
    });
    if (!route) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    }
    await database.$transaction(async (transaction) => {
      await transaction.gatewayRoute.delete({ where: { id: route.id } });
      await recordAdminAudit(
        transaction,
        request,
        "route.delete",
        "route",
        route.id,
        route.tenantId,
        { name: route.name, publicPath: route.publicPath }
      );
    });
    if (dependencies.cacheDeleteByPrefix) {
      await dependencies.cacheDeleteByPrefix(responseCachePrefix(route.tenantId, route.publicPath)).catch(() => undefined);
    }
    return { success: true, data: { deleted: true, id: route.id } };
  });

  app.post("/admin/tenants/:tenantId/routes/:routeId/cache/purge", {
    preHandler: requireAdminPermission("configure")
  }, async (request, reply) => {
    const params = z.object({
      tenantId: z.string().min(1),
      routeId: z.string().min(1)
    }).parse(request.params);
    const route = await database.gatewayRoute.findFirst({
      where: { id: params.routeId, tenantId: params.tenantId }
    });
    if (!route) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    }
    if (!dependencies.cacheDeleteByPrefix) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Cache purge is not configured" }
      });
    }
    const deleted = await dependencies.cacheDeleteByPrefix(
      responseCachePrefix(route.tenantId, route.publicPath)
    );
    await database.auditLog.create({
      data: adminAuditData(request, "route.cache.purge", "route", route.id, route.tenantId, {
        publicPath: route.publicPath,
        deletedEntries: deleted
      })
    });
    return { success: true, data: { purged: deleted, routeId: route.id } };
  });

  app.all("/*", async (request, reply) => {
    const header = request.headers["x-api-key"];
    const secret = Array.isArray(header) ? header[0] : header;
    if (!secret && !request.headers.authorization?.startsWith("Bearer ")) {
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
      balancingStrategy?: string;
      activeUpstreamId?: string | null;
      retryCount?: number;
      requireRequestSignature?: boolean;
      responseTransform?: unknown;
      cacheTtlSeconds?: number;
      allowedIps?: string[];
      deniedIps?: string[];
      upstreamIds?: string[];
      upstream: { id?: string; baseUrl: string; timeoutMs: number; healthy: boolean; weight?: number } | null;
      upstreams?: LoadBalancingTarget[];
    } | null = null;
    try {
      const publicPath = request.url.split("?")[0];
      if (dependencies.routeLookup) {
        route = await dependencies.routeLookup(request.auth.tenantId, publicPath);
      } else {
        const tenantRoutes = await database.gatewayRoute.findMany({
          where: {
            tenantId: request.auth.tenantId,
            active: true
          },
          include: { upstream: true }
        });
        route = selectMatchingRoute(tenantRoutes, publicPath) ?? null;
      }
    } catch {
      route = null;
    }

    if (!route || !route.methods.includes(request.method)) {
      return reply.status(404).send({
        success: false,
        error: { code: "NOT_FOUND", message: "Gateway route not found" }
      });
    }
    if (!isClientIpAllowed(request.ip, route.allowedIps ?? [], route.deniedIps ?? [])) {
      return reply.status(403).send({
        success: false,
        error: { code: "FORBIDDEN", message: "Client IP is not allowed for this route" }
      });
    }
    if (route.requireRequestSignature) {
      const timestamp = request.headers["x-nexus-timestamp"];
      const signature = request.headers["x-nexus-signature"];
      if (
        !secret ||
        typeof timestamp !== "string" ||
        typeof signature !== "string" ||
        !verifyRequestSignature(
          secret,
          timestamp,
          signature,
          request.method,
          request.url,
          request.body
        )
      ) {
        return reply.status(401).send({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Valid request signature required" }
        });
      }
    }
    const responseTransform = route.responseTransform
      ? ResponseTransformSchema.parse(route.responseTransform)
      : undefined;
    const cacheTtlSeconds = route.cacheTtlSeconds ?? 0;
    const canCache = cacheTtlSeconds > 0 && request.method === "GET";
    let cacheKey: string | undefined;
    if (canCache && request.auth) {
      if (!dependencies.cacheGet || !dependencies.cacheSet) {
        return reply.status(503).send({
          success: false,
          error: { code: "SERVICE_UNAVAILABLE", message: "Response cache is not configured" }
        });
      }
      cacheKey = responseCacheKey(
        request.auth.tenantId,
        route.publicPath,
        request.auth.apiKeyId,
        request,
        responseTransform
      );
      if (dependencies.cacheGet) {
        try {
          const cachedValue = await dependencies.cacheGet(cacheKey);
          if (cachedValue) {
            const cached = responseCacheEntrySchema.safeParse(JSON.parse(cachedValue));
            if (cached.success) {
              reply.header("x-nexus-cache", "HIT");
              for (const [name, value] of Object.entries(cached.data.headers)) {
                reply.header(name, value);
              }
              return reply.code(cached.data.statusCode).send(cached.data.body);
            }
            logger.warn({ cacheKey }, "Ignoring malformed gateway response cache entry");
          }
        } catch (error) {
          logger.warn({ err: error }, "Gateway response cache lookup failed");
        }
      }
      reply.header("x-nexus-cache", "MISS");
    }
    let candidates: LoadBalancingTarget[] = route.upstreams ?? [];
    if (candidates.length === 0 && route.upstreamIds?.length) {
      const registered = await database.upstreamService.findMany({
        where: {
          tenantId: request.auth.tenantId,
          id: { in: route.upstreamIds }
        }
      });
      candidates = registered.map((upstream) => ({
        id: upstream.id,
        baseUrl: upstream.baseUrl,
        timeoutMs: upstream.timeoutMs,
        healthy: upstream.healthy,
        weight: upstream.weight
      }));
    }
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

    if (route.balancingStrategy === "BLUE_GREEN") {
      candidates = candidates.filter((candidate) => candidate.id === route.activeUpstreamId);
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
    const routeKey = request.auth.tenantId + ":" + route.publicPath;
    const stickySecret = dependencies.stickySessionSecret ?? env.STICKY_SESSION_SECRET;
    const cookieName = stickyCookieName(request.auth.tenantId, route.publicPath);
    if (route.balancingStrategy === "STICKY_SESSION" && !stickySecret) {
      return reply.status(503).send({
        success: false,
        error: { code: "SERVICE_UNAVAILABLE", message: "Sticky-session signing is not configured" }
      });
    }
    const stickySelection = route.balancingStrategy === "STICKY_SESSION" && stickySecret
      ? findStickyTarget(available, request.headers.cookie, cookieName, stickySecret)
      : undefined;
    const selected = stickySelection ??
      (route.balancingStrategy === "LEAST_CONNECTIONS"
      ? selectLeastConnections(available)
      : route.balancingStrategy === "WEIGHTED_ROUND_ROBIN" ||
          route.balancingStrategy === "CANARY" ||
          available.some((candidate) => (candidate.weight ?? 1) > 1)
        ? selectWeightedRoundRobin(routeKey, available)
        : selectRoundRobin(routeKey, available));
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
    const retryCount = route.retryCount ?? 0;
    const retryableMethods = new Set(["GET", "HEAD", "OPTIONS"]);
    const releaseConnection = route.balancingStrategy === "LEAST_CONNECTIONS"
      ? trackUpstreamConnection(selected.id)
      : undefined;
    if (releaseConnection) {
      let released = false;
      const release = (): void => {
        if (!released) {
          released = true;
          releaseConnection();
        }
      };
      reply.raw.once("finish", release);
      reply.raw.once("close", release);
    }
    const enqueueUpstreamFailure = (errorCode?: string): void => {
      if (!request.auth) {
        return;
      }
      void enqueueGatewayEvent({
        id: randomUUID(),
        type: "upstream.failure",
        occurredAt: new Date().toISOString(),
        tenantId: request.auth.tenantId,
        requestId: request.id,
        route: route.publicPath,
        serviceId: selected.id,
        ...(errorCode ? { errorCode } : {}),
        ...(typeof request.headers.traceparent === "string"
          ? { traceparent: request.headers.traceparent }
          : {}),
        ...(typeof request.headers.tracestate === "string"
          ? { tracestate: request.headers.tracestate }
          : {})
      });
    };
    return reply.from(target.toString(), {
      rewriteRequestHeaders: (_originalRequest, headers) => {
        const safe = { ...headers };
        delete safe.authorization;
        delete safe["x-api-key"];
        delete safe["x-admin-key"];
        delete safe["x-nexus-timestamp"];
        delete safe["x-nexus-signature"];
        delete safe.host;
        delete safe["proxy-authorization"];
        delete safe["proxy-connection"];
        delete safe.connection;
        delete safe["keep-alive"];
        delete safe["transfer-encoding"];
        delete safe.te;
        delete safe.trailer;
        delete safe.upgrade;
        if (
          Object.keys(responseTransform?.renameFields ?? {}).length ||
          responseTransform?.removeFields.length
        ) {
          delete safe["accept-encoding"];
        }
        if (canCache) {
          safe["accept-encoding"] = "identity";
        }
        safe["x-correlation-id"] = _originalRequest.id;
        safe["x-request-id"] = _originalRequest.id;
        return injectTraceHeaders(safe);
      },
      timeout: selected.timeoutMs,
      retriesCount: retryCount,
      retryDelay: ({ res, err, attempt }) => {
        if (
          attempt >= retryCount ||
          !retryableMethods.has(request.method) ||
          request.body !== undefined ||
          request.headers["content-length"] !== undefined ||
          request.headers["transfer-encoding"] !== undefined
        ) {
          return null;
        }
        const statusCode = res?.statusCode;
        if (!err && statusCode !== 502 && statusCode !== 503 && statusCode !== 504) {
          return null;
        }
        return Math.min(100 * (attempt + 1), 500);
      },
      rewriteHeaders: (headers) => {
        const safe = { ...headers };
        if (route.balancingStrategy === "STICKY_SESSION" && stickySecret) {
          const value = createStickyCookieValue(selected.id, stickySecret);
          const cookiePath = `/${route.publicPath.split("/")
            .filter(Boolean)
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`;
          const cookie = `${cookieName}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax${env.NODE_ENV === "production" ? "; Secure" : ""}`;
          const existing = safe["set-cookie"];
          const existingCookies = Array.isArray(existing)
            ? existing
            : existing
              ? [existing]
              : [];
          safe["set-cookie"] = [...existingCookies, cookie];
        }
        for (const name of responseTransform?.removeHeaders ?? []) {
          delete safe[name.toLowerCase()];
        }
        if (
          Object.keys(responseTransform?.renameFields ?? {}).length ||
          responseTransform?.removeFields.length
        ) {
          delete safe["content-length"];
          delete safe["content-encoding"];
        }
        return safe;
      },
      onResponse: (_originalRequest, upstreamReply, response) => {
        const failed = response.statusCode >= 500;
        metrics.recordUpstreamResponse(Date.now() - upstreamStarted, failed);
        if (failed) {
          enqueueUpstreamFailure(String(response.statusCode));
        }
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
        const transformBody = Boolean(responseTransform &&
          (Object.keys(responseTransform.renameFields).length ||
            responseTransform.removeFields.length));
        if (transformBody || canCache) {
          const contentType = response.headers["content-type"];
          const cacheControl = response.headers["cache-control"];
          const cacheHeaders: Record<string, string> = {};
          for (const name of ["content-type", "etag", "last-modified", "cache-control"]) {
            const value = response.headers[name];
            if (
              typeof value === "string" &&
              !(responseTransform?.removeHeaders.some((removed) => removed.toLowerCase() === name))
            ) {
              cacheHeaders[name] = value;
            }
          }
          const cacheAllowed = canCache &&
            response.statusCode >= 200 && response.statusCode < 300 &&
            typeof contentType === "string" && contentType.includes("application/json") &&
            !response.headers["set-cookie"] &&
            !(typeof cacheControl === "string" && /(?:private|no-store|no-cache)/i.test(cacheControl)) &&
            !(typeof response.headers.vary === "string" && response.headers.vary.trim() === "*");
          if (!transformBody && !cacheAllowed) {
            upstreamReply.send(response.stream);
            return;
          }
          if (transformBody &&
            (typeof contentType !== "string" || !contentType.includes("application/json"))) {
            upstreamReply.code(502).send({
              success: false,
              error: { code: "BAD_GATEWAY", message: "Response transformation requires JSON" }
            });
            response.stream.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let transformationFailed = false;
          const storeCache = (body: string): void => {
            if (cacheAllowed && cacheKey && dependencies.cacheSet) {
              void dependencies.cacheSet(cacheKey, JSON.stringify({
                statusCode: response.statusCode,
                headers: cacheHeaders,
                body
              }), cacheTtlSeconds).catch((error: unknown) => {
                logger.warn({ err: error }, "Gateway response cache write failed");
              });
            }
          };
          if (transformBody && responseTransform) {
            response.stream.on("data", (chunk: Buffer | string) => {
              const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              totalBytes += bytes.byteLength;
              if (totalBytes > 1_048_576) {
                transformationFailed = true;
                response.stream.destroy();
                upstreamReply.code(502).send({
                  success: false,
                  error: { code: "BAD_GATEWAY", message: "Response exceeds transformation size limit" }
                });
                return;
              }
              chunks.push(bytes);
            });
            response.stream.once("error", (error: Error) => {
              if (!transformationFailed) {
                logger.error({ err: error, requestId: request.id }, "Failed reading upstream JSON response");
                upstreamReply.code(502).send({
                  success: false,
                  error: { code: "BAD_GATEWAY", message: "Could not transform upstream response" }
                });
              }
            });
            response.stream.once("end", () => {
              if (transformationFailed) {
                return;
              }
              try {
                const outgoingBody = transformJsonResponse(
                  Buffer.concat(chunks).toString("utf8"),
                  responseTransform
                );
                storeCache(outgoingBody);
                upstreamReply.send(outgoingBody);
              } catch (error) {
                logger.warn({ err: error, requestId: request.id }, "Upstream response transformation failed");
                upstreamReply.code(502).send({
                  success: false,
                  error: { code: "BAD_GATEWAY", message: "Could not transform upstream response" }
                });
              }
            });
          } else {
            const output = new Transform({
              transform(chunk: Buffer | string, _encoding, callback) {
                const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                totalBytes += bytes.byteLength;
                if (totalBytes <= 1_048_576) {
                  chunks.push(bytes);
                } else {
                  chunks.length = 0;
                }
                callback(null, chunk);
              }
            });
            output.once("end", () => {
              if (totalBytes <= 1_048_576) {
                storeCache(Buffer.concat(chunks).toString("utf8"));
              }
            });
            response.stream.once("error", (error: Error) => output.destroy(error));
            response.stream.pipe(output);
            upstreamReply.send(output);
          }
          return;
        }
        upstreamReply.send(response.stream);
      },
      onError: (response, error) => {
        metrics.recordUpstreamResponse(Date.now() - upstreamStarted, true);
        const errorCode =
          typeof error.error === "object" && error.error && "code" in error.error
            ? String(error.error.code)
            : "UPSTREAM_UNAVAILABLE";
        enqueueUpstreamFailure(errorCode);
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
              reason: errorCode
            }
          }
        });
      }
    });
  });

  return app;
}