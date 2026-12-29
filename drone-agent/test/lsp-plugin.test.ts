import { describe, expect, it } from 'vitest';
import {
  createDefaultAgentConfig,
  toToolResultContent,
  type DronePluginRegistration,
} from 'drone-core';
import {
  lspPlugin,
  formatServerStatusLine,
} from '../src/plugins/lsp/plugin.js';
import { silentLogger } from './helpers.js';

/** Register the LSP plugin and return a name -> execute map. */
function captureLspTools(): Map<
  string,
  (i: Record<string, unknown>) => Promise<string>
> {
  const tools = new Map<
    string,
    (i: Record<string, unknown>) => Promise<string>
  >();
  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    registerTool: tool => {
      tools.set(tool.name, async (i: Record<string, unknown>) =>
        toToolResultContent(await tool.execute(i))
      );
    },
    registerPromptFragment: () => {},
    registerHelp: () => {},
    registerSlashCommand: () => {},
    registerWorkflow: () => {},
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
    request: <T>() => undefined as T | undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };
  lspPlugin.register(registration);
  return tools;
}

describe('lsp plugin integration', () => {
  it('registers all 10 LSP tools', async () => {
    const tools = captureLspTools();
    const expected = [
      'get_diagnostics',
      'inspect',
      'go_to',
      'find_references',
      'symbols',
      'completion',
      'code_action',
      'rename',
      'call_hierarchy',
      'formatting',
    ];
    for (const name of expected) {
      expect(tools.has(name), `missing tool: ${name}`).toBe(true);
    }
    expect(tools.size).toBe(10);
  });

  it('splits LSP status into the header and diagnostics into the footer', async () => {
    const fragments: Array<{ key: string; phase: 'header' | 'footer' }> = [];
    const registration: DronePluginRegistration = {
      logger: silentLogger(),
      getConfig: () => createDefaultAgentConfig(),
      registerTool: () => {},
      registerPromptFragment: fragment => {
        fragments.push({ key: fragment.key, phase: fragment.phase });
      },
      registerHelp: () => {},
      registerSlashCommand: () => {},
      registerWorkflow: () => {},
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
      request: <T>() => undefined as T | undefined,
      runWorkflow: async () => ({ toolResult: '{}' }),
      getCliFlags: () => ({}),
      requestElicitation: () => undefined,
      listPlugins: () => [],
      enablePlugin: async () => false,
      resolvePluginEnableClosure: () => [],
    };

    await lspPlugin.register(registration);

    expect(
      fragments.find(fragment => fragment.key === 'lsp-status')?.phase
    ).toBe('header');
    expect(
      fragments.find(fragment => fragment.key === 'lsp-diagnostics')?.phase
    ).toBe('footer');
  });

  it('shows the root for a server rooted away from the workspace', () => {
    expect(
      formatServerStatusLine(
        { language: 'typescript', status: 'connected', root: '/proj/a' },
        '/workspace'
      )
    ).toBe('typescript: connected (/proj/a)');
  });

  it('omits the root for a server rooted at the workspace', () => {
    expect(
      formatServerStatusLine(
        { language: 'yaml', status: 'connected', root: '/workspace' },
        '/workspace'
      )
    ).toBe('yaml: connected');
  });

  it('omits the root when none is recorded', () => {
    expect(
      formatServerStatusLine(
        { language: 'toml', status: 'error' },
        '/workspace'
      )
    ).toBe('toml: error');
  });
});
