import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultAgentConfig,
  PRECEDENCE_COORDINATOR,
  PRECEDENCE_SWARM,
  type DroneMacroProvider,
  type DroneMacrosCapability,
  type DronePluginRegistration,
} from 'drone-core';
import { createSwarmContext } from '../../../src/plugins/swarm/context.js';
import { registerMacroProviders } from '../../../src/plugins/swarm/providers.js';

function makeRegistration(warnings: string[]): DronePluginRegistration {
  return {
    logger: {
      info: () => {},
      warn: (msg: string) => warnings.push(msg),
      error: () => {},
    },
    getConfig: () => createDefaultAgentConfig(),
    request: () => undefined,
    listPlugins: () => [],
    listMountedTools: () => [],
  } as unknown as DronePluginRegistration;
}

function makeCtx(warnings: string[] = []) {
  return createSwarmContext(
    'http://beacon.test',
    'sess-1',
    makeRegistration(warnings),
    'ws://beacon.test/ws?agentId=sess-1',
    'beacon.test:3457'
  );
}

function captureMacrosCap(): {
  cap: DroneMacrosCapability;
  providers: DroneMacroProvider[];
} {
  const providers: DroneMacroProvider[] = [];
  const cap = {
    getMacros: () => [],
    getMacro: () => undefined,
    reloadMacros: async () => {},
    registerProvider: (p: DroneMacroProvider) => {
      providers.push(p);
    },
    unregisterProvider: () => {},
  } as DroneMacrosCapability;
  return { cap, providers };
}

function stubFetch(rows: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => rows }) as Response)
  );
}

const BEACON_MACRO = {
  id: 'local-macro',
  description: 'Beacon macro',
  body: '#! /beacon Beacon macro\n/persona list\n',
  scope: 'local',
};
const COORDINATOR_MACRO = {
  id: 'coord-macro',
  description: 'Coordinator macro',
  body: '#! /coord Coordinator macro\n/persona list\n',
  scope: 'coordinator',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('swarm macro providers', () => {
  it('splits rows by scope into the two maps', async () => {
    stubFetch([BEACON_MACRO, COORDINATOR_MACRO]);
    const ctx = makeCtx();
    const { cap, providers } = captureMacrosCap();
    registerMacroProviders(ctx, cap);

    await providers[0].reloadMacros();

    expect(ctx.beaconMacros.size).toBe(1);
    expect(ctx.coordinatorMacros.size).toBe(1);
    expect(ctx.beaconMacros.has('/beacon')).toBe(true);
    expect(ctx.coordinatorMacros.has('/coord')).toBe(true);
  });

  it('routes a coordinator row to coordinatorMacros and a local row to beaconMacros', async () => {
    stubFetch([BEACON_MACRO, COORDINATOR_MACRO]);
    const ctx = makeCtx();
    const { cap, providers } = captureMacrosCap();
    registerMacroProviders(ctx, cap);

    await providers[0].reloadMacros();

    expect(ctx.coordinatorMacros.get('/coord')?.source).toBe('coordinator');
    expect(ctx.beaconMacros.get('/beacon')?.source).toBe('beacon');
  });

  it('keys the map by the command with the leading slash', async () => {
    stubFetch([BEACON_MACRO]);
    const ctx = makeCtx();
    const { cap, providers } = captureMacrosCap();
    registerMacroProviders(ctx, cap);

    await providers[0].reloadMacros();

    expect([...ctx.beaconMacros.keys()]).toEqual(['/beacon']);
  });

  it('skips an invalid body with a warning while other rows still load', async () => {
    const warnings: string[] = [];
    stubFetch([
      BEACON_MACRO,
      { id: 'bad', description: '', body: 'not a macro', scope: 'local' },
      COORDINATOR_MACRO,
    ]);
    const ctx = makeCtx(warnings);
    const { cap, providers } = captureMacrosCap();
    registerMacroProviders(ctx, cap);

    await providers[0].reloadMacros();

    expect(ctx.beaconMacros.has('/beacon')).toBe(true);
    expect(ctx.coordinatorMacros.has('/coord')).toBe(true);
    expect(warnings.some(w => w.includes('bad'))).toBe(true);
  });

  it('registers two providers with swarm and coordinator precedence', () => {
    const ctx = makeCtx();
    const { cap, providers } = captureMacrosCap();
    registerMacroProviders(ctx, cap);

    expect(providers).toHaveLength(2);
    const ids = providers.map(p => p.id);
    expect(ids).toEqual(['swarm-macro-beacon', 'swarm-macro-coordinator']);
    const beacon = providers.find(p => p.id === 'swarm-macro-beacon');
    const coordinator = providers.find(p => p.id === 'swarm-macro-coordinator');
    expect(beacon?.precedence).toBe(PRECEDENCE_SWARM);
    expect(coordinator?.precedence).toBe(PRECEDENCE_COORDINATOR);
  });
});
