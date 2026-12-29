export type RequestGeneration = {
  begin: () => number;
  isCurrent: (generation: number) => boolean;
  invalidate: () => number;
};

/** Prevents late asynchronous responses from replacing state owned by a newer request. */
export function createRequestGeneration(): RequestGeneration {
  let generation = 0;
  return {
    begin: () => ++generation,
    isCurrent: (candidate) => candidate === generation,
    invalidate: () => ++generation,
  };
}

/** Route confirmation after first-message creation is not a navigation reset. */
export function isConversationRouteChange(activeId: number | null, routeId: number | null): boolean {
  return activeId !== routeId;
}
