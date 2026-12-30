export interface LoadBalancingTarget {
  id: string;
  baseUrl: string;
  timeoutMs: number;
  healthy: boolean;
  weight: number;
}

const roundRobinCounters = new Map<string, number>();
const weightedCurrent = new Map<string, Map<string, number>>();
const activeConnections = new Map<string, number>();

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

export function selectWeightedRoundRobin(
  routeKey: string,
  targets: LoadBalancingTarget[]
): LoadBalancingTarget | undefined {
  if (targets.length === 0) {
    return undefined;
  }

  const activeIds = new Set(targets.map((target) => target.id));
  const current = weightedCurrent.get(routeKey) ?? new Map<string, number>();
  for (const id of current.keys()) {
    if (!activeIds.has(id)) {
      current.delete(id);
    }
  }
  let totalWeight = 0;
  let selected = targets[0];
  let highest = Number.NEGATIVE_INFINITY;
  for (const target of targets) {
    const weight = Math.max(1, target.weight);
    totalWeight += weight;
    const nextWeight = (current.get(target.id) ?? 0) + weight;
    current.set(target.id, nextWeight);
    if (nextWeight > highest) {
      selected = target;
      highest = nextWeight;
    }
  }
  current.set(selected.id, (current.get(selected.id) ?? 0) - totalWeight);
  weightedCurrent.set(routeKey, current);
  return selected;
}

export function selectLeastConnections(
  targets: LoadBalancingTarget[]
): LoadBalancingTarget | undefined {
  return targets.reduce<LoadBalancingTarget | undefined>((selected, target) => {
    if (!selected) {
      return target;
    }
    return (activeConnections.get(target.id) ?? 0) <
      (activeConnections.get(selected.id) ?? 0)
      ? target
      : selected;
  }, undefined);
}

export function trackUpstreamConnection(targetId: string): () => void {
  activeConnections.set(targetId, (activeConnections.get(targetId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const remaining = (activeConnections.get(targetId) ?? 1) - 1;
    if (remaining === 0) {
      activeConnections.delete(targetId);
    } else {
      activeConnections.set(targetId, remaining);
    }
  };
}
