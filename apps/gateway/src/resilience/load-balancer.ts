export interface LoadBalancingTarget {
  id: string;
  baseUrl: string;
  timeoutMs: number;
  healthy: boolean;
  weight: number;
}

const roundRobinCounters = new Map<string, number>();

export function selectRoundRobin(
  routeKey: string,
  targets: LoadBalancingTarget[]
): LoadBalancingTarget | undefined {
  if (targets.length === 0) {
    return undefined;
  }
  const index = roundRobinCounters.get(routeKey) ?? 0;
  roundRobinCounters.set(routeKey, (index + 1) % targets.length);
  return targets[index % targets.length];
}

export function selectWeighted(
  targets: LoadBalancingTarget[],
  random: () => number = Math.random
): LoadBalancingTarget | undefined {
  if (targets.length === 0) {
    return undefined;
  }
  const total = targets.reduce((sum, target) => sum + Math.max(1, target.weight), 0);
  let cursor = random() * total;
  for (const target of targets) {
    cursor -= Math.max(1, target.weight);
    if (cursor < 0) {
      return target;
    }
  }
  return targets[targets.length - 1];
}
