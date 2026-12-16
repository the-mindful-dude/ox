/**
 * Vitest-only replacement for Next.js's server-only marker package.
 * Server/client boundary enforcement is provided by Next.js during builds;
 * unit tests run in Node and must be able to import server modules directly.
 */
export {};
