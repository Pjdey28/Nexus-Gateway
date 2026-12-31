import { Redis } from "ioredis";

export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  tls: boolean;
  connectTimeoutMs: number;
}

export class RedisClient {
  readonly client: Redis;

  constructor(config: RedisConfig) {
    this.client = new Redis({
      host: config.host,
      port: config.port,
      password: config.password,
      tls: config.tls ? {} : undefined,
      connectTimeout: config.connectTimeoutMs,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true
    });
  }

  async connect(): Promise<void> {
    await this.client.connect();
  }

  async disconnect(): Promise<void> {
    if (this.client.status === "ready" || this.client.status === "connecting") {
      await this.client.quit();
    }
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === "PONG";
    } catch {
      return false;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) {
      await this.client.set(key, value, "EX", ttlSeconds);
    } else {
      await this.client.set(key, value);
    }
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async delete(key: string): Promise<void> {
    await this.client.del(key);
  }

  async deleteByPrefix(prefix: string): Promise<number> {
    let cursor = "0";
    let deleted = 0;
    const match = `${prefix}*`;
    do {
      const [nextCursor, keys] = await this.client.scan(cursor, "MATCH", match, "COUNT", 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.client.del(...keys);
      }
    } while (cursor !== "0");
    return deleted;
  }

  async healthCheck(): Promise<boolean> {
    return this.ping();
  }

  async consumeRateLimit(
    key: string,
    limit: number,
    windowSeconds: number
  ): Promise<{ allowed: boolean; count: number; remaining: number; resetSeconds: number }> {
    const lua = `
      local count = redis.call("INCR", KEYS[1])
      if count == 1 then
        redis.call("EXPIRE", KEYS[1], ARGV[2])
      end
      local ttl = redis.call("TTL", KEYS[1])
      if count > tonumber(ARGV[1]) then
        return {0, count, ttl}
      end
      return {1, count, ttl}
    `;
    const result = (await this.client.eval(
      lua,
      1,
      key,
      String(limit),
      String(windowSeconds)
    )) as [number, number, number];
    const count = Number(result[1]);
    const resetSeconds = Math.max(0, Number(result[2]));
    return {
      allowed: Number(result[0]) === 1,
      count,
      remaining: Math.max(0, limit - count),
      resetSeconds
    };
  }
}
