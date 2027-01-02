import { describe, expect, it } from 'vitest';
import type {
  DronePluginRegistration,
  DronePromptFragment,
  DroneToolDefinition,
} from 'drone-core';
import { createDefaultAgentConfig, toToolResultContent } from 'drone-core';
import { notepadPlugin } from '../src/plugins/notepad.js';

function createMockRegistration(): {
  registration: DronePluginRegistration;
  tools: DroneToolDefinition[];
  prompts: DronePromptFragment[];
} {
  const tools: DroneToolDefinition[] = [];
  const prompts: DronePromptFragment[] = [];
  const registration: DronePluginRegistration = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    getConfig: () => createDefaultAgentConfig(),
    registerTool: (tool: DroneToolDefinition) => {
      tools.push(tool);
    },
    registerPromptFragment: (fragment: DronePromptFragment) => {
      prompts.push(fragment);
    },
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: () => {},
    hooks: {
      onPluginsLoaded: () => {},
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onShutdown: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: () => {},
    request: <T>() => undefined as T | undefined,
    runWorkflow: async () => ({}),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    listMountedTools: () => [],
    emitEvent: () => {},
  };
  return { registration, tools, prompts };
}

describe('notepad manage tool', () => {
  async function setup() {
    const { registration, tools, prompts } = createMockRegistration();
    await notepadPlugin.register(registration);
    const manageTool = tools.find(t => t.name === 'manage')!;
    const staticFragment = prompts.find(p => p.key === 'notepad-static');
    const currentFragment = prompts.find(p => p.key === 'notepad-current');
    return { manageTool, staticFragment, currentFragment };
  }

  it('rejects unknown action instead of silently succeeding', async () => {
    const { manageTool } = await setup();
    const parsed = JSON.parse(
      toToolResultContent(
        await manageTool.execute({ action: 'bogus', content: 'x' })
      )
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error).toMatch(/must be set, clear, append, or edit/);
  });

  it('rejects omitted action instead of silently succeeding', async () => {
    const { manageTool } = await setup();
    const parsed = JSON.parse(
      toToolResultContent(await manageTool.execute({}))
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error).toMatch(/must be set, clear, append, or edit/);
  });

  it('leaves notepad state untouched after failed actions', async () => {
    const { manageTool, currentFragment } = await setup();
    await manageTool.execute({ action: 'bogus' });
    await manageTool.execute({});
    expect(await currentFragment!.render()).toBe(false);
  });

  it('moves static guidance into the header and keeps the live note compact', async () => {
    const { manageTool, staticFragment, currentFragment } = await setup();

    const result = await manageTool.execute({
      action: 'set',
      content: 'first note',
    });
    expect(JSON.parse(toToolResultContent(result)).success).toBe(true);

    expect(staticFragment).toBeDefined();
    expect(await staticFragment!.render()).toContain('working memory');
    expect(await staticFragment!.render()).toContain('notepad__');

    const rendered = await currentFragment!.render();
    expect(rendered).toContain('Session Notepad');
    expect(rendered).toContain('first note');
    expect(rendered).not.toContain('Use the `notepad__*` tools');
  });

  it('states that the notepad belongs to the agent and may be pruned', async () => {
    const { manageTool, staticFragment } = await setup();
    const rendered = (await staticFragment!.render()) as string;

    expect(rendered).toContain('belongs to you');
    expect(rendered).toContain('no longer relevant');

    expect(manageTool.description).toContain('belongs to you');
    expect(manageTool.description).toContain('no longer relevant');
  });

  it('append adds to existing contents', async () => {
    const { manageTool, currentFragment } = await setup();

    await manageTool.execute({ action: 'set', content: 'line one' });
    await manageTool.execute({ action: 'append', content: 'line two' });

    const rendered = await currentFragment!.render();
    expect(rendered).toContain('line one');
    expect(rendered).toContain('line two');
  });

  it('clear empties the notepad', async () => {
    const { manageTool, currentFragment } = await setup();

    await manageTool.execute({ action: 'set', content: 'temporary' });
    const result = await manageTool.execute({ action: 'clear' });
    expect(JSON.parse(toToolResultContent(result)).success).toBe(true);
    expect(await currentFragment!.render()).toBe(false);
  });

  it('rejects non-string content for set and append', async () => {
    const { manageTool } = await setup();
    for (const action of ['set', 'append'] as const) {
      const parsed = JSON.parse(
        toToolResultContent(await manageTool.execute({ action }))
      );
      expect(parsed.success).toBe(false);
      expect(parsed.error).toMatch(/Missing content/);
    }
  });

  it('edit applies a diff to the current contents', async () => {
    const { manageTool, currentFragment } = await setup();

    await manageTool.execute({ action: 'set', content: 'alpha\nbeta\ngamma' });
    const parsed = JSON.parse(
      toToolResultContent(
        await manageTool.execute({
          action: 'edit',
          diff: '-beta\n+BETA',
        })
      )
    );
    expect(parsed.success).toBe(true);
    expect(parsed.summary).toMatchObject({ additions: 1, deletions: 1 });

    const rendered = await currentFragment!.render();
    expect(rendered).toContain('alpha');
    expect(rendered).toContain('BETA');
    expect(rendered).not.toContain('beta');
  });

  it('edit rejects a missing diff', async () => {
    const { manageTool } = await setup();
    await manageTool.execute({ action: 'set', content: 'x' });
    const parsed = JSON.parse(
      toToolResultContent(await manageTool.execute({ action: 'edit' }))
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error).toMatch(/requires a non-empty diff/);
  });

  it('edit rejects an empty notepad', async () => {
    const { manageTool } = await setup();
    const parsed = JSON.parse(
      toToolResultContent(
        await manageTool.execute({ action: 'edit', diff: '-a\n+b' })
      )
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error).toMatch(/notepad is empty/);
  });

  it('edit reports a non-matching diff and leaves the notepad untouched', async () => {
    const { manageTool, currentFragment } = await setup();
    await manageTool.execute({ action: 'set', content: 'keep me' });

    const parsed = JSON.parse(
      toToolResultContent(
        await manageTool.execute({
          action: 'edit',
          diff: '-not present\n+nope',
        })
      )
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('no hunks applied to the notepad');

    const rendered = await currentFragment!.render();
    expect(rendered).toContain('keep me');
  });

  it('edit reports partial:true with diff + summary when one hunk fails', async () => {
    const { manageTool, currentFragment } = await setup();
    await manageTool.execute({
      action: 'set',
      content: 'alpha\nbeta\ngamma',
    });

    const parsed = JSON.parse(
      toToolResultContent(
        await manageTool.execute({
          action: 'edit',
          diff: [
            '@@ -1,1 +1,1 @@',
            '-alpha',
            '+ALPHA',
            '@@ -99,1 +99,1 @@',
            '-nonexistent_line',
            '+other',
          ].join('\n'),
        })
      )
    );
    expect(parsed.success).toBe(true);
    expect(parsed.partial).toBe(true);
    expect(parsed.appliedHunks).toBe(1);
    expect(parsed.failedHunks).toBe(1);
    expect(parsed.diff).toBeDefined();
    expect(parsed.summary).toBeDefined();
    expect(parsed.error).toContain('failed to apply');

    // The write landed: the successful hunk is in the notepad.
    const rendered = await currentFragment!.render();
    expect(rendered).toContain('ALPHA');
    expect(rendered).toContain('beta');
  });
});
