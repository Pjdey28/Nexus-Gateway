import { describe, expect, it, vi } from "vitest";

const ping = vi.fn();
const set = vi.fn();
const get = vi.fn();
const del = vi.fn();
const quit = vi.fn();

vi.mock("ioredis", () => ({
  Redis: class MockRedis {
    status = "ready";
    ping = ping;
    set = set;
    get = get;
    del = del;
    quit = quit;
  },
  default: class MockRedis {}
}));

import { RedisClient } from "./client.js";

describe("RedisClient", () => {
  it("reports PONG from ping", async () => {
    ping.mockResolvedValue("PONG");
    const redis = new RedisClient({
      host: "localhost",
      port: 6379,
      tls: false,
      connectTimeoutMs: 1000
    });
    expect(await redis.healthCheck()).toBe(true);
  });

  it("sets, gets, and deletes values", async () => {
    set.mockResolvedValue("OK");
    get.mockResolvedValue("value");
    del.mockResolvedValue(1);
    const redis = new RedisClient({
      host: "localhost",
      port: 6379,
      tls: false,
      connectTimeoutMs: 1000
    });

    await redis.set("key", "value", 30);
    expect(set).toHaveBeenCalledWith("key", "value", "EX", 30);
    expect(await redis.get("key")).toBe("value");
    await redis.delete("key");
    expect(del).toHaveBeenCalledWith("key");
  });

  it("gracefully disconnects", async () => {
    quit.mockResolvedValue("OK");
    const redis = new RedisClient({
      host: "localhost",
      port: 6379,
      tls: false,
      connectTimeoutMs: 1000
    });
    await redis.disconnect();
    expect(quit).toHaveBeenCalled();
  });
});
