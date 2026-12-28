import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpError } from "@nexus/errors";
import { createApp } from "./app.js";

describe("gateway HTTP integration", () => {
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

  it("reports readiness when PostgreSQL and Redis are available", async () => {
    const app = createApp({
      databaseCheck: async () => true,
      redisCheck: async () => true
    });
    const response = await app.inject({ method: "GET", url: "/ready" });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ database: "ready", redis: "ready" });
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
});
