import {
  createConsoleLogger,
  createDebugFlagRegistry,
  toToolResultContent,
  type DroneLlmCapability,
  type DroneLlmProvider,
} from 'drone-core';
import { stdout as output } from 'node:process';
import os from 'node:os';
import path from 'node:path';
import { createBuiltInPlugins } from './plugins/index.js';
import { runStartupSessionImport } from './startup-import.js';
import { runStartupCheckpointRestore } from './startup-checkpoint.js';
import {
  discoverExternalPlugins,
  promptForPluginTrust,
} from './plugins/external-loader.js';
import { createTui } from './tui/index.js';
import { createConversationService } from './runtime/conversation-service.js';
import { createContextBudgetService } from './runtime/context-budget-service.js';
import { loadAgentConfig } from './runtime/config.js';
import {
  CONFIG_DIRECTORY_NAME,
  CONFIG_FILE_NAME,
} from './runtime/config.js';
import { createReferenceCapability } from './runtime/reference-expansion/index.js';
import { createDronePluginEngine } from './runtime/plugin-engine.js';
import { createSessionManager } from './runtime/session-manager.js';
import { armShutdownWatchdog } from './runtime/shutdown-watchdog.js';

import { parseCliArgs, renderHelp } from './cli.js';
import { makePlainOutputEventHandler } from './output-handlers.js';
import { createReadlineElicitation } from './elicitation.js';
import { runFirstRunSetup } from './first-run.js';
import {
  runInteractiveLoop,
  runJsonMode,
  runJsonListenMode,
  runSwarmListenMode,
  getLlmCapability,
} from './interactive.js';
import { runMigrate } from './migrate.js';
import { applyWorkingDir } from './working-dir.js';
import { loadEnvFile, resolveEnvFilePath } from './runtime/env-file.js';

async function main(): Promise<void> {
  const invocation = parseCliArgs(process.argv.slice(2));
  if (invocation.kind === 'help') {
    process.stdout.write(renderHelp(invocation.topic));
    return;
  }
  await applyWorkingDir(invocation.options.workingDir);
  const logger = createConsoleLogger('drone-agent', {
    toStderr: invocation.options.outputJson,
  });
  const envFilePath = resolveEnvFilePath(
    invocation.options.configDir,
    invocation.options.envFile
  );
  await loadEnvFile(envFilePath, logger);
  function createLlmGetters(engineRef: {
    current: ReturnType<typeof createDronePluginEngine> | undefined;
  }) {
    return {
      getProvider: (): DroneLlmProvider => {
        const llm = engineRef.current?.getCapability<DroneLlmCapability>('llm');
        if (!llm) {
          throw new Error('LLM provider broker is not available.');
        }
        return llm.getActiveProvider();
      },
      getModel: (): string => {
        const llm = engineRef.current?.getCapability<DroneLlmCapability>('llm');
        if (!llm) {
          return model;
        }
        return llm.getModel();
      },
    };
  }

  const resolvedConfig = await loadAgentConfig(process.cwd(), {
    configDir: invocation.options.configDir,
  });
  if (resolvedConfig.migrationNotice) {
    logger.warn(resolvedConfig.migrationNotice);
  }
  for (const warning of resolvedConfig.warnings ?? []) {
    logger.warn(warning);
  }

  // Handle migrate subcommand early (no engine needed)
  if (invocation.kind === 'migrate') {
    await runMigrate(invocation.migrateOptions, invocation.options.configDir);
    return;
  }

  // --model is an invocation-scoped override of llm.active (never persisted).
  // The override wins; otherwise llm.active from the migrated config. This
  // value only feeds the createLlmGetters fallback used before the engine
  // exists — once initialized, the broker is the single source of truth.
  const model =
    invocation.options.modelOverride ?? resolvedConfig.config.llm.active ?? '';
  const sessionManager = createSessionManager();

  // The budget service needs renderPromptFragments from the engine, but the
  // engine is only constructable once we have the full plugin list. Use a
  // deferred getter to break the cycle.
  const engineRef: {
    current: ReturnType<typeof createDronePluginEngine> | undefined;
  } = {
    current: undefined,
  };
  const getEngine = (): ReturnType<typeof createDronePluginEngine> => {
    if (!engineRef.current) {
      throw new Error('engine accessed before init.');
    }
    return engineRef.current;
  };

  // Create the budget service with a lazy renderPromptFragments getter.
  // The getProvider and getModel are also lazy — they resolve through the
  // LLM broker once the engine is initialized.
  const budgetService = createContextBudgetService({
    config: resolvedConfig.config,
    renderPromptFragments: () => getEngine().renderPromptFragments(),
    renderPromptFragmentsByPhase: phase =>
      getEngine().renderPromptFragmentsByPhase(phase),
    runtimeFlags: () => getEngine().getRuntimeFlags(),
    ...createLlmGetters(engineRef),
  });
  const builtInPlugins = createBuiltInPlugins({
    sessionManager,
    ...createLlmGetters(engineRef),
    resolveContextWindow: () => budgetService.resolveContextWindow(),
    runHooks: hookName => getEngine().runHooks(hookName),
    userConfigPath: path.join(
      invocation.options.configDir ?? os.homedir(),
      CONFIG_DIRECTORY_NAME,
      CONFIG_FILE_NAME
    ),
    herdrDeps: {
      modelOverride: invocation.options.modelOverride,
      beaconHost: invocation.options.beaconHost,
      beaconPort: invocation.options.beaconPort,
      beaconUseHttps: invocation.options.beaconUseHttps,
      beaconCertPath: invocation.options.beaconCertPath,
    },
    swarmConfig: {
      sessionId: invocation.options.sessionId,
      beaconHost: invocation.options.beaconHost,
      beaconPort: invocation.options.beaconPort,
      beaconUseHttps: invocation.options.beaconUseHttps,
      beaconCertPath: invocation.options.beaconCertPath,
    },
    buildFragmentMessages: async () => {
      const engine = getEngine();
      const fragments = await engine.renderPromptFragments();
      return fragments.map(content => ({ role: 'system' as const, content }));
    },
  });

  // ── External plugin discovery ───────────────────────────────────────
  // Discover plugins from user and project scope directories.
  // User plugins are loaded silently. Project plugins are checked against
  // the trust file; trusted ones are loaded, untrusted ones are skipped,
  // and unknown ones are deferred for prompting after elicitation is set up.
  const { userPlugins, projectPlugins, deferredProjectPlugins } =
    await discoverExternalPlugins(process.cwd(), invocation.options.configDir);

  if (userPlugins.length > 0) {
    logger.info(`discovered ${userPlugins.length} user external plugin(s)`);
  }
  if (projectPlugins.length > 0) {
    logger.info(
      `discovered ${projectPlugins.length} trusted project external plugin(s)`
    );
  }
  if (deferredProjectPlugins.length > 0) {
    logger.info(
      `discovered ${deferredProjectPlugins.length} project external plugin(s) requiring trust`
    );
  }

  // Combine all plugins: built-in + user external + trusted project external
  const allPlugins = [...builtInPlugins, ...userPlugins, ...projectPlugins];

  // ── Plugin overrides from --plugin flag ─────────────────────────────
  // --plugin and --swarm each write a `true` override entry, which the engine
  // applies over the default plugin base and which deliberately beats an
  // explicit `false` from a config layer (a CLI flag is the higher layer).
  for (const id of invocation.options.pluginOverrides) {
    resolvedConfig.config.enabledPlugins[id] = true;
  }
  if (invocation.options.swarm) {
    resolvedConfig.config.enabledPlugins['swarm'] = true;
  }
  const debugFlags = createDebugFlagRegistry(
    invocation.options.debugSubsystems
  );
  // The conversation is created after the engine, so expose a mutable ref that
  // the engine's `_runtime` capability closure reads at call time.
  const resetStuckDetectorsRef: { current?: () => void } = {};
  const submitUserMessageRef: {
    current?: (content: string) => Promise<string>;
  } = {};
  const cancelCurrentRequestRef: { current?: () => void } = {};
  const shutdownSignalRef: { current?: () => void } = {};
  const clearConversationRef: { current?: () => void } = {};
  const reference = createReferenceCapability({
    maxImageBytes: resolvedConfig.config.session.maxImageSizeBytes,
  });
  const engine = createDronePluginEngine({
    plugins: allPlugins,
    config: resolvedConfig.config,
    logger,
    logToStderr: invocation.options.outputJson,
    debugFlags,
    pluginFlags: invocation.options.pluginFlags,
    referenceCapability: reference,
    sessionManager,
    clearConversation: () => clearConversationRef.current?.(),
    sessionId: invocation.options.sessionId,
    runtimeOptions: {
      subagentId: invocation.options.subagentId,
      persona: invocation.options.persona,
      swarmSpawned: invocation.options.swarm,
      extensionHint: invocation.options.extensionHint,
    },
    buildSystemMessages: () => budgetService.buildSystemMessages(),
    buildFooterMessages: () => budgetService.buildFooterMessages(),
    resetStuckDetectors: () => resetStuckDetectorsRef.current?.(),
    submitUserMessage: content =>
      submitUserMessageRef.current?.(content) ?? Promise.resolve(''),
    cancelCurrentRequest: () => cancelCurrentRequestRef.current?.(),
    onRequestShutdown: () => shutdownSignalRef.current?.(),
  });
  engineRef.current = engine;

  // Apply CLI retry overrides onto the resolved config (long-running headless
  // agents may want more silent retries than the interactive default).
  if (invocation.options.retryMaxRetries !== undefined) {
    resolvedConfig.config.session.retry = {
      ...resolvedConfig.config.session.retry,
      maxRetries: invocation.options.retryMaxRetries,
    };
  }
  if (invocation.options.retryMaxWaitMs !== undefined) {
    resolvedConfig.config.session.retry = {
      ...resolvedConfig.config.session.retry,
      maxWaitMs: invocation.options.retryMaxWaitMs,
    };
  }

  const conversation = createConversationService({
    engine,
    config: resolvedConfig.config,
    logger,
    debugFlags,
    sessionManager,
    budgetService,
    // When the tool iteration limit is reached and the config allows
    // prompting, ask the user whether to continue. The elicitation
    // capability is set lazily (by the TUI App on mount, or by the
    // readline host in plain-output mode), so we resolve it at call
    // time via engine.getElicitation().
    onToolIterationLimitReached: resolvedConfig.config.session
      .promptOnToolIterationLimit
      ? async (current, max) => {
          const elicit = engine.getElicitation();
          if (!elicit) return false; // non-interactive → abort
          const answers = await elicit.ask([
            {
              id: 'continue',
              prompt: `Tool call depth reached ${current}/${max}. Continue the session?`,
              choices: [
                { value: 'yes', label: 'Yes, continue' },
                { value: 'no', label: 'No, stop' },
              ],
              defaultValue: 'no',
            },
          ]);
          return answers.continue === 'yes';
        }
      : undefined,
    // When the same tool keeps failing, prompt the user to continue or stop.
    onStuckErrorThresholdReached: async (toolName, errorCode, failureCount) => {
      const elicit = engine.getElicitation();
      if (!elicit) return false; // non-interactive → abort
      const codeSuffix = errorCode ? ` (${errorCode})` : '';
      const answers = await elicit.ask([
        {
          id: 'continue',
          prompt: `Tool ${toolName}${codeSuffix} failed ${failureCount} times in a row. Continue anyway?`,
          choices: [
            { value: 'yes', label: 'Yes, continue' },
            { value: 'no', label: 'No, stop' },
          ],
          defaultValue: 'no',
        },
      ]);
      return answers.continue === 'yes';
    },
    // When an LLM chat() failure warrants a retry decision (Tier 2:
    // non-transient HTTP statuses, or transient retries exhausted), ask
    // the user whether to retry. Non-interactive → fail fast (false).
    onRetryPrompt: async (error, attempt) => {
      const elicit = engine.getElicitation();
      if (!elicit) return false;
      const statusSuffix = error.status ? ` (HTTP ${error.status})` : '';
      const providerPrefix = error.providerId ? `[${error.providerId}] ` : '';
      const answers = await elicit.ask([
        {
          id: 'retry',
          prompt: `${providerPrefix}LLM request failed${statusSuffix} (attempt ${attempt}). Retry?`,
          choices: [
            { value: 'yes', label: 'Yes, retry' },
            { value: 'no', label: 'No, stop' },
          ],
          defaultValue: 'no',
        },
      ]);
      return answers.retry === 'yes';
    },
    // When degenerate responses (empty or reasoning-only) exceed the
    // retry limit, ask the user whether to continue or stop.
    onBrokenResponseLimitReached: async type => {
      const elicit = engine.getElicitation();
      if (!elicit) return false;
      const label = type === 'reasoning-only' ? 'reasoning-only' : 'empty';
      const answers = await elicit.ask([
        {
          id: 'continue',
          prompt: `The model produced ${label} responses repeatedly. Continue anyway?`,
          choices: [
            { value: 'yes', label: 'Yes, continue' },
            { value: 'no', label: 'No, stop' },
          ],
          defaultValue: 'no',
        },
      ]);
      return answers.continue === 'yes';
    },
    // When an identical tool call is repeated beyond the nudge limit,
    // ask the user whether to continue or stop.
    onIdenticalToolCallLimitReached: async (toolName, args, count) => {
      const elicit = engine.getElicitation();
      if (!elicit) return false;
      let argsSummary = '{}';
      try {
        argsSummary = JSON.stringify(args);
      } catch {
        // Non-serializable args — fall back to an empty object marker.
      }
      const answers = await elicit.ask([
        {
          id: 'continue',
          prompt: `The model appears stuck: repeated call to ${toolName}(${argsSummary}) ${count} times. Continue?`,
          choices: [
            { value: 'yes', label: 'Yes, continue' },
            { value: 'no', label: 'No, stop' },
          ],
          defaultValue: 'no',
        },
      ]);
      return answers.continue === 'yes';
    },
  });
  resetStuckDetectorsRef.current = conversation.resetStuckDetectors;
  submitUserMessageRef.current = conversation.submitUserMessage;
  cancelCurrentRequestRef.current = conversation.cancelCurrentRequest;
  clearConversationRef.current = conversation.clearSession;
  const registeredPlugins = await engine.initialize();

  // ── Elicitation wiring ──────────────────────────────────────────────
  // In plain-output mode we attach the readline-backed elicitation
  // immediately. In TUI mode the App constructs its own elicitation
  // capability; we wire it just before `createTui({...})` further down
  // so the App has its UI handlers registered. In non-interactive
  // modes (e.g. `--once`, workflow runs from non-interactive shells)
  // we deliberately leave the capability unset so plugins that try to
  // elicit get a clean "host is non-interactive" error rather than a
  // hanging readline.
  if (invocation.kind === 'default' && invocation.options.outputPlain) {
    engine.setElicitation(createReadlineElicitation());
  }

  await engine.runHooks('onPluginsLoaded');
  await engine.runHooks('onSessionStart');

  // ── --swarm.session-import <sessionId> ──────────────────────────────
  // Recreate an old swarm session's context into this session before the
  // first turn. Runs here (before the host mounts and before any turn) so
  // it neither races the first LLM call nor emits events the TUI would miss
  // (the App only subscribes on mount). The terse summary is buffered and
  // seeded into the TUI log; non-TUI hosts surface it via the logger.
  const startupEntries = await runStartupSessionImport(
    pluginId => engine.getCapability(pluginId),
    logger,
    invocation.options.pluginFlags
  );

  // ── --checkpoint.restore <name> ────────────────────────────────
  // Restore a portable-context checkpoint before the first turn. Runs after
  // session-import; since the target session is empty, no recycle hooks fire.
  const checkpointEntries = await runStartupCheckpointRestore(
    pluginId => engine.getCapability(pluginId),
    logger,
    invocation.options.pluginFlags
  );
  if (checkpointEntries) {
    startupEntries?.push(...checkpointEntries);
    if (!startupEntries) {
      logger.info(checkpointEntries.map(e => e.text).join('\n'));
    }
  }

  // ── --model invocation-scoped override ─────────────────────────────
  // Applied AFTER onPluginsLoaded so the broker has already activated from
  // llm.active; the override wins for this invocation and is never persisted.
  if (invocation.options.modelOverride) {
    const llm = getLlmCapability(engine);
    if (llm) {
      try {
        conversation.setModel(invocation.options.modelOverride);
        logger.info(
          `model override (this invocation): ${invocation.options.modelOverride}`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`Failed to apply --model override: ${message}`);
      }
    }
  }

  // ── Deferred project plugin trust prompting ──────────────────────────
  // After elicitation is set up, prompt the user for any project-scope
  // plugins that have no trust decision yet. In non-interactive modes
  // (--once, --output-json), deferred plugins are silently skipped.
  if (deferredProjectPlugins.length > 0) {
    const elicit = engine.getElicitation();
    if (elicit) {
      for (const { plugin, dirPath } of deferredProjectPlugins) {
        const result = await promptForPluginTrust(
          plugin,
          dirPath,
          process.cwd(),
          elicit
        );
        if (result === 'trusted') {
          await engine.addExternalPlugin(plugin);
          logger.info(
            `trusted and loaded project plugin: ${plugin.metadata.id}`
          );
        } else if (result === 'untrusted') {
          logger.info(`project plugin marked untrusted: ${plugin.metadata.id}`);
        } else {
          logger.info(`project plugin skipped: ${plugin.metadata.id}`);
        }
      }
    } else {
      // Non-interactive mode — skip deferred plugins silently.
      for (const { plugin } of deferredProjectPlugins) {
        logger.info(
          `skipping deferred project plugin (non-interactive): ${plugin.metadata.id}`
        );
      }
    }
  }

  // ── First-run setup ──────────────────────────────────────────────────
  // If no user-level config exists, probe for available providers and ask
  // the user which one to use.
  const hasUserLayer = resolvedConfig.layers.some(l => l.scope === 'user');
  if (!hasUserLayer && !invocation.options.modelOverride) {
    const llm = getLlmCapability(engine);
    if (llm) {
      await runFirstRunSetup(engine, conversation, logger, {
        configDir: invocation.options.configDir,
      });
    }
  }

  const activeModel =
    getLlmCapability(engine)?.getActiveModelFullId() ??
    conversation.getModel();
  const activeProviderId =
    getLlmCapability(engine)?.getActiveProviderId() ?? 'unknown';
  logger.info(`registered plugins: ${registeredPlugins.length}`);
  logger.info(`registered tools: ${engine.getRegisteredToolCount()}`);
  logger.info(
    `config layers: ${resolvedConfig.layers.map(layer => layer.scope).join(', ')}`
  );
  logger.info(`llm provider: ${activeProviderId}`);
  logger.info(`model: ${activeModel}`);

  if (invocation.kind === 'chat') {
    await engine.runHooks('onBeforePrompt');
    const plainHandler = makePlainOutputEventHandler();
    const response = await conversation.sendUserMessage(
      invocation.prompt,
      plainHandler
    );
    // The handler deliberately suppresses assistantMessage events to avoid
    // double-printing; render the final reply here.
    output.write(`${response}\n`);
    await engine.runHooks('onAfterToolCall');
  } else if (invocation.kind === 'workflow') {
    const { pluginId, workflowName, args } = invocation.options.workflow;
    const canonicalName = `${pluginId}__${workflowName}`;

    if (invocation.options.outputPlain) {
      // Plain host: readline elicitation + plain output (scripting UX).
      if (!engine.getElicitation()) {
        engine.setElicitation(createReadlineElicitation());
      }
      await engine.runHooks('onBeforePrompt');
      const result = await engine.runWorkflow(canonicalName, args);
      if (result.toolResult) {
        logger.info(result.toolResult);
      }
      await engine.runHooks('onAfterToolCall');
      if (result.kickMessage) {
        // sendUserMessage appends the prompt itself — do not pre-append.
        await engine.runHooks('onBeforePrompt');
        const plainHandler = makePlainOutputEventHandler();
        const reply = await conversation.sendUserMessage(
          result.kickMessage,
          plainHandler
        );
        output.write(`${reply}\n`);
        await engine.runHooks('onAfterToolCall');
      }
      if (result.continueSession === true) {
        // The workflow wants followups: stay in the interactive loop
        // instead of exiting.
        await runInteractiveLoop(conversation, engine, logger, sessionManager);
      }
    } else {
      // TUI host (default): the workflow runs inside the mounted App so
      // elicitations render inline, tool activity streams live, and the
      // kick reply is a normal chat turn. The App exits itself when the
      // workflow does not own continueSession.
      const tui = createTui({
        engine,
        conversation,
        sessionManager,
        model,
        logger,
        initialWorkflow: { name: canonicalName, args },
        initialEntries: startupEntries,
      });
      await tui.waitUntilExit();
    }
  } else if (invocation.kind === 'default' && invocation.options.once) {
    // === Subagent mode: --once (+ optionally --output-json) ===
    // Run JSON mode if --output-json: read kickoff from stdin, output NDJSON
    if (invocation.options.outputJson) {
      await runJsonMode(conversation, engine);
    } else {
      // --once without --output-json: run a single tool
      const selectedTool = engine.getTool('startup__status');
      if (!selectedTool) {
        throw new Error('Startup status tool is unavailable.');
      }
      await engine.runHooks('onBeforePrompt');
      const result = await selectedTool.execute({});
      logger.info(toToolResultContent(result));
      await engine.runHooks('onAfterToolCall');
    }
  } else if (invocation.kind === 'default' && !invocation.options.once) {
    if (invocation.options.swarm) {
      // Beacon-spawned interactive agent: source turns from the swarm
      // WebSocket (via _runtime.submitUserMessage) instead of stdin.
      await runSwarmListenMode(engine, shutdownSignalRef);
    } else if (invocation.options.outputJson) {
      // JSON listen mode: read chat events from stdin, emit NDJSON events
      await runJsonListenMode(conversation, engine);
    } else if (invocation.options.outputPlain) {
      await runInteractiveLoop(conversation, engine, logger, sessionManager);
    } else {
      // TUI mode: defer elicitation wiring to the App (it constructs a
      // TUI-flavoured capability that draws prompts into the chat log).
      // The App reads `engine.getElicitation()` indirectly through its
      // own state — see tui/app.tsx for the construction site.
      const tui = createTui({
        engine,
        conversation,
        sessionManager,
        model,
        logger,
      });
      await tui.waitUntilExit();
    }
  } else {
    const selectedTool =
      invocation.kind === 'tool'
        ? engine.getTool(invocation.toolName)
        : engine.getTool('startup__status');
    if (!selectedTool) {
      throw new Error(
        invocation.kind === 'tool'
          ? `Unknown tool: ${invocation.toolName}`
          : 'Startup status tool is unavailable.'
      );
    }

    await engine.runHooks('onBeforePrompt');
    const result =
      invocation.kind === 'tool'
        ? await engine.executeTool(invocation.toolName, invocation.input)
        : await selectedTool.execute({});
    logger.info(toToolResultContent(result));
    await engine.runHooks('onAfterToolCall');
  }

  const disarmShutdownWatchdog = armShutdownWatchdog(
    resolvedConfig.config.session.shutdownTimeoutMs ?? 30000
  );
  try {
    await engine.runHooks('onShutdown');
  } finally {
    disarmShutdownWatchdog();
  }
}

// Exported for tests
/** @internal */
export { parseCliArgs as parseCliInvocation };
/** @internal */
export { createReadlineElicitation };

main().catch(error => {
  const logger = createConsoleLogger('drone-agent');
  logger.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error)
  );
  // MUST be process.exit(), not process.exitCode.
  //
  // Setting exitCode only marks the exit status; it does not end the process.
  // Node then stays alive as long as anything holds the event loop open. The
  // MCP plugin spawns long-lived children (mcp-searxng, lightpanda mcp), and
  // their pipes keep the loop alive forever. Result: any startup or fatal
  // error printed its message and then HUNG INDEFINITELY instead of exiting.
  //
  // That hang is not academic. `--once --output-json` is the one-shot mode the
  // swarm memory ingest hook uses; a hung librarian pins the ingest lock and
  // strands its session in `processing` forever. Verified live: a single
  // malformed kickoff left a catch-up ingest blocked for 18 hours.
  process.exit(1);
});
