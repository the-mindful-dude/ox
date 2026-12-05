export type ServiceDependencyEdge = { serviceId: string; dependsOnServiceId: string };

export function wouldCreateServiceDependencyCycle(edges: ServiceDependencyEdge[], serviceId: string, dependsOnServiceId: string) {
  if (!serviceId || !dependsOnServiceId || serviceId === dependsOnServiceId) return true;
  const graph = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = graph.get(edge.serviceId) ?? [];
    targets.push(edge.dependsOnServiceId);
    graph.set(edge.serviceId, targets);
  }
  const pending = [dependsOnServiceId];
  const visited = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (current === serviceId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...(graph.get(current) ?? []));
  }
  return false;
}

export function getTransitiveServiceImpact(edges: ServiceDependencyEdge[], failedServiceId: string) {
  const reverse = new Map<string, string[]>();
  for (const edge of edges) {
    const dependents = reverse.get(edge.dependsOnServiceId) ?? [];
    dependents.push(edge.serviceId);
    reverse.set(edge.dependsOnServiceId, dependents);
  }
  const impacted = new Set<string>();
  const pending = [...(reverse.get(failedServiceId) ?? [])];
  while (pending.length) {
    const current = pending.pop()!;
    if (current === failedServiceId || impacted.has(current)) continue;
    impacted.add(current);
    pending.push(...(reverse.get(current) ?? []));
  }
  return [...impacted].sort();
}
