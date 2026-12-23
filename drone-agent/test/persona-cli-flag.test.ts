/**
 * @vitest-environment node
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  createDefaultAgentConfig,
  type DronePersonaProvider,
  type DronePlugin,
} from 'drone-core';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { personaPlugin } from '../src/plugins/persona/index.js';
import {
  clearRejectedPersonas,
  loadPersonasFromDir,
} from '../src/plugins/persona/loader.js';

import { createTestEngine, silentLogger } from './helpers.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMockProvider(
  personas: { id: string; name: string }[]
): DronePersonaProvider {
  const map = new Map(personas.map(p => [p.id, p]));
  return {
    id: 'test-provider',
    precedence: 10,
    getPersonas: () =>
      Array.from(map.values()).map(p => ({
        id: p.id,
        name: p.name,
        description: `Description for ${p.name}`,
      })),
    getPersona: (id: string) => {
      const p = map.get(id);
      if (!p) return undefined;
      return {
        id: p.id,
        name: p.name,
        description: `Description for ${p.name}`,
      };
    },
    reloadPersonas: async () => {},
  };
}

const swarmStub: DronePlugin = {
  metadata: {
    id: 'swarm',
    name: 'Swarm',
    version: '0.0.0-test',
    description: 'stub',
  },
  register: async () => {},
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('--persona CLI flag', () => {
  it('exposes _runtime capability even without subagent plugin enabled', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: {
        persona: 'coder',
      },
    });
    await engine.initialize();

    // The _runtime capability should be available even though subagent
    // is not enabled
    const runtime = engine.getCapability<{ persona?: string }>('_runtime');
    expect(runtime).toBeDefined();
    expect(runtime?.persona).toBe('coder');
  });

  it('activates persona from --persona flag via onSessionStart', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: {
        persona: 'coder',
      },
    });
    await engine.initialize();

    // Register a mock provider with personas
    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    expect(personaCap).toBeDefined();
    personaCap!.registerProvider(
      makeMockProvider([{ id: 'coder', name: 'Coder' }])
    );
    await personaCap!.reloadPersonas();

    // Before onSessionStart, no persona should be active
    expect(personaCap!.getActivePersona()).toBeNull();

    // Run onSessionStart hooks — this should activate the persona
    await engine.runHooks('onSessionStart');

    const active = personaCap!.getActivePersona();
    expect(active).not.toBeNull();
    expect(active!.id).toBe('coder');
    expect(active!.name).toBe('Coder');
  });

  it('activates persona from --persona flag even when provider registers after onPluginsLoaded', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: {
        persona: 'swarm-persona',
      },
    });
    await engine.initialize();

    // Simulate a swarm-like provider that registers after onPluginsLoaded
    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    expect(personaCap).toBeDefined();

    // Run onPluginsLoaded first (swarm registers its providers here)
    await engine.runHooks('onPluginsLoaded');

    // Now register a provider (simulating swarm's onPluginsLoaded)
    personaCap!.registerProvider(
      makeMockProvider([{ id: 'swarm-persona', name: 'Swarm Persona' }])
    );
    await personaCap!.reloadPersonas();

    // Now run onSessionStart — the persona should be found and activated
    await engine.runHooks('onSessionStart');

    const active = personaCap!.getActivePersona();
    expect(active).not.toBeNull();
    expect(active!.id).toBe('swarm-persona');
    expect(active!.name).toBe('Swarm Persona');
  });

  it('falls back to config.activePersona when --persona is not provided', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    config.activePersona = 'planner';
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      // No runtimeOptions.persona
    });
    await engine.initialize();

    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    expect(personaCap).toBeDefined();
    personaCap!.registerProvider(
      makeMockProvider([
        { id: 'coder', name: 'Coder' },
        { id: 'planner', name: 'Planner' },
      ])
    );
    await personaCap!.reloadPersonas();

    // Run onSessionStart — should activate planner from config
    await engine.runHooks('onSessionStart');

    const active = personaCap!.getActivePersona();
    expect(active).not.toBeNull();
    expect(active!.id).toBe('planner');
  });

  it('--persona flag takes precedence over config.activePersona', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    config.activePersona = 'planner';
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: {
        persona: 'coder',
      },
    });
    await engine.initialize();

    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    expect(personaCap).toBeDefined();
    personaCap!.registerProvider(
      makeMockProvider([
        { id: 'coder', name: 'Coder' },
        { id: 'planner', name: 'Planner' },
      ])
    );
    await personaCap!.reloadPersonas();

    // Run onSessionStart — should activate coder (from --persona), not planner
    await engine.runHooks('onSessionStart');

    const active = personaCap!.getActivePersona();
    expect(active).not.toBeNull();
    expect(active!.id).toBe('coder');
  });

  it('throws when an explicit --persona id is not found', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: {
        persona: 'nonexistent',
      },
    });
    await engine.initialize();

    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    expect(personaCap).toBeDefined();
    personaCap!.registerProvider(
      makeMockProvider([{ id: 'coder', name: 'Coder' }])
    );
    await personaCap!.reloadPersonas();

    // An explicit --persona that will not resolve aborts startup.
    await expect(engine.runHooks('onSessionStart')).rejects.toThrow(
      /persona "nonexistent" not found/
    );

    const active = personaCap!.getActivePersona();
    expect(active).toBeNull();
  });

  it('names the swarm-plugin fix when the explicit persona misses and swarm is disabled', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
      runtimeOptions: { persona: 'nonexistent' },
    });
    await engine.initialize();

    await expect(engine.runHooks('onSessionStart')).rejects.toThrow(
      /WITHOUT swarm connectivity/
    );
  });

  it('warns (does not throw) for a missing DRONE_PERSONA env persona', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    const previous = process.env.DRONE_PERSONA;
    process.env.DRONE_PERSONA = 'nonexistent';
    try {
      const engine = createTestEngine({
        plugins: [personaPlugin],
        config,
        // No runtimeOptions.persona — the env fallback applies.
      });
      await engine.initialize();

      const personaCap = engine.getCapability<{
        registerProvider: (p: DronePersonaProvider) => void;
        reloadPersonas: () => Promise<void>;
        getActivePersona: () => { id: string; name: string } | null;
      }>('persona');
      personaCap!.registerProvider(
        makeMockProvider([{ id: 'coder', name: 'Coder' }])
      );
      await personaCap!.reloadPersonas();

      await expect(engine.runHooks('onSessionStart')).resolves.toBeUndefined();
      expect(personaCap!.getActivePersona()).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.DRONE_PERSONA;
      else process.env.DRONE_PERSONA = previous;
    }
  });

  it('warns (does not throw) for a missing config.activePersona', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true };
    config.activePersona = 'nonexistent';
    const engine = createTestEngine({
      plugins: [personaPlugin],
      config,
    });
    await engine.initialize();

    const personaCap = engine.getCapability<{
      registerProvider: (p: DronePersonaProvider) => void;
      reloadPersonas: () => Promise<void>;
      getActivePersona: () => { id: string; name: string } | null;
    }>('persona');
    personaCap!.registerProvider(
      makeMockProvider([{ id: 'coder', name: 'Coder' }])
    );
    await personaCap!.reloadPersonas();

    await expect(engine.runHooks('onSessionStart')).resolves.toBeUndefined();
    expect(personaCap!.getActivePersona()).toBeNull();
  });

  it('uses the swarm-present branch when swarm is enabled', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = { persona: true, swarm: true };
    const engine = createTestEngine({
      plugins: [personaPlugin, swarmStub],
      config,
      runtimeOptions: { persona: 'nonexistent' },
    });
    await engine.initialize();

    await expect(engine.runHooks('onSessionStart')).rejects.toThrow(
      /Swarm personas are loaded/
    );
  });
});

describe('--persona CLI flag naming a refused persona (BUG-008)', () => {
  afterEach(() => {
    clearRejectedPersonas();
  });

  it('names the frontmatter reason when the explicit persona was refused', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-refused-'));
    try {
      const personaDir = path.join(dir, 'personas');
      await mkdir(path.join(personaDir, 'broken'), { recursive: true });
      await writeFile(
        path.join(personaDir, 'broken', 'persona.md'),
        ['---', 'name: broken', 'tools:', '  - file__*', 'Body, no close'].join(
          '\n'
        ),
        'utf-8'
      );
      await loadPersonasFromDir(personaDir, 'project', silentLogger());

      const config = createDefaultAgentConfig();
      config.enabledPlugins = { persona: true };
      const engine = createTestEngine({
        plugins: [personaPlugin],
        config,
        runtimeOptions: { persona: 'broken' },
      });
      await engine.initialize();

      await expect(engine.runHooks('onSessionStart')).rejects.toThrow(
        /persona "broken" could not be loaded: .*never closes/
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
