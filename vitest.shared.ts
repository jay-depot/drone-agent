import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/*
 * Vitest matches an alias by prefix and uses the first match. A subpath entry
 * must come before its base package. If the base entry comes first, it
 * swallows the subpath (ADR 189).
 */
export const workspaceAliases: Record<string, string> = {
  'drone-swarm-common/wiki-storage': path.join(
    rootDir,
    'drone-swarm-common/src/wiki-storage.ts'
  ),
  'drone-swarm-common/spawner': path.join(
    rootDir,
    'drone-swarm-common/src/spawner.ts'
  ),
  'drone-swarm-common/tls': path.join(rootDir, 'drone-swarm-common/src/tls.ts'),
  'drone-core': path.join(rootDir, 'drone-core/src/index.ts'),
  'drone-common': path.join(rootDir, 'drone-common/src/index.ts'),
  'drone-swarm-common': path.join(rootDir, 'drone-swarm-common/src/index.ts'),
};

export function createNodeTestConfig(options: {
  include: string[];
  exclude?: string[];
  setupFiles?: string[];
  jsx?: boolean;
}): ViteUserConfig {
  return defineConfig({
    ...(options.jsx
      ? { esbuild: { jsx: 'automatic', jsxImportSource: 'react' } }
      : {}),
    resolve: { alias: workspaceAliases },
    test: {
      include: options.include,
      ...(options.exclude ? { exclude: options.exclude } : {}),
      ...(options.setupFiles ? { setupFiles: options.setupFiles } : {}),
      environment: 'node',
      globals: false,
      pool: 'forks',
      maxWorkers: 1,
    },
  });
}
