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
