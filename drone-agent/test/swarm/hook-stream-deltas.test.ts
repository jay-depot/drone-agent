import { describe, expect, it } from 'vitest';
import type {
  DroneConversationEvent,
  DronePluginRegistration,
} from 'drone-core';
import { createSwarmContext } from '../../src/plugins/swarm/context.js';
import { registerHooks } from '../../src/plugins/swarm/hooks.js';
import { silentLogger } from '../helpers.js';

function makeRegistration(): DronePluginRegistration {
  return {
    logger: silentLogger(),
    getConfig: () => ({}) as never,
    registerTool: () => {},
    registerPromptFragment: () => {},
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: () => {},
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    emitEvent: () => {},
    hooks: {
      onPluginsLoaded: () => {},
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onShutdown: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: () => {},
    request: () => undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };
}

function captureOnConversationEvent(registration: DronePluginRegistration) {
  let cb: ((event: DroneConversationEvent) => Promise<void>) | undefined;
  registration.hooks.onConversationEvent = handler => {
    cb = handler as (event: DroneConversationEvent) => Promise<void>;
  };
  return () => cb;
}

async function fireEvent(event: DroneConversationEvent) {
  const registration = makeRegistration();
  const getCallback = captureOnConversationEvent(registration);
  const ctx = createSwarmContext(
    'http://beacon.test',
    'session-1',
    registration,
    'ws://beacon.test/ws?agentId=session-1',
    'beacon.test:3457'
  );
  registerHooks(ctx, undefined, null);
  const callback = getCallback();
  expect(callback).toBeDefined();
  await callback!(event);
  return ctx;
}

describe('swarm onConversationEvent stream-delta filter', () => {
  it('does not buffer a reasoningDelta event', async () => {
    const ctx = await fireEvent({ kind: 'reasoningDelta', content: 'thin' });
    expect(ctx.eventBuffer).toHaveLength(0);
  });

  it('does not buffer an assistantMessageDelta event', async () => {
    const ctx = await fireEvent({
      kind: 'assistantMessageDelta',
      content: 'thin',
    });
    expect(ctx.eventBuffer).toHaveLength(0);
  });

  it('does not buffer a streamReset event', async () => {
    const ctx = await fireEvent({ kind: 'streamReset' });
    expect(ctx.eventBuffer).toHaveLength(0);
  });

  it('does buffer a whole reasoning event (discriminating control)', async () => {
    const ctx = await fireEvent({ kind: 'reasoning', content: 'whole block' });
    expect(ctx.eventBuffer).toHaveLength(1);
    expect(ctx.eventBuffer[0]!.type).toBe('reasoning');
  });

  it('does buffer a userMessage event', async () => {
    const ctx = await fireEvent({ kind: 'userMessage', content: 'hello' });
    expect(ctx.eventBuffer).toHaveLength(1);
    expect(ctx.eventBuffer[0]!.type).toBe('userMessage');
  });
});
