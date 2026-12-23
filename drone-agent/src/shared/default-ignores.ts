/**
 * Glob patterns excluded from file__glob and file__list results by default.
 * These are build output, dependency trees, and lockfiles that almost never
 * carry the answer the model is looking for, but blow past the result budget.
 */
export const DEFAULT_GLOB_IGNORES = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.git/**',
  '**/coverage/**',
  '**/*.tsbuildinfo',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
];
