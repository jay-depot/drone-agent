/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import {
  createDefaultAgentConfig,
  toToolResultContent,
  type DroneLogger,
  type DronePersonaDefinition,
  type DronePersonaProvider,
  type DroneToolDefinition,
  type DroneToolDescriptor,
} from 'drone-core';

import { personaPlugin } from '../src/plugins/persona/index.js';
import { subagentPlugin } from '../src/plugins/subagent/plugin.js';
import { createTestEngine, createTestPlugin, silentLogger } from './helpers.js';

function makeDefaultMountedTool(name: string): DroneToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    defaultMounted: true,
    preventUnmount: true,
    execute: async () => 'done',
  };
}

function makePlainTool(name: string): DroneToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    execute: async () => 'done',
  };
}

function makeProvider(
  personas: DronePersonaDefinition[]
): DronePersonaProvider {
  const map = new Map(personas.map(p => [p.id, p]));
  return {
    id: 'test-provider',
    precedence: 10,
    getPersonas: () => Array.from(map.values()),
    getPersona: (id: string) => map.get(id),
    reloadPersonas: async () => {},
  };
}

type PersonaCapability = {
  registerProvider: (p: DronePersonaProvider) => void;
  reloadPersonas: () => Promise<void>;
  getFilteredTools: (tools: DroneToolDescriptor[]) => DroneToolDescriptor[];
};

function capturingLogger(warnings: string[]): DroneLogger {
  return {
    info: () => {},
    warn: (message: unknown) => {
      warnings.push(String(message));
    },
    error: () => {},
  };
}

async function createEngineWithPersona(
  personas: DronePersonaDefinition[],
  tools: DroneToolDefinition[],
  logger: DroneLogger
) {
  const config = createDefaultAgentConfig();
  config.enabledPlugins = { persona: true, extra: true };
  const engine = createTestEngine({
    plugins: [createTestPlugin({ id: 'extra', tools }), personaPlugin],
    config,
    logger,
  });
  await engine.initialize();

  const personaCap = engine.getCapability<PersonaCapability>('persona');
  personaCap!.registerProvider(makeProvider(personas));
  await personaCap!.reloadPersonas();
  return { engine, personaCap: personaCap! };
}

describe('defaultMounted tool fixtures', () => {
  it('mounts a defaultMounted tool at engine start', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { extra: true };
    const engine = createTestEngine({
      plugins: [
        createTestPlugin({
          id: 'extra',
          tools: [makeDefaultMountedTool('helper'), makePlainTool('plain')],
        }),
      ],
      config,
      logger: silentLogger(),
    });
    await engine.initialize();

    const mounted = engine.listTools();
    const names = mounted.map(t => t.name);
    expect(names).toContain('extra__helper');
    expect(names).not.toContain('extra__plain');

    const listed = JSON.parse(
      toToolResultContent(await engine.executeTool('runtime__list_tools', {}))
    ) as {
      tools: Array<{ name: string; mounted: boolean }>;
    };
    const helper = listed.tools.find(t => t.name === 'extra__helper');
    expect(helper?.mounted).toBe(true);
  });

  it('keeps a defaultMounted tool visible under an unmatched allowedTools list', async () => {
    const { engine, personaCap } = await createEngineWithPersona(
      [
        {
          id: 'coder',
          name: 'Coder',
          description: 'Coder',
          allowedTools: ['extra__plain'],
        },
      ],
      [makeDefaultMountedTool('helper'), makePlainTool('plain')],
      silentLogger()
    );

    await engine.executeTool('persona__select', { id: 'coder' });

    const filtered = personaCap
      .getFilteredTools(engine.listAllTools())
      .map(t => t.name);
    expect(filtered).toContain('extra__helper');
    expect(filtered).toContain('extra__plain');
  });

  it('does not unmount a defaultMounted tool during a persona sweep and logs no refusal', async () => {
    const warnings: string[] = [];
    const { engine } = await createEngineWithPersona(
      [
        {
          id: 'coder',
          name: 'Coder',
          description: 'Coder',
          allowedTools: ['extra__plain'],
        },
      ],
      [makeDefaultMountedTool('helper'), makePlainTool('plain')],
      capturingLogger(warnings)
    );

    await engine.executeTool('persona__select', { id: 'coder' });

    const names = engine.listTools().map(t => t.name);
    expect(names).toContain('extra__helper');
    expect(warnings.some(w => w.includes('refusing to unmount'))).toBe(false);
  });

  it('keeps subagent__return in the model tool list at subagent start without a mount call', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { subagent: true };
    const engine = createTestEngine({
      plugins: [subagentPlugin],
      config,
      logger: silentLogger(),
      runtimeOptions: { subagentId: 'subagent-test-123' },
    });
    await engine.initialize();

    const names = engine.listTools().map(t => t.name);
    expect(names).toContain('subagent__return');
  });
});
