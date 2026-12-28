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

  async healthCheck(): Promise<boolean> {
    return this.ping();
  }
}
