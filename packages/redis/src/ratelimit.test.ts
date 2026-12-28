import { describe, expect, it, vi } from "vitest";
import { RedisClient } from "./client.js";

vi.mock("ioredis", () => ({
  Redis: class MockRedis {
    status = "ready";
    eval = vi.fn().mockResolvedValue([1, 3, 42]);
  }
}));

describe("Redis rate limiting", () => {
  it("returns an allowed counter result", async () => {
    const redis = new RedisClient({
      host: "localhost",
      port: 6379,
      tls: false,
      connectTimeoutMs: 1000
    });
    const result = await redis.consumeRateLimit("nexus:test", 10, 60);
    expect(result).toEqual({
      allowed: true,
      count: 3,
      remaining: 7,
      resetSeconds: 42
    });
  });
});
