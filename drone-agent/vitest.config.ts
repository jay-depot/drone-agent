import { createNodeTestConfig } from '../vitest.shared.js';

export default createNodeTestConfig({
  include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  exclude: [
    '**/e2e-swarm.test.ts',
    '**/coordinator-sync.test.ts',
    'test/spawn.test.ts',
    '**/inter-agent.test.ts',
    '**/agent-beacon.test.ts',
    '**/subagent/dispatch.test.ts',
  ],
  setupFiles: ['test/setup-color.ts'],
  jsx: true,
});
