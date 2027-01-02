import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { workspaceAliases } from './vitest.shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'react',
  },
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    include: [
      'drone-core/test/**/*.test.ts',
      'drone-common/test/**/*.test.ts',
      'drone-agent/test/**/*.test.ts',
      'drone-agent/test/**/*.test.tsx',
      'drone-beacon/test/**/*.test.ts',
      'drone-coordinator/test/**/*.test.ts',
      'drone-swarm-common/test/**/*.test.ts',
      'drone-swarm/test/**/*.test.ts',
      'drone-gateway/test/**/*.test.ts',
      'mcp-swarm/test/**/*.test.ts',
      'drone-swarm-project/test/**/*.test.ts',
      'scripts/vm/config.test.ts',
      'scripts/vm/diagnose.test.ts',
      'scripts/vm/verify.test.ts',
      ...(process.env.RUN_VM_TESTS === '1'
        ? ['scripts/vm/runner/**/*.test.ts']
        : []),
    ],
    // Exclude integration tests that require external services:
    // - Docker: e2e-swarm, coordinator-sync, spawn, inter-agent, agent-beacon
    // - LLM: subagent/dispatch (requires LLM to follow subagent__return instruction)
    exclude: [
      '**/e2e-swarm.test.ts',
      '**/coordinator-sync.test.ts',
      'drone-agent/test/spawn.test.ts',
      '**/inter-agent.test.ts',
      '**/agent-beacon.test.ts',
      '**/subagent/dispatch.test.ts',
    ],
    environment: 'node',
    setupFiles: ['drone-agent/test/setup-color.ts'],
    globals: false,
    // Force single fork to avoid hanging on process cleanup
    pool: 'forks',
    maxWorkers: 1,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'drone-core/src/**/*.ts',
        'drone-common/src/**/*.ts',
        'drone-agent/src/**/*.ts',
        'drone-beacon/src/**/*.ts',
        'drone-coordinator/src/**/*.ts',
        'drone-swarm-common/src/**/*.ts',
        'drone-swarm/src/**/*.ts',
        'drone-gateway/src/**/*.ts',
        'mcp-swarm/src/**/*.ts',
        'drone-swarm-project/src/**/*.ts',
      ],
      exclude: [
        'drone-agent/src/tui/**',
        'drone-agent/src/index.ts',
        '**/*.d.ts',
      ],
    },
  },
});
