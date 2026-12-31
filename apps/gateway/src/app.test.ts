import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HttpError } from "@nexus/errors";
import { createApp } from "./app.js";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { createRequestSignature } from "./security/request-signing.js";

describe("gateway HTTP integration", () => {
  it("adds security headers and only allows configured CORS origins", async () => {
    const app = createApp({ corsOrigins: ["https://console.example.com"] });
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.headers["x-content-type-options"]).toBe("nosniff");

    const allowed = await app.inject({
      method: "OPTIONS",
      url: "/health",
      headers: {
        origin: "https://console.example.com",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-correlation-id, x-nexus-timestamp, x-nexus-signature, tracestate"
      }
    });
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://console.example.com");
    expect(allowed.headers["access-control-expose-headers"]).toContain("x-correlation-id");

    const blockedHeader = await app.inject({
      method: "OPTIONS",
      url: "/health",
      headers: {
        origin: "https://console.example.com",
        "access-control-request-method": "GET",
        "access-control-request-headers": "x-unapproved-header"
      }
    });
    expect(blockedHeader.statusCode).toBe(403);

    const blocked = await app.inject({
      method: "OPTIONS",
      url: "/health",
      headers: {
        origin: "https://attacker.example",
        "access-control-request-method": "GET"
      }
    });
    expect(blocked.headers["access-control-allow-origin"]).toBeUndefined();
    await app.close();
  });

  it("rejects request bodies larger than the configured limit", async () => {
    const app = createApp();
    const response = await app.inject({
      method: "POST",
      url: "/tenant/me",
      payload: { value: "x".repeat(1_048_600) }
    });
    expect(response.statusCode).toBe(413);
    await app.close();
  });

  it("rate limits failed administrator authentication attempts", async () => {
    const redisConsume = vi.fn(async () => ({
      allowed: false,
      count: 11,
      remaining: 0,
      resetSeconds: 45
    }));
    const app = createApp({
      adminApiKey: "known-test-admin-key",
      redisConsume
    });
    const response = await app.inject({
      method: "GET",
      url: "/admin/status",
      headers: { "x-admin-key": "invalid-test-key" }
    });
    expect(response.statusCode).toBe(429);
    expect(response.headers["retry-after"]).toBe("45");
    expect(redisConsume).toHaveBeenCalledWith(
      expect.stringContaining("nexus:admin:failed-auth:"),
      10,
      60
    );
    await app.close();
  });

  it("does not rate limit valid administrator authentication", async () => {
    const redisConsume = vi.fn();
    const app = createApp({
      adminApiKey: "known-test-admin-key",
      redisConsume
    });
    const response = await app.inject({
      method: "GET",
      url: "/admin/status",
      headers: { "x-admin-key": "known-test-admin-key" }
    });
    expect(response.statusCode).toBe(200);
    expect(redisConsume).not.toHaveBeenCalled();
    await app.close();
  });

  it("enforces administrator roles on read and privileged operations", async () => {
    const app = createApp({
      adminCredentials: [
        { id: "read-only", key: "viewer-test-key-long-enough", role: "viewer" },
        { id: "ops", key: "operator-test-key-long-enough", role: "operator" }
      ]
    });
    const read = await app.inject({
      method: "GET",
      url: "/admin/status",
      headers: { "x-admin-key": "viewer-test-key-long-enough" }
    });
    const deniedCreateTenant = await app.inject({
      method: "POST",
      url: "/admin/tenants",
      headers: { "x-admin-key": "operator-test-key-long-enough" },
      payload: {}
    });
    const deniedApiKeyRotation = await app.inject({
      method: "POST",
      url: "/admin/tenants/tenant-1/api-keys",
      headers: { "x-admin-key": "operator-test-key-long-enough" },
      payload: {}
    });

    expect(read.statusCode).toBe(200);
    expect(deniedCreateTenant.statusCode).toBe(403);
    expect(deniedApiKeyRotation.statusCode).toBe(403);
    await app.close();
  });

  it("returns a healthy response for GET /health", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      data: { status: "healthy", service: "nexus-gateway" }
    });
    await app.close();
  }, 15000);

  it("returns 200 for GET /health?verbose=true", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/health?verbose=true" });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.verbose).toBe(true);
    await app.close();
  });

  it("returns in-memory gateway metrics", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/metrics" });
    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);
    expect(response.json().data).toHaveProperty("total");
    await app.close();
  });

  it("compresses large responses when the client supports gzip", async () => {
    const app = createApp();
    app.get("/large-response", async () => ({ value: "gateway".repeat(300) }));
    const response = await app.inject({
      method: "GET",
      url: "/large-response",
      headers: { "accept-encoding": "gzip" }
    });
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(gunzipSync(response.rawPayload).toString("utf8")).value)
      .toBe("gateway".repeat(300));
    await app.close();
  });

  it("exposes Prometheus metrics in the standard scrape format", async () => {
    const app = createApp({ metricsBearerToken: "test-metrics-token" });
    const unauthorized = await app.inject({ method: "GET", url: "/metrics/prometheus" });
    expect(unauthorized.statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url: "/metrics/prometheus",
      headers: { authorization: "Bearer test-metrics-token" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toContain("nexus_gateway_http_requests_total");
    await app.close();
  });

  it("returns 400 for an invalid verbose query", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/health?verbose=abc" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" }
    });
    await app.close();
  });

  it("returns 404 for unknown routes", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/unknown" });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("reports readiness when PostgreSQL, Redis, and RabbitMQ are available", async () => {
    const app = createApp({
      databaseCheck: async () => true,
      redisCheck: async () => true
    });
    const response = await app.inject({ method: "GET", url: "/ready" });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({
      database: "ready",
      redis: "ready",
      rabbitmq: "ready"
    });
    await app.close();
  });

  it("reports RabbitMQ as unavailable when checking readiness", async () => {
    const app = createApp({
      databaseCheck: async () => true,
      redisCheck: async () => true,
      rabbitCheck: async () => false
    });
    const response = await app.inject({ method: "GET", url: "/ready" });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.details.rabbitmq).toBe("unavailable");
    await app.close();
  });

  it("returns 503 when a dependency is unavailable", async () => {
    const app = createApp({
      databaseCheck: async () => false,
      redisCheck: async () => false
    });
    const response = await app.inject({ method: "GET", url: "/ready" });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
  });

  it("rejects tenant requests without an API key", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/tenant/me" });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("UNAUTHORIZED");
    await app.close();
  });

  it("authenticates an API key and resolves its tenant", async () => {
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      })
    });
    const response = await app.inject({
      method: "GET",
      url: "/tenant/me",
      headers: { "x-api-key": "ngw_live_test" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.tenantSlug).toBe("tenant-a");
    await app.close();
  });

  it("authenticates a configured bearer token and rejects invalid tokens", async () => {
    const app = createApp({
      jwtVerifier: async (token) => {
        if (token !== "valid-test-token") {
          throw new Error("invalid token");
        }
        return { subject: "user-1", tenantId: "tenant-1" };
      },
      jwtTenantLookup: async () => ({
        id: "tenant-1",
        slug: "tenant-a",
        active: true
      })
    });
    const response = await app.inject({
      method: "GET",
      url: "/tenant/me",
      headers: { authorization: "Bearer valid-test-token" }
    });
    const invalid = await app.inject({
      method: "GET",
      url: "/tenant/me",
      headers: { authorization: "Bearer invalid-test-token" }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      tenantId: "tenant-1",
      apiKeyId: "jwt:user-1"
    });
    expect(invalid.statusCode).toBe(401);
    await app.close();
  });

  it("writes authenticated request events through the configured outbox sink", async () => {
    const events: Array<{ type: string; tenantId: string; statusCode: number }> = [];
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      enqueueEvent: async (event) => {
        if (event.type === "request.completed" || event.type === "request.failed") {
          events.push({
            type: event.type,
            tenantId: event.tenantId,
            statusCode: event.statusCode
          });
        }
      }
    });
    const response = await app.inject({
      method: "GET",
      url: "/tenant/me",
      headers: { "x-api-key": "ngw_live_test" }
    });

    expect(response.statusCode).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "request.completed",
      tenantId: "tenant-1",
      statusCode: 200
    });
    await app.close();
  });

  it("writes a rate-limit event with a distinct ID when an authenticated request is rejected", async () => {
    const events: Array<{ id: string; type: string; tenantId: string; requestId: string }> = [];
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: false,
        count: 2,
        remaining: 0,
        resetSeconds: 30
      }),
      ratePolicyLookup: async () => null,
      enqueueEvent: async (event) => {
        events.push({
          id: event.id,
          type: event.type,
          tenantId: "tenantId" in event ? (event.tenantId ?? "") : "",
          requestId: "requestId" in event ? (event.requestId ?? "") : ""
        });
      }
    });
    const response = await app.inject({
      method: "GET",
      url: "/limited",
      headers: { "x-api-key": "ngw_live_test" }
    });

    expect(response.statusCode).toBe(429);
    expect(events.map((event) => event.type)).toEqual(["rate_limit.exceeded", "request.failed"]);
    expect(new Set(events.map((event) => event.id)).size).toBe(2);
    expect(events[0]).toMatchObject({
      type: "rate_limit.exceeded",
      tenantId: "tenant-1"
    });
    await app.close();
  });

  it("denies authenticated route requests from blocked client networks", async () => {
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-ip",
        tenantId: "tenant-ip",
        tenant: { id: "tenant-ip", slug: "tenant-ip", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/ip-locked",
        methods: ["GET"],
        deniedIps: ["127.0.0.0/8"],
        upstream: {
          baseUrl: "http://127.0.0.1:1",
          timeoutMs: 1000,
          healthy: true
        }
      })
    });
    const response = await app.inject({
      method: "GET",
      url: "/ip-locked",
      headers: { "x-api-key": "ngw_live_test" }
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.message).toContain("Client IP");
    await app.close();
  });

  it("writes upstream failure events for proxy connection errors", async () => {
    const events: Array<{ type: string; serviceId: string; tenantId: string }> = [];
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 30
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/proxy",
        methods: ["GET"],
        upstream: {
          id: "upstream-1",
          baseUrl: "http://127.0.0.1:1",
          timeoutMs: 1000,
          healthy: true
        }
      }),
      enqueueEvent: async (event) => {
        if (event.type === "upstream.failure") {
          events.push({
            type: event.type,
            serviceId: event.serviceId,
            tenantId: event.tenantId
          });
        }
      }
    });
    const response = await app.inject({
      method: "GET",
      url: "/proxy",
      headers: { "x-api-key": "ngw_live_test" }
    });

    expect(response.statusCode).toBe(502);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "upstream.failure",
      serviceId: "upstream-1",
      tenantId: "tenant-1"
    });
    await app.close();
  });

  it("rejects revoked and expired API keys", async () => {
    for (const record of [
      {
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: new Date(),
        expiresAt: null
      },
      {
        id: "key-2",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: new Date("2000-01-01T00:00:00.000Z")
      }
    ]) {
      const app = createApp({ apiKeyLookup: async () => record });
      const response = await app.inject({
        method: "GET",
        url: "/tenant/me",
        headers: { "x-api-key": "ngw_live_test" }
      });
      expect(response.statusCode).toBe(401);
      await app.close();
    }
  });

  it("requires administrator authentication for management routes", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/admin/tenants/tenant-1" });
    expect([401, 503]).toContain(response.statusCode);
    await app.close();
  });

  it("requires administrator authentication for the dashboard status endpoint", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/admin/status" });
    expect([401, 503]).toContain(response.statusCode);
    await app.close();
  });

  it("requires administrator authentication for the tenant directory", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/admin/tenants" });
    expect([401, 503]).toContain(response.statusCode);
    await app.close();
  });

  it("serializes application errors as 400 responses", async () => {
    const app = createApp();
    app.get("/test/application-error", async () => {
      throw new HttpError(400, "BAD_REQUEST", "Invalid application input");
    });
    const response = await app.inject({ method: "GET", url: "/test/application-error" });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("BAD_REQUEST");
    await app.close();
  });

  it("serializes unexpected errors as 500 without stack traces", async () => {
    const app = createApp();
    app.get("/test/internal-error", async () => {
      throw new Error("database password=secret");
    });
    const response = await app.inject({ method: "GET", url: "/test/internal-error" });
    expect(response.statusCode).toBe(500);
    expect(response.json().error.message).not.toContain("database");
    expect(JSON.stringify(response.json())).not.toContain("stack");
    await app.close();
  });

  it("returns 429 when the distributed rate limit is exceeded", async () => {
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: false,
        count: 101,
        remaining: 0,
        resetSeconds: 30
      }),
      ratePolicyLookup: async () => ({ requests: 100, windowSec: 60 })
    });
    const response = await app.inject({
      method: "GET",
      url: "/limited",
      headers: { "x-api-key": "ngw_live_test" }
    });
    expect(response.statusCode).toBe(429);
    expect(response.headers["retry-after"]).toBe("30");
    await app.close();
  });

  it("fails closed with 503 when Redis rate limiting fails", async () => {
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => {
        throw new Error("Redis unavailable");
      },
      ratePolicyLookup: async () => ({ requests: 100, windowSec: 60 })
    });
    const response = await app.inject({
      method: "GET",
      url: "/limited",
      headers: { "x-api-key": "ngw_live_test" }
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
  });

  it("forwards a GET request to a local upstream without the API key", async () => {
    const remotePorts: number[] = [];
    const upstream = createServer((request, response) => {
      if (request.socket.remotePort) {
        remotePorts.push(request.socket.remotePort);
      }
      let body = "";
      request.on("data", (chunk) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({
          method: request.method,
          url: request.url,
          apiKey: request.headers["x-api-key"] ?? null,
          adminKey: request.headers["x-admin-key"] ?? null,
          message: "transformed",
          secret: "hidden",
          body
        }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Local upstream did not bind");
    }

    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-1",
        tenantId: "tenant-1",
        tenant: { id: "tenant-1", slug: "tenant-a", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => ({ requests: 100, windowSec: 60 }),
      routeLookup: async () => ({
        publicPath: "/echo",
        methods: ["GET"],
        responseTransform: {
          removeHeaders: [],
          removeFields: ["secret"],
          renameFields: { message: "title" }
        },
        upstream: {
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });

    const response = await app.inject({
      method: "GET",
      url: "/echo?value=hello",
      headers: {
        "x-api-key": "ngw_live_test",
        "x-admin-key": "admin-secret-must-not-forward"
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().url).toBe("/echo?value=hello");
    expect(response.json().apiKey).toBeNull();
    expect(response.json().adminKey).toBeNull();
    expect(response.json().title).toBe("transformed");
    expect(response.json().message).toBeUndefined();
    expect(response.json().secret).toBeUndefined();
    const secondResponse = await app.inject({
      method: "GET",
      url: "/echo?value=again",
      headers: { "x-api-key": "ngw_live_test" }
    });
    expect(secondResponse.statusCode).toBe(200);
    expect(remotePorts).toHaveLength(2);
    expect(remotePorts[1]).toBe(remotePorts[0]);
    await app.close();
    await new Promise<void>((resolve, reject) => {
      upstream.close((error) => error ? reject(error) : resolve());
    });
  }, 15000);

  it("caches eligible JSON GET responses by tenant credential and URL", async () => {
    let upstreamRequests = 0;
    const cache = new Map<string, string>();
    const upstream = createServer((_request, response) => {
      upstreamRequests += 1;
      response.setHeader("content-type", "application/json");
      response.setHeader("cache-control", "public, max-age=60");
      response.end(JSON.stringify({ version: upstreamRequests }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Local upstream did not bind");
    }

    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-cache",
        tenantId: "tenant-cache",
        tenant: { id: "tenant-cache", slug: "tenant-cache", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      cacheGet: async (key) => cache.get(key) ?? null,
      cacheSet: async (key, value) => {
        cache.set(key, value);
      },
      routeLookup: async () => ({
        publicPath: "/cached",
        methods: ["GET"],
        cacheTtlSeconds: 60,
        upstream: {
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });
    try {
      const first = await app.inject({
        method: "GET",
        url: "/cached?scope=one",
        headers: { "x-api-key": "ngw_live_test" }
      });
      await vi.waitFor(() => expect(cache.size).toBe(1));
      const second = await app.inject({
        method: "GET",
        url: "/cached?scope=one",
        headers: { "x-api-key": "ngw_live_test" }
      });
      expect(first.headers["x-nexus-cache"]).toBe("MISS");
      expect(second.headers["x-nexus-cache"]).toBe("HIT");
      expect(first.json()).toEqual({ version: 1 });
      expect(second.json()).toEqual({ version: 1 });
      expect(upstreamRequests).toBe(1);
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 15000);

  it("keeps authenticated requests on the signed sticky upstream", async () => {
    const requestCounts = [0, 0];
    const upstreams = requestCounts.map((_, index) => createServer((_request, response) => {
      requestCounts[index] += 1;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ server: index }));
    }));
    await Promise.all(upstreams.map((server) =>
      new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    ));
    const addresses = upstreams.map((server) => server.address());
    if (addresses.some((address) => !address || typeof address === "string")) {
      throw new Error("Sticky-session test upstream did not bind");
    }
    const ports = addresses.map((address) => {
      if (!address || typeof address === "string") {
        throw new Error("Sticky-session test upstream did not bind");
      }
      return address.port;
    });
    const app = createApp({
      stickySessionSecret: "a-test-secret-long-enough-for-signing",
      apiKeyLookup: async () => ({
        id: "key-sticky",
        tenantId: "tenant-sticky",
        tenant: { id: "tenant-sticky", slug: "tenant-sticky", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/sticky",
        methods: ["GET"],
        balancingStrategy: "STICKY_SESSION",
        upstream: null,
        upstreams: ports.map((port, index) => ({
          id: `sticky-${index}`,
          baseUrl: `http://127.0.0.1:${port}`,
          timeoutMs: 5000,
          healthy: true,
          weight: 1
        }))
      })
    });
    try {
      const first = await app.inject({
        method: "GET",
        url: "/sticky",
        headers: { "x-api-key": "ngw_live_test" }
      });
      const cookie = String(first.headers["set-cookie"]).split(";")[0];
      const second = await app.inject({
        method: "GET",
        url: "/sticky",
        headers: {
          "x-api-key": "ngw_live_test",
          cookie
        }
      });
      expect(second.json()).toEqual(first.json());
      expect(requestCounts[first.json().server]).toBe(2);
      expect(requestCounts[1 - first.json().server]).toBe(0);
    } finally {
      await app.close();
      await Promise.all(upstreams.map((server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        })
      ));
    }
  }, 15000);

  it("routes canary traffic according to configured upstream weights", async () => {
    const requestCounts = [0, 0];
    const upstreams = requestCounts.map((_, index) => createServer((_request, response) => {
      requestCounts[index] += 1;
      response.end(String(index));
    }));
    await Promise.all(upstreams.map((server) =>
      new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    ));
    const ports = upstreams.map((server) => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Canary test upstream did not bind");
      }
      return address.port;
    });
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-canary",
        tenantId: "tenant-canary",
        tenant: { id: "tenant-canary", slug: "tenant-canary", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/canary",
        methods: ["GET"],
        balancingStrategy: "CANARY",
        upstream: null,
        upstreams: ports.map((port, index) => ({
          id: `canary-${index}`,
          baseUrl: `http://127.0.0.1:${port}`,
          timeoutMs: 5000,
          healthy: true,
          weight: index === 0 ? 3 : 1
        }))
      })
    });
    try {
      for (let request = 0; request < 8; request += 1) {
        const response = await app.inject({
          method: "GET",
          url: "/canary",
          headers: { "x-api-key": "ngw_live_test" }
        });
        expect(response.statusCode).toBe(200);
      }
      expect(requestCounts).toEqual([6, 2]);
    } finally {
      await app.close();
      await Promise.all(upstreams.map((server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        })
      ));
    }
  }, 15000);

  it("sends blue-green routes only to the configured active upstream", async () => {
    const requestCounts = [0, 0];
    let activeUpstreamId = "blue";
    const upstreams = requestCounts.map((_, index) => createServer((_request, response) => {
      requestCounts[index] += 1;
      response.end(index === 0 ? "blue" : "green");
    }));
    await Promise.all(upstreams.map((server) =>
      new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    ));
    const ports = upstreams.map((server) => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Blue-green test upstream did not bind");
      }
      return address.port;
    });
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-blue-green",
        tenantId: "tenant-blue-green",
        tenant: { id: "tenant-blue-green", slug: "tenant-blue-green", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/deployment",
        methods: ["GET"],
        balancingStrategy: "BLUE_GREEN",
        activeUpstreamId,
        upstream: null,
        upstreams: ports.map((port, index) => ({
          id: index === 0 ? "blue" : "green",
          baseUrl: `http://127.0.0.1:${port}`,
          timeoutMs: 5000,
          healthy: true,
          weight: 1
        }))
      })
    });
    try {
      const blue = await app.inject({
        method: "GET",
        url: "/deployment",
        headers: { "x-api-key": "ngw_live_test" }
      });
      activeUpstreamId = "green";
      const green = await app.inject({
        method: "GET",
        url: "/deployment",
        headers: { "x-api-key": "ngw_live_test" }
      });
      expect(blue.body).toBe("blue");
      expect(green.body).toBe("green");
      expect(requestCounts).toEqual([1, 1]);
    } finally {
      await app.close();
      await Promise.all(upstreams.map((server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        })
      ));
    }
  }, 15000);

  it("retries configured idempotent upstream requests but never replays POST", async () => {
    let getAttempts = 0;
    let postAttempts = 0;
    const upstream = createServer((request, response) => {
      if (request.method === "GET") {
        getAttempts += 1;
        response.statusCode = getAttempts === 1 ? 502 : 200;
      } else {
        postAttempts += 1;
        response.statusCode = 502;
      }
      response.end("upstream");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Retry test upstream did not bind");
    }
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-retry",
        tenantId: "tenant-retry",
        tenant: { id: "tenant-retry", slug: "tenant-retry", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/retry",
        methods: ["GET", "POST"],
        retryCount: 1,
        upstream: {
          id: "retry-upstream",
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });
    try {
      const get = await app.inject({
        method: "GET",
        url: "/retry",
        headers: { "x-api-key": "ngw_live_test" }
      });
      const post = await app.inject({
        method: "POST",
        url: "/retry",
        headers: { "x-api-key": "ngw_live_test" },
        payload: { value: "not replayed" }
      });
      expect(get.statusCode).toBe(200);
      expect(getAttempts).toBe(2);
      expect(post.statusCode).toBe(502);
      expect(postAttempts).toBe(1);
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 15000);

  it("requires a valid time-bound signature for protected routes", async () => {
    const upstream = createServer((_request, response) => response.end("signed"));
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Request-signing test upstream did not bind");
    }
    const apiKey = "ngw_live_test";
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-signed",
        tenantId: "tenant-signed",
        tenant: { id: "tenant-signed", slug: "tenant-signed", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/signed",
        methods: ["POST"],
        requireRequestSignature: true,
        upstream: {
          id: "signed-upstream",
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = { amount: 2 };
    const signature = createRequestSignature(apiKey, timestamp, "POST", "/signed", payload);
    try {
      const missing = await app.inject({
        method: "POST",
        url: "/signed",
        headers: { "x-api-key": apiKey },
        payload
      });
      const invalid = await app.inject({
        method: "POST",
        url: "/signed",
        headers: {
          "x-api-key": apiKey,
          "x-nexus-timestamp": timestamp,
          "x-nexus-signature": signature
        },
        payload: { amount: 3 }
      });
      const valid = await app.inject({
        method: "POST",
        url: "/signed",
        headers: {
          "x-api-key": apiKey,
          "x-nexus-timestamp": timestamp,
          "x-nexus-signature": signature
        },
        payload
      });
      expect(missing.statusCode).toBe(401);
      expect(invalid.statusCode).toBe(401);
      expect(valid.statusCode).toBe(200);
      expect(valid.body).toBe("signed");
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 15000);

  it("returns 400 when required body data is missing", async () => {
    const app = createApp();
    app.post(
      "/test/required",
      {
        preHandler: async (request) => {
          z.object({ name: z.string().min(1) }).parse(request.body);
        }
      },
      async () => ({ success: true, data: {} })
    );
    const response = await app.inject({
      method: "POST",
      url: "/test/required",
      payload: {}
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("propagates correlation IDs on responses and to upstream services", async () => {
    const seenHeaders: Array<{ correlationId?: string; requestId?: string }> = [];
    const upstream = createServer((request, response) => {
      seenHeaders.push({
        correlationId: typeof request.headers["x-correlation-id"] === "string"
          ? request.headers["x-correlation-id"]
          : undefined,
        requestId: typeof request.headers["x-request-id"] === "string"
          ? request.headers["x-request-id"]
          : undefined
      });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Correlation test upstream did not bind");
    }
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-corr",
        tenantId: "tenant-corr",
        tenant: { id: "tenant-corr", slug: "tenant-corr", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async () => ({
        publicPath: "/corr",
        methods: ["GET"],
        upstream: {
          id: "corr-upstream",
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });
    try {
      const provided = await app.inject({
        method: "GET",
        url: "/corr",
        headers: {
          "x-api-key": "ngw_live_test",
          "x-correlation-id": "trace-corr-42"
        }
      });
      expect(provided.statusCode).toBe(200);
      expect(provided.headers["x-correlation-id"]).toBe("trace-corr-42");
      expect(provided.headers["x-request-id"]).toBe("trace-corr-42");
      expect(seenHeaders[0]).toEqual({
        correlationId: "trace-corr-42",
        requestId: "trace-corr-42"
      });

      const generated = await app.inject({
        method: "GET",
        url: "/health"
      });
      expect(generated.statusCode).toBe(200);
      expect(generated.headers["x-correlation-id"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
      expect(generated.headers["x-request-id"]).toBe(generated.headers["x-correlation-id"]);
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 15000);

  it("streams SSE responses without gzip buffering and compresses large streamed JSON", async () => {
    const ssePayload = `data: ${"event-chunk-".repeat(120)}\n\n`;
    const jsonPayload = JSON.stringify({ data: "streamed-json-".repeat(120) });
    const upstream = createServer((request, response) => {
      if (request.url === "/stream/sse") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(ssePayload.slice(0, 60));
        setTimeout(() => {
          response.end(ssePayload.slice(60));
        }, 10);
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.write(jsonPayload.slice(0, 60));
      setTimeout(() => {
        response.end(jsonPayload.slice(60));
      }, 10);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") {
      throw new Error("Streaming test upstream did not bind");
    }
    const app = createApp({
      apiKeyLookup: async () => ({
        id: "key-stream",
        tenantId: "tenant-stream",
        tenant: { id: "tenant-stream", slug: "tenant-stream", active: true },
        revokedAt: null,
        expiresAt: null
      }),
      redisConsume: async () => ({
        allowed: true,
        count: 1,
        remaining: 99,
        resetSeconds: 60
      }),
      ratePolicyLookup: async () => null,
      routeLookup: async (_tenantId, publicPath) => ({
        publicPath,
        methods: ["GET"],
        upstream: {
          id: "stream-upstream",
          baseUrl: `http://127.0.0.1:${address.port}`,
          timeoutMs: 5000,
          healthy: true
        }
      })
    });
    try {
      const sse = await app.inject({
        method: "GET",
        url: "/stream/sse",
        headers: {
          "x-api-key": "ngw_live_test",
          "accept-encoding": "gzip"
        }
      });
      expect(sse.statusCode).toBe(200);
      expect(sse.headers["content-encoding"]).toBeUndefined();
      expect(sse.body).toBe(ssePayload);

      const streamedJson = await app.inject({
        method: "GET",
        url: "/stream/json",
        headers: {
          "x-api-key": "ngw_live_test",
          "accept-encoding": "gzip"
        }
      });
      expect(streamedJson.statusCode).toBe(200);
      expect(streamedJson.headers["content-encoding"]).toBe("gzip");
      expect(gunzipSync(streamedJson.rawPayload).toString("utf8")).toBe(jsonPayload);
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => error ? reject(error) : resolve());
      });
    }
  }, 15000);

  it("supports HttpOnly cookie sessions for admin login, role status, and logout", async () => {
    const app = createApp({
      adminCredentials: [
        { id: "viewer-user", key: "viewer-session-key-123456", role: "viewer" }
      ],
      adminSessionSecret: "test-cookie-secret-0123456789012345"
    });
    const login = await app.inject({
      method: "POST",
      url: "/admin/login",
      payload: { key: "viewer-session-key-123456" }
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().data).toEqual({
      authenticated: true,
      role: "viewer",
      actor: "viewer-user"
    });
    const setCookie = String(login.headers["set-cookie"]);
    expect(setCookie).toContain("HttpOnly");
    const cookie = setCookie.split(";")[0];

    const session = await app.inject({
      method: "GET",
      url: "/admin/session",
      headers: { cookie }
    });
    expect(session.json().data).toEqual({
      authenticated: true,
      role: "viewer",
      actor: "viewer-user"
    });

    const status = await app.inject({
      method: "GET",
      url: "/admin/status",
      headers: { cookie }
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.role).toBe("viewer");

    const forbidden = await app.inject({
      method: "POST",
      url: "/admin/tenants",
      headers: { cookie },
      payload: { name: "Blocked", slug: "blocked" }
    });
    expect(forbidden.statusCode).toBe(403);

    const logout = await app.inject({
      method: "POST",
      url: "/admin/logout"
    });
    expect(logout.statusCode).toBe(200);
    expect(String(logout.headers["set-cookie"])).toContain("Max-Age=0");
    await app.close();
  });

  it("allows credentials on explicitly allowlisted CORS origins", async () => {
    const app = createApp({ corsOrigins: ["https://console.example.com"] });
    const response = await app.inject({
      method: "OPTIONS",
      url: "/admin/login",
      headers: {
        origin: "https://console.example.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type"
      }
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    await app.close();
  });

  it("protects tenant self-service portal routes behind tenant authentication", async () => {
    const app = createApp();
    for (const url of [
      "/tenant/routes",
      "/tenant/analytics",
      "/tenant/request-logs",
      "/tenant/rate-limit",
      "/tenant/api-keys"
    ]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(401);
    }
    await app.close();
  });
});
