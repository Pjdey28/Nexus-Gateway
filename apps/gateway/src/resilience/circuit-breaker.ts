export type CircuitStateName = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitState {
  state: CircuitStateName;
  failures: number;
  openedAt: number | null;
}

export interface CircuitStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export class CircuitBreaker {
  constructor(
    private readonly storage: CircuitStorage,
    private readonly failureThreshold = 5,
    private readonly resetTimeoutMs = 30000,
    private readonly onStateChange?: (
      from: CircuitStateName,
      to: CircuitStateName,
      upstreamId: string
    ) => void
  ) {}

  private key(upstreamId: string): string {
    return `nexus:circuit:${upstreamId}`;
  }

  async allow(upstreamId: string): Promise<{ allowed: boolean; state: CircuitStateName }> {
    const raw = await this.storage.get(this.key(upstreamId));
    if (!raw) {
      return { allowed: true, state: "CLOSED" };
    }
    const state = JSON.parse(raw) as CircuitState;
    if (state.state === "OPEN") {
      if (state.openedAt && Date.now() - state.openedAt >= this.resetTimeoutMs) {
        await this.storage.set(
          this.key(upstreamId),
          JSON.stringify({ state: "HALF_OPEN", failures: state.failures, openedAt: state.openedAt }),
          60
        );
        this.onStateChange?.("OPEN", "HALF_OPEN", upstreamId);
        return { allowed: true, state: "HALF_OPEN" };
      }
      return { allowed: false, state: "OPEN" };
    }
    return { allowed: true, state: state.state };
  }

  async recordFailure(upstreamId: string): Promise<CircuitStateName> {
    const raw = await this.storage.get(this.key(upstreamId));
    const current = raw
      ? (JSON.parse(raw) as CircuitState)
      : { state: "CLOSED" as const, failures: 0, openedAt: null };
    const failures = current.failures + 1;
    if (failures >= this.failureThreshold || current.state === "HALF_OPEN") {
      await this.storage.set(
        this.key(upstreamId),
        JSON.stringify({ state: "OPEN", failures, openedAt: Date.now() }),
        60
      );
      this.onStateChange?.(current.state, "OPEN", upstreamId);
      return "OPEN";
    }
    await this.storage.set(
      this.key(upstreamId),
      JSON.stringify({ state: "CLOSED", failures, openedAt: null }),
      60
    );
    return "CLOSED";
  }

  async recordSuccess(upstreamId: string): Promise<void> {
    const raw = await this.storage.get(this.key(upstreamId));
    await this.storage.delete(this.key(upstreamId));
    if (raw) {
      const current = JSON.parse(raw) as CircuitState;
      this.onStateChange?.(current.state, "CLOSED", upstreamId);
    }
  }
}
