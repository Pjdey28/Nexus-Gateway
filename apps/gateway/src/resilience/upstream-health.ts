import { logger } from "@nexus/logger";

export interface HealthCheckTarget {
  id: string;
  baseUrl: string;
  healthCheckPath: string;
  healthy: boolean;
}

export interface UpstreamHealthMonitorOptions {
  listTargets: () => Promise<HealthCheckTarget[]>;
  updateHealth: (id: string, healthy: boolean) => Promise<void>;
  intervalMs: number;
  timeoutMs: number;
  fetch?: typeof globalThis.fetch;
}

export class UpstreamHealthMonitor {
  private readonly fetcher: typeof globalThis.fetch;
  private readonly failures = new Map<string, number>();
  private interval: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly options: UpstreamHealthMonitorOptions) {
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  start(): void {
    if (this.interval) {
      return;
    }
    this.interval = setInterval(() => {
      void this.check();
    }, this.options.intervalMs);
    this.interval.unref();
    void this.check();
  }

  async close(): Promise<void> {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    await this.running;
  }

  private check(): Promise<void> {
    if (this.running) {
      return this.running;
    }
    this.running = this.checkTargets()
      .catch((error: unknown) => {
        logger.error({ err: error }, "Failed to discover upstream health targets");
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async checkTargets(): Promise<void> {
    const targets = await this.options.listTargets();
    let cursor = 0;
    const concurrency = Math.min(10, targets.length);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (cursor < targets.length) {
        const target = targets[cursor];
        cursor += 1;
        if (target) {
          await this.checkTarget(target);
        }
      }
    }));
  }

  private async checkTarget(target: HealthCheckTarget): Promise<void> {
    let healthy = false;
    try {
      const base = new URL(target.baseUrl);
      base.pathname = `${base.pathname.replace(/\/$/, "")}${target.healthCheckPath}`;
      const response = await this.fetcher(base, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.options.timeoutMs)
      });
      healthy = response.status >= 200 && response.status < 300;
      await response.body?.cancel();
    } catch {
      healthy = false;
    }

    if (healthy) {
      this.failures.delete(target.id);
      if (!target.healthy) {
        await this.persistHealth(target.id, true);
      }
      return;
    }

    const failures = (this.failures.get(target.id) ?? 0) + 1;
    this.failures.set(target.id, failures);
    if (target.healthy && failures >= 2) {
      await this.persistHealth(target.id, false);
    }
  }

  private async persistHealth(id: string, healthy: boolean): Promise<void> {
    try {
      await this.options.updateHealth(id, healthy);
      logger.info({ upstreamId: id, healthy }, "Upstream health changed");
    } catch (error) {
      logger.error({ err: error, upstreamId: id }, "Could not persist upstream health");
    }
  }
}
