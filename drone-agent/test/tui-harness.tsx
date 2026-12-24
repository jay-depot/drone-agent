/**
 * Shared harness for the Ink TUI tests: render polling, input pacing, and a
 * full engine/options mock. Extracted so more than one TUI test file can drive
 * the real <App> without each keeping its own copy of the mock.
 */

import type { render } from 'ink-testing-library';
import type { DroneTuiOptions } from '../src/tui/types.js';
import { silentLogger } from './helpers.js';

/**
 * Poll until `lastFrame()` satisfies `predicate` or `timeoutMs` elapses.
 *
 * Ink renders asynchronously; a fixed `setTimeout` is NOT a reliable
 * barrier and flakes on slower CI runners (lastFrame() returns the empty
 * pre-render frame). We instead wait for the specific content to actually
 * appear in the output.
 */
export async function waitUntilFrame(
  inst: ReturnType<typeof render>,
  predicate: (frame: string) => boolean,
  timeoutMs = 1000
): Promise<string> {
  const start = Date.now();
  let frame = inst.lastFrame() ?? '';
  while (!predicate(frame) && Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 10));
    frame = inst.lastFrame() ?? '';
  }
  return frame;
}

/** Wait one macrotask so Ink's (asynchronous) render has flushed. */
export const tick = () => new Promise(r => setTimeout(r, 10));

/**
 * Type a line into the TUI with per-character pacing above the
 * `useBracketedPaste` debounce threshold (30ms), then press Enter. The
 * debounce buffers rapid characters, so a batch write + Enter races and can
 * concatenate two submissions (`/blocking/help`). Pacing each character like
 * human typing makes every `onSubmit` deterministic.
 */
export async function typeAndSubmit(
  instance: ReturnType<typeof render>,
  line: string
): Promise<void> {
  for (const ch of line) {
    instance.stdin.write(ch);
    await new Promise(r => setTimeout(r, 40));
  }
  await new Promise(r => setTimeout(r, 40));
  instance.stdin.write('\r');
  await new Promise(r => setTimeout(r, 100));
}

export type EngineMockOptions = {
  pluginStatuses?: ReturnType<DroneTuiOptions['engine']['listPlugins']>;
  tools?: ReturnType<DroneTuiOptions['engine']['listTools']>;
  pluginCount?: number;
  toolCount?: number;
  capability?: (pluginId: string) => unknown;
  /** Override the registered slash commands (default: built-in list). */
  slashCommands?: ReturnType<DroneTuiOptions['engine']['getSlashCommands']>;
  /** Override the slash-command classifier (default: always unknown). */
  classifySlashCommand?: (
    line: string
  ) => ReturnType<DroneTuiOptions['engine']['classifySlashCommand']>;
  /** Override slash-command dispatch (default: /help + '?' are handled). */
  dispatchSlashCommand?: (
    line: string,
    ctx: Omit<import('drone-core').DroneSlashCommandContext, 'line' | 'args'>
  ) => Promise<boolean>;
};

/**
 * Full engine mock covering every member of the TUI's engine Pick.
 * Tests customize the plugin statuses, tools, or capability map; the
 * remaining members are inert stubs.
 */
export function makeEngine(
  options: EngineMockOptions = {}
): DroneTuiOptions['engine'] {
  const defaultDispatch = async (
    _line: string,
    ctx: Omit<import('drone-core').DroneSlashCommandContext, 'line' | 'args'>
  ) => {
    if (_line === '/help' || _line === '?') {
      if (ctx.printHelp) {
        ctx.printHelp();
      }
      return true;
    }
    return false;
  };
  const defaultClassify = (): ReturnType<
    DroneTuiOptions['engine']['classifySlashCommand']
  > => ({ kind: 'unknown' }) as const;
  const tools = options.tools ?? [
    { name: 'tool-a', description: 'Tool A' },
    { name: 'tool-b', description: 'Tool B' },
    { name: 'tool-c', description: 'Tool C' },
  ];
  const pluginStatuses = options.pluginStatuses ?? [
    {
      id: 'core',
      name: 'Core',
      enabled: true,
      required: true,
      defaultEnabled: true,
    },
    {
      id: 'persona',
      name: 'Persona',
      enabled: true,
      required: false,
      defaultEnabled: true,
    },
  ];
  return {
    listTools: () => tools,
    listPlugins: () => pluginStatuses,
    getRegisteredPluginCount: () =>
      options.pluginCount ?? pluginStatuses.length,
    getRegisteredToolCount: () => options.toolCount ?? tools.length,
    getMountedToolCount: () => 0,
    getCapability: (options.capability ??
      (() => undefined)) as DroneTuiOptions['engine']['getCapability'],
    getTool: () => undefined,
    runHooks: async () => {},
    executeTool: async () => 'ok',
    renderPromptFragments: async () => [],
    getConfig: () => {
      throw new Error('getConfig not used in tui tests');
    },
    buildSystemMessages: async () => [],
    getHelpSnippets: () => [],
    dispatchSlashCommand: (options.dispatchSlashCommand ??
      defaultDispatch) as DroneTuiOptions['engine']['dispatchSlashCommand'],
    onConversationEvent: () => () => {},
    setElicitation: () => {},
    runWorkflow: async () => ({ toolResult: '{}' }),
    getSlashCommands: () =>
      options.slashCommands ?? [
        {
          command: '/help',
          description: 'Show this help',
          handler: async () => true,
        },
        {
          command: '/clear',
          description: 'Clear session',
          handler: async () => true,
        },
        {
          command: '/plugins',
          description: 'List plugins',
          handler: async () => true,
        },
        {
          command: '/tools',
          description: 'List registered tools (/tools --all for full list)',
          handler: async () => true,
        },
        {
          command: '/systemprompt',
          description: 'Show system prompt',
          handler: async () => true,
        },
        {
          command: '/tool',
          description: 'Run a tool',
          handler: async () => true,
        },
        {
          command: '/exec',
          description: 'Run a command',
          handler: async () => true,
        },
        { command: '/exit', description: 'Exit', handler: async () => true },
        { command: '/quit', description: 'Exit', handler: async () => true },
      ],
    classifySlashCommand: (options.classifySlashCommand ??
      defaultClassify) as DroneTuiOptions['engine']['classifySlashCommand'],
  };
}

export function makeOptions(
  overrides: Partial<DroneTuiOptions> = {}
): DroneTuiOptions {
  let model = 'llama3.1:latest';
  return {
    model,
    logger: silentLogger(),
    engine: makeEngine(),
    conversation: {
      sendUserMessage: async () => 'reply',
      clearSession: () => {},
      getEstimatedContextUsagePercent: async () => 12,
      setModel: (m: string) => {
        model = m;
      },
      getModel: () => model,
      getReasoningLevel: () => undefined,
      setReasoningLevel: (_level: unknown) => {},
      enqueueUserMessage: () => {},
      cancelCurrentRequest: () => {},
      getDebugSubsystems: () => [],
      enableDebugSubsystem: () => {},
      disableDebugSubsystem: () => {},
    },
    sessionManager: {
      appendUserMessage: () => {},
      appendAssistantMessage: () => {},
      appendToolResult: () => {},
    },
    ...overrides,
  };
}
