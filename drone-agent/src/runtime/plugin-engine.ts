import {
  createConsoleLogger,
  createDebugFlagRegistry,
  createRuntimeFlagRegistry,
  type DebugFlagRegistry,
  type DroneAfterToolCallPayload,
  type DroneChatMessage,
  type DroneReferenceCapability,
  DRONE_REFERENCE_CAPABILITY_ID,
  DRONE_PORTABLE_CONTEXT_CAPABILITY_ID,
  getCanonicalToolName,
  type RuntimeFlagRegistry,
  type DroneAgentConfig,
  type DroneConversationEvent,
  type DroneElicitation,
  type DroneLogger,
  type DronePlugin,
  type DronePluginStatus,
  type DronePromptFragment,
  type DroneSessionClearPayload,
  type DroneSessionRecyclePayload,
  type DroneSessionSafetyTrimPayload,
  type DroneSlashCommand,
  type DroneSlashCommandContext,
  type DroneStandardHookName,
  type DroneToolDescriptor,
  type DroneToolDefinition,
  type DroneToolExecutionContext,
  type DroneToolResult,
  type DroneToolUnmountResult,
  type DroneWorkflow,
  type DroneWorkflowContext,
  type DroneWorkflowResult,
  type DroneWorkflowRunReturn,
  ToolRegistry,
} from 'drone-core';

import { BUILT_IN_SLASH_COMMANDS } from './builtin-commands.js';
import { SystemReminderQueue } from './system-reminders.js';
import { createEphemeralConversation } from './ephemeral-conversation.js';
import { buildKickEnvelope } from './kick-envelope.js';
import { parseSlashInvocation, stripNowFlag } from './slash-parse.js';
import { createReferenceCapability } from './reference-expansion/index.js';
import { createPortableContextCapability } from './portable-context/index.js';

export type { DronePluginStatus } from 'drone-core';

export type RegisteredPluginState = {
  plugin: DronePlugin;
  tools: DroneToolDefinition[];
  prompts: DronePromptFragment[];
};

export type StandardHookName = DroneStandardHookName;

type HookCallback = (payload?: DroneAfterToolCallPayload) => Promise<void>;

type OwnedHook = { pluginId: string; fn: () => Promise<void> };

type HookBuckets = {
  onPluginsLoaded: Array<OwnedHook>;
  onSessionStart: Array<OwnedHook>;
  onBeforePrompt: Array<() => Promise<void>>;
  onAfterToolCall: Array<HookCallback>;
  onSessionClear: Array<(payload: DroneSessionClearPayload) => Promise<void>>;
  onSessionRecycle: Array<
    (payload: DroneSessionRecyclePayload) => Promise<void>
  >;
  onShutdown: Array<{ fn: () => Promise<void>; priority?: number }>;
};

export type DronePluginEngine = {
  initialize: () => Promise<RegisteredPluginState[]>;
  /**
   * Dynamically enable and register a plugin mid-session.
   *
   * If the plugin is already enabled, returns `true` (idempotent).
   * If the plugin ID is unknown (not in the plugin registry), returns `false`.
   * Validates that all non-optional dependencies are enabled; throws if not.
   * After registration, runs the plugin's `onPluginsLoaded` and
   * `onSessionStart` hooks so it catches up with the session lifecycle.
   */
  enablePlugin: (pluginId: string) => Promise<boolean>;
  /**
   * Resolve the requested ids plus every required transitive dependency, in
   * dependency-first order, de-duplicated. Throws on an unknown id, a cycle,
   * or a missing non-optional dependency.
   */
  resolvePluginEnableClosure: (ids: string[]) => string[];
  /**
   * Add an external plugin to the engine after construction.
   *
   * The plugin is added to the internal registry, registered (tools, hooks,
   * capabilities, etc.), and catch-up lifecycle hooks (onPluginsLoaded,
   * onSessionStart) are run so it catches up with the session lifecycle.
   *
   * Returns `false` if a plugin with the same ID is already registered
   * (built-in or previously added). Returns `true` on success.
   */
  addExternalPlugin: (plugin: DronePlugin) => Promise<boolean>;
  runHooks: {
    (
      hookName: 'onAfterToolCall',
      payload: DroneAfterToolCallPayload
    ): Promise<void>;
    (hookName: StandardHookName): Promise<void>;
  };
  runSessionSafetyTrimWillRunHooks: (
    payload: DroneSessionSafetyTrimPayload
  ) => Promise<void>;
  runSessionSafetyTrimAppliedHooks: (
    payload: DroneSessionSafetyTrimPayload
  ) => Promise<void>;
  runConversationEventHooks: (event: DroneConversationEvent) => Promise<void>;
  /**
   * Register a listener for conversation events (reasoning, toolCall,
   * toolResult, assistantMessage, error). Returns an unsubscribe function.
   * Events are also forwarded to plugin hooks registered via
   * `registration.hooks.onConversationEvent`.
   */
  onConversationEvent: (
    callback: (event: DroneConversationEvent) => void
  ) => () => void;
  renderPromptFragments: () => Promise<string[]>;
  renderPromptFragmentsByPhase: (
    phase: 'header' | 'footer'
  ) => Promise<string[]>;
  getTool: (canonicalName: string) => DroneToolDefinition | undefined;
  executeTool: (
    canonicalName: string,
    input: Record<string, unknown>,
    onProgress?: (chunk: string) => void,
    context?: DroneToolExecutionContext
  ) => Promise<string | DroneToolResult>;
  listTools: () => DroneToolDescriptor[];
  listAllTools: () => DroneToolDescriptor[];
  /** Mount a tool by canonical name (e.g. "file__read"). Returns the tool definition if newly mounted, else undefined. */
  mountTool: (canonicalName: string) => DroneToolDefinition | undefined;
  /** Unmount a mounted tool by canonical name. */
  unmountTool: (canonicalName: string) => DroneToolUnmountResult;
  /** List currently-mounted tools. */
  listMountedTools: () => DroneToolDescriptor[];
  getCapability: <T>(pluginId: string) => T | undefined;
  listPlugins: () => DronePluginStatus[];
  getRegisteredPluginCount: () => number;
  getRegisteredToolCount: () => number;
  getMountedToolCount: () => number;
  getHelpSnippets: () => string[];
  /**
   * Remove all tools registered by a plugin. Used when re-mounting tools
   * after a reconnection (e.g. MCP server respawn) or when handling
   * notifications/tools/list_changed. Clears the plugin's tool list so
   * subsequent registerTool calls for the same names won't hit the
   * duplicate check.
   */
  unregisterPluginTools: (pluginId: string) => void;
  /**
   * Remove a single tool by its canonical name. Used for unmounting
   * individual dynamically-mounted tools (e.g. MCP tools mounted via
   * `__mount_tool`). Silently does nothing if the tool is not found.
   */
  unregisterTool: (canonicalName: string) => void;
  /** Returns the resolved DroneAgentConfig used by the engine. */
  getConfig: () => DroneAgentConfig;
  /** Returns the runtime flag registry, for injecting into the system prompt. */
  getRuntimeFlags: () => RuntimeFlagRegistry;
  /** Build header system messages from the host-provided override, if any. */
  buildSystemMessages?: () => Promise<DroneChatMessage[]>;
  /** Build footer messages from the host-provided override, if any. */
  buildFooterMessages?: () => Promise<DroneChatMessage[]>;
  /**
   * Drain queued one-shot system reminders for inclusion in the next LLM
   * call as non-persisted content in a single trailing user message. The
   * conversation service calls this when assembling outgoing messages.
   */
  drainSystemReminders: () => string[];
  /**
   * Clear any queued system reminders without delivering them. Called on
   * session clear so stale reminders never leak into a fresh session.
   */
  clearSystemReminders: () => void;
  /**
   * The session boundary + id generator. Runs `onSessionClear` (outgoing
   * session intact), the mechanical conversation clear, mints a fresh session
   * id, then runs `onSessionRecycle`. The hook/mint steps are gated on the
   * outgoing session having ≥1 turn, so an empty clear is mechanical only.
   * Used by `/clear`, portable-context import, and the NDJSON host commands.
   */
  clearSession: () => Promise<void>;
  /**
   * The engine-owned current session id (host-seeded, re-minted on recycle).
   * Session-id owners (the swarm plugin) read this instead of minting their
   * own. Also exposed to plugins via `_runtime.getSessionId()`.
   */
  getSessionId: () => string;
  /**
   * Queue a one-shot, non-persisted system reminder for the next LLM call.
   * Used by listen-mode hosts to inject a per-turn instruction (e.g. the
   * room "decide whether to respond" prompt) without touching session history.
   */
  queueSystemReminder: (content: string) => void;
  /**
   * Set the host's elicitation capability. Must be called by the CLI shell
   * or TUI App BEFORE any workflow runs (and before `onSessionStart` if
   * plugins want to elicit during session bootstrap).
   */
  setElicitation: (capability: DroneElicitation | undefined) => void;
  /** Returns the host's elicitation capability, or undefined in non-interactive modes. */
  getElicitation: () => DroneElicitation | undefined;
  /**
   * Run a registered workflow by canonical name (`<plugin>.<workflow>`).
   * Builds the workflow context (with `elicit`, `projectDir`, `config`,
   * `requestCapability`, and `enablePlugin`) and normalizes the workflow's
   * return value into a `DroneWorkflowResult` shape.
   */
  runWorkflow: (
    canonicalName: string,
    args: Record<string, unknown>
  ) => Promise<DroneWorkflowResult>;
  /**
   * Dispatch a user-entered line to the first matching registered slash
   * command from an enabled plugin. Returns `true` if a handler claimed
   * the line, `false` if no registered command matched. The host should
   * check this before its own hardcoded dispatch chain.
   */
  dispatchSlashCommand: (
    line: string,
    ctx: Omit<DroneSlashCommandContext, 'line' | 'args'>
  ) => Promise<boolean>;
  /**
   * Classify a user-entered line WITHOUT executing it. Used by hosts that
   * route user input while the LLM is busy (TUI onSubmit, remote steering
   * via `submitUserMessage`). Returns:
   *   - `{ kind: 'unknown' }` — no registered command matches the line;
   *   - `{ kind: 'command', command, behavior, invocation, strippedLine }` —
   *     the matching `DroneSlashCommand`, its resolved busy behavior
   *     (with a universal `--now` flag overriding queue→immediate), the
   *     parsed invocation, and the line with `--now` stripped (ready for
   *     dispatch — `--now` never leaks into handler args).
   * The match rule is identical to `dispatchSlashCommand` (plugin commands
   * checked before built-in commands; exact match or command+space/tab).
   */
  classifySlashCommand: (line: string) =>
    | { kind: 'unknown' }
    | {
        kind: 'command';
        command: DroneSlashCommand;
        behavior: boolean;
        invocation: import('drone-core').DroneSlashInvocation;
        strippedLine: string;
      };
  /** Returns all slash commands (plugin + built-in) for help listings. */
  getSlashCommands: () => DroneSlashCommand[];
  /**
   * Register a built-in slash command (lower precedence than plugin commands).
   * Built-in commands are checked after plugin commands during dispatch.
   */
  registerBuiltinSlashCommand: (command: DroneSlashCommand) => void;
  /** Returns all built-in slash commands. */
  getBuiltinSlashCommands: () => DroneSlashCommand[];
};

export type CreateDronePluginEngineOptions = {
  plugins: DronePlugin[];
  config: DroneAgentConfig;
  logger?: DroneLogger;
  logToStderr?: boolean;
  debugFlags?: DebugFlagRegistry;
  referenceCapability?: DroneReferenceCapability;
  /**
   * The engine's session manager. Required for portable-context export/import
   * (the boundary snapshot reads turns) and for `/clear`'s empty gate.
   */
  sessionManager: import('./session-manager.js').DroneSessionManager;
  /**
   * Mechanical session clear: drain queues/steers/reminders, reset guardrail
   * counters, empty the turns. Wired by the host after the conversation
   * service exists (mutable ref read at call time). Called by
   * `engine.clearSession()` between the `onSessionClear` hooks and the id mint.
   */
  clearConversation: () => void;
  /**
   * Host-seeded session id (`--session-id` → `DRONE_SESSION_ID` →
   * `agent-<Date.now()>` fallback). The engine owns the id from here on and
   * mints a fresh one on recycle.
   */
  sessionId?: string;
  /**
   * Plugin-namespaced CLI flags (`--<pluginId>.<flag>[=<value>]`), parsed by
   * the CLI and consumed by plugins via `registration.getCliFlags()`.
   */
  pluginFlags?: Record<string, string | true>;
  runtimeOptions?: {
    subagentId?: string;
    persona?: string;
    swarmSpawned?: boolean;
    extensionHint?: string;
  };
  buildSystemMessages?: () => Promise<DroneChatMessage[]>;
  buildFooterMessages?: () => Promise<DroneChatMessage[]>;
  /**
   * Optional callback to reset the conversation's stuck-detector state
   * (identical-tool-call streak, broken-response counter). Exposed to
   * plugins via the `_runtime` capability so e.g. a subagent return or a
   * user-visible recovery path can clear guardrail detectors.
   */
  resetStuckDetectors?: () => void;
  /**
   * Optional synthetic-turn submission callback. Exposed to plugins via the
   * `_runtime` capability so a swarm listen-mode agent can inject user turns
   * from the WebSocket. Wired by the host after the conversation service is
   * created (mutable ref read at call time).
   */
  submitUserMessage?: (content: string) => Promise<string>;
  /**
   * Optional soft-cancel callback for the current in-flight turn. Exposed to
   * plugins via `_runtime` for the "Stop & Send" steer path.
   */
  cancelCurrentRequest?: () => void;
  /**
   * Optional graceful-exit request for a swarm listen-mode agent. Exposed to
   * plugins via `_runtime` so the beacon can ask the agent to exit over the
   * WebSocket without an OS signal, which also works where SIGTERM is not
   * catchable (Windows).
   */
  onRequestShutdown?: () => void;
};

function createHookBuckets(): HookBuckets {
  return {
    onPluginsLoaded: [],
    onSessionStart: [],
    onBeforePrompt: [],
    onAfterToolCall: [],
    onSessionClear: [],
    onSessionRecycle: [],
    onShutdown: [],
  };
}

export function getDefaultEnabledPluginIds(plugins: DronePlugin[]): string[] {
  return plugins
    .filter(
      plugin => plugin.metadata.required || plugin.metadata.defaultEnabled
    )
    .map(plugin => plugin.metadata.id);
}

function resolveEnabledPluginIds(
  plugins: DronePlugin[],
  config: DroneAgentConfig,
  pluginFlags: Record<string, string | true>
): Set<string> {
  const enabledPluginIds = new Set(getDefaultEnabledPluginIds(plugins));

  for (const [pluginId, on] of Object.entries(config.enabledPlugins)) {
    if (on === true) enabledPluginIds.add(pluginId);
    else if (on === false) enabledPluginIds.delete(pluginId);
  }

  for (const plugin of plugins) {
    if (plugin.metadata.required) enabledPluginIds.add(plugin.metadata.id);
  }

  for (const namespace of pluginFlagNamespaces(pluginFlags)) {
    if (pluginMapIds(plugins).has(namespace)) {
      enabledPluginIds.add(namespace);
    }
  }

  return enabledPluginIds;
}

function pluginFlagNamespaces(
  pluginFlags: Record<string, string | true>
): Set<string> {
  return new Set(Object.keys(pluginFlags).map(key => key.split('.')[0]));
}

function pluginMapIds(plugins: DronePlugin[]): Set<string> {
  return new Set(plugins.map(plugin => plugin.metadata.id));
}

function validatePluginRegistry(
  plugins: DronePlugin[]
): Map<string, DronePlugin> {
  const pluginMap = new Map<string, DronePlugin>();

  for (const plugin of plugins) {
    if (pluginMap.has(plugin.metadata.id)) {
      throw new Error(`Duplicate plugin id detected: ${plugin.metadata.id}`);
    }
    pluginMap.set(plugin.metadata.id, plugin);
  }

  return pluginMap;
}

function validateKnownEnabledPlugins(
  enabledOverrides: Record<string, boolean>,
  pluginMap: Map<string, DronePlugin>
): void {
  for (const [pluginId, on] of Object.entries(enabledOverrides)) {
    if (on === true && !pluginMap.has(pluginId)) {
      throw new Error(`Config enabled unknown plugin: ${pluginId}`);
    }
  }
}

function sortPluginsByDependencies(
  plugins: DronePlugin[],
  enabledPluginIds: Set<string>,
  pluginMap: Map<string, DronePlugin>
): DronePlugin[] {
  const sorted: DronePlugin[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function visit(plugin: DronePlugin): void {
    const pluginId = plugin.metadata.id;
    if (!enabledPluginIds.has(pluginId) || visited.has(pluginId)) {
      return;
    }
    if (visiting.has(pluginId)) {
      throw new Error(`Plugin dependency cycle detected at ${pluginId}`);
    }

    visiting.add(pluginId);
    for (const dependency of plugin.metadata.dependencies ?? []) {
      const dependencyPlugin = pluginMap.get(dependency.id);
      if (!dependencyPlugin || !enabledPluginIds.has(dependency.id)) {
        if (dependency.optional) {
          continue;
        }
        throw new Error(
          `Plugin ${pluginId} requires missing or disabled dependency ${dependency.id}`
        );
      }
      visit(dependencyPlugin);
    }
    visiting.delete(pluginId);
    visited.add(pluginId);
    sorted.push(plugin);
  }

  for (const plugin of plugins) {
    visit(plugin);
  }

  return sorted;
}

export function createDronePluginEngine({
  plugins,
  config,
  logger = createConsoleLogger('plugin-engine'),
  logToStderr = false,
  debugFlags = createDebugFlagRegistry(),
  referenceCapability,
  sessionManager,
  clearConversation: clearConversationFromHost,
  sessionId: seededSessionId,
  pluginFlags = {},
  runtimeOptions,
  buildSystemMessages: buildSystemMessagesFromHost,
  buildFooterMessages: buildFooterMessagesFromHost,
  resetStuckDetectors: resetStuckDetectorsFromHost,
  submitUserMessage: submitUserMessageFromHost,
  cancelCurrentRequest: cancelCurrentRequestFromHost,
  onRequestShutdown: onRequestShutdownFromHost,
}: CreateDronePluginEngineOptions): DronePluginEngine {
  const systemReminders = new SystemReminderQueue();
  const pluginMap = validatePluginRegistry(plugins);
  const enabledPluginIds = resolveEnabledPluginIds(
    plugins,
    config,
    pluginFlags
  );
  validateKnownEnabledPlugins(config.enabledPlugins, pluginMap);
  const sortedPlugins = sortPluginsByDependencies(
    plugins,
    enabledPluginIds,
    pluginMap
  );
  let currentSessionId = seededSessionId ?? `agent-${Date.now()}`;

  const hookBuckets = createHookBuckets();
  const promptFragments: DronePromptFragment[] = [];
  const toolRegistry = new ToolRegistry();
  const everMountedTools = new Set<string>();
  let lastNotifiedUnavailable = new Set<string>();
  let unavailableNoticePending = false;
  const workflows = new Map<string, DroneWorkflow>();
  const promptKeys = new Set<string>();
  const capabilities = new Map<string, unknown>();
  const claimedNamespaces = new Set<string>();
  const registeredPlugins: RegisteredPluginState[] = [];
  const runtimeFlagRegistry = createRuntimeFlagRegistry();
  const helpSnippets = new Map<string, string[]>();
  const slashCommands = new Map<string, DroneSlashCommand[]>();
  const builtInSlashCommands: DroneSlashCommand[] = [];

  /**
   * Resolve the first matching registered slash command for a line. Shared
   * by both classification and dispatch so their match rule is guaranteed
   * identical (plugin commands first, then built-ins; exact match or
   * command+space/tab).
   */
  function resolveSlashCommand(line: string): DroneSlashCommand | undefined {
    const match = (commands: DroneSlashCommand[]) => {
      for (const cmd of commands) {
        if (
          line === cmd.command ||
          line.startsWith(cmd.command + ' ') ||
          line.startsWith(cmd.command + '\t')
        ) {
          return cmd;
        }
      }
      return undefined;
    };
    // First: check plugin slash commands (higher precedence).
    for (const [pluginId, commands] of slashCommands) {
      if (!enabledPluginIds.has(pluginId)) continue;
      const cmd = match(commands);
      if (cmd) {
        return cmd;
      }
    }
    return match(builtInSlashCommands);
  }

  // Self-reference so closures created before the return object (e.g. the
  // workflow ctx.agent binding) can reach the fully-assembled engine.
  const engineRef: { current?: DronePluginEngine } = {};
  function thisEngine(): DronePluginEngine {
    if (!engineRef.current) {
      throw new Error('Engine self-reference not ready.');
    }
    return engineRef.current;
  }
  function captureEngine(e: DronePluginEngine): DronePluginEngine {
    engineRef.current = e;
    return e;
  }
  const sessionSafetyTrimWillRunHooks: Array<
    (payload: DroneSessionSafetyTrimPayload) => Promise<void>
  > = [];
  const sessionSafetyTrimAppliedHooks: Array<
    (payload: DroneSessionSafetyTrimPayload) => Promise<void>
  > = [];
  const conversationEventHooks: Array<
    (event: DroneConversationEvent) => Promise<void>
  > = [];
  const externalConversationEventListeners: Array<
    (event: DroneConversationEvent) => void
  > = [];
  let elicitationCapability: DroneElicitation | undefined;
  const logToolChange = (kind: string, detail: string): void => {
    if (debugFlags.isEnabled('tools')) {
      console.error(`[tools:${kind}] ${detail}`);
    }
  };

  const dispatchConversationEvent = async (
    event: DroneConversationEvent
  ): Promise<void> => {
    for (const callback of conversationEventHooks) {
      await callback(event);
    }
    for (const callback of externalConversationEventListeners) {
      callback(event);
    }
  };

  /**
   * Mount a tool and remember it was mounted at least once this session. The
   * disclosure fragment diffs this set against the currently-mounted set.
   */
  function mountTracked(
    canonicalName: string
  ): DroneToolDefinition | undefined {
    const def = toolRegistry.mount(canonicalName);
    if (def) {
      everMountedTools.add(canonicalName);
      logToolChange('mount', canonicalName);
    }
    return def;
  }

  /**
   * Unmount a tool and, unless suppressed, queue the availability notice. A
   * suppressed unmount (`announce: false`) forgets the tool entirely so the
   * model's own `runtime__unmount_tool` never appears in the disclosure.
   */
  function unmountTracked(
    canonicalName: string,
    opts?: { announce?: boolean }
  ): DroneToolUnmountResult {
    const def = toolRegistry.get(canonicalName);
    if (def?.preventUnmount) {
      const reason = `${canonicalName} is an engine-owned tool and cannot be unmounted.`;
      logger.warn(`refusing to unmount ${canonicalName}: engine-owned tool`);
      return { unmounted: false, reason };
    }
    toolRegistry.unmount(canonicalName);
    logToolChange('unmount', canonicalName);
    if (opts?.announce === false) {
      everMountedTools.delete(canonicalName);
    } else {
      scheduleUnavailableNotice();
    }
    return { unmounted: true };
  }

  /**
   * Tools mounted earlier this session that are no longer available, sorted
   * registry-removed first (do-not-call) then auto-unmounted, each alphabetical.
   */
  function computeUnavailableTools(): string[] {
    const mounted = new Set(toolRegistry.listMounted().map(t => t.name));
    return [...everMountedTools]
      .filter(name => !mounted.has(name))
      .sort((a, b) => {
        const aGone = !toolRegistry.get(a);
        const bGone = !toolRegistry.get(b);
        if (aGone !== bGone) return aGone ? -1 : 1;
        return a.localeCompare(b);
      });
  }

  /**
   * Coalesce a burst of removals into one notice. The notice is computed over
   * the net delta at flush time, so a bulk unmount+remount that nets to zero
   * stays silent.
   */
  function scheduleUnavailableNotice(): void {
    if (unavailableNoticePending) return;
    unavailableNoticePending = true;
    queueMicrotask(() => {
      unavailableNoticePending = false;
      const current = new Set(computeUnavailableTools());
      const gained = [...current].filter(n => !lastNotifiedUnavailable.has(n));
      lastNotifiedUnavailable = current;
      if (gained.length > 0) {
        dispatchConversationEvent({
          kind: 'notice',
          content: `[${gained.length} tool(s) are no longer callable]`,
        }).catch(err => logger.error(`disclosure notice failed: ${err}`));
      }
    });
  }

  /**
   * The session boundary: snapshot hooks → mechanical clear → id mint →
   * recycle hooks. Steps 1/3/4 run only when the outgoing session had turns,
   * so an empty clear is purely mechanical (no spurious swarm session).
   */
  async function clearSession(): Promise<void> {
    const turns = sessionManager.getTurns();
    const hadTurns = turns.length > 0;
    if (hadTurns) {
      const payload: DroneSessionClearPayload = {
        sessionId: currentSessionId,
      };
      for (const callback of hookBuckets.onSessionClear) {
        await callback(payload);
      }
    }
    clearConversationFromHost();
    everMountedTools.clear();
    lastNotifiedUnavailable = new Set();
    if (hadTurns) {
      const previousSessionId = currentSessionId;
      currentSessionId = `agent-${Date.now()}`;
      const payload: DroneSessionRecyclePayload = {
        sessionId: currentSessionId,
        previousSessionId,
      };
      for (const callback of hookBuckets.onSessionRecycle) {
        await callback(payload);
      }
    }
  }

  // --- Local functions (declared before the return object so they can ---)
  // --- reference each other and be used in the return object)       ---

  async function doEnablePlugin(pluginId: string): Promise<boolean> {
    // Unknown plugin — nothing to enable.
    const plugin = pluginMap.get(pluginId);
    if (!plugin) {
      return false;
    }
    // Already enabled — idempotent.
    if (enabledPluginIds.has(pluginId)) {
      return true;
    }
    // Validate non-optional dependencies are enabled.
    for (const dep of plugin.metadata.dependencies ?? []) {
      if (!dep.optional && !enabledPluginIds.has(dep.id)) {
        throw new Error(
          `Cannot enable plugin ${pluginId}: requires dependency ${dep.id} which is not enabled`
        );
      }
    }
    // Add to enabled set and register.
    enabledPluginIds.add(pluginId);
    registeredPlugins.push(await registerPlugin(plugin));
    logToolChange('enable-plugin', pluginId);
    logger.info(`enabled plugin: ${pluginId}`);
    // Run the newly-enabled plugin's lifecycle hooks so it catches up. Only
    // THIS plugin's hooks run: a re-run of another plugin's hook is unsafe
    // (e.g. a second registerPromptFragment throws, a second connect leaks).
    for (const hook of hookBuckets.onPluginsLoaded) {
      if (hook.pluginId === pluginId) await hook.fn();
    }
    for (const hook of hookBuckets.onSessionStart) {
      if (hook.pluginId === pluginId) await hook.fn();
    }
    return true;
  }

  async function doAddExternalPlugin(plugin: DronePlugin): Promise<boolean> {
    const pluginId = plugin.metadata.id;
    // Check if already registered (built-in or previously added).
    if (pluginMap.has(pluginId)) {
      return false;
    }
    // Add to registry and enable.
    pluginMap.set(pluginId, plugin);
    enabledPluginIds.add(pluginId);
    // Register it.
    registeredPlugins.push(await registerPlugin(plugin));
    logToolChange('add-external-plugin', pluginId);
    logger.info(`added external plugin: ${pluginId}`);
    // Run the newly-added plugin's lifecycle hooks so it catches up. Only
    // THIS plugin's hooks run; re-running another plugin's hook is unsafe.
    for (const hook of hookBuckets.onPluginsLoaded) {
      if (hook.pluginId === pluginId) await hook.fn();
    }
    for (const hook of hookBuckets.onSessionStart) {
      if (hook.pluginId === pluginId) await hook.fn();
    }
    return true;
  }

  function resolvePluginEnableClosureImpl(ids: string[]): string[] {
    const closure = new Set<string>();
    const visit = (id: string): void => {
      if (closure.has(id)) return;
      const plugin = pluginMap.get(id);
      if (!plugin) {
        throw new Error(`Unknown plugin: ${id}`);
      }
      closure.add(id);
      for (const dep of plugin.metadata.dependencies ?? []) {
        if (!dep.optional) visit(dep.id);
      }
    };
    for (const id of ids) visit(id);
    const ordered = sortPluginsByDependencies(plugins, closure, pluginMap);
    return ordered.map(p => p.metadata.id);
  }

  async function runWorkflow(
    canonicalName: string,
    args: Record<string, unknown>
  ): Promise<DroneWorkflowResult> {
    const workflow = workflows.get(canonicalName);
    if (!workflow) {
      throw new Error(`Unknown workflow: ${canonicalName}`);
    }
    const elicit = elicitationCapability;
    if (!elicit) {
      throw new Error(
        `Workflow ${canonicalName} requested elicitation, but the host did not provide an interactive capability. Use --output-plain or the TUI; do not run workflows with --once.`
      );
    }
    // Lazy per-run ephemeral conversation for agent-assisted steps:
    // created on first ctx.agent() call, shared by all calls in this
    // run, discarded when the run returns.
    let ephemeral: ReturnType<typeof createEphemeralConversation> | undefined;
    const agent = async (prompt: string): Promise<string> => {
      if (!ephemeral) {
        ephemeral = createEphemeralConversation({
          engine: thisEngine(),
          config,
          logger,
        });
      }
      return ephemeral.send(prompt);
    };
    const ctx: DroneWorkflowContext = {
      elicit,
      projectDir: process.cwd(),
      config,
      requestCapability: <T>(pluginId: string) =>
        capabilities.get(pluginId) as T | undefined,
      enablePlugin: (pluginId: string) => doEnablePlugin(pluginId),
      agent,
    };
    const raw = await workflow.run(args, ctx);
    const result = normalizeWorkflowResult(raw);
    if (result.kickMessage) {
      result.kickMessage = buildKickEnvelope(canonicalName, result.kickMessage);
    }
    return result;
  }

  function unregisterPluginToolsImpl(pluginId: string): void {
    // Delete all tools whose canonical name starts with the plugin prefix.
    const prefix = `${pluginId}__`;
    toolRegistry.removeByPrefix(prefix);
    logToolChange('unregister-plugin', pluginId);
    // Also clear the plugin's own tool list so it doesn't hold stale refs.
    const registered = registeredPlugins.find(
      (p: { plugin: { metadata: { id: string } } }) =>
        p.plugin.metadata.id === pluginId
    );
    if (registered) {
      registered.tools = [];
    }
  }

  function unregisterToolImpl(canonicalName: string): void {
    if (!toolRegistry.get(canonicalName)) {
      return;
    }
    toolRegistry.remove(canonicalName);
    logToolChange('unregister', canonicalName);
    for (const registered of registeredPlugins) {
      const idx = registered.tools.findIndex(
        (t: DroneToolDefinition) =>
          getCanonicalToolName(registered.plugin.metadata.id, t.name) ===
          canonicalName
      );
      if (idx >= 0) {
        registered.tools.splice(idx, 1);
        break;
      }
    }
  }

  function listPluginStatuses(): DronePluginStatus[] {
    return plugins.map(plugin => ({
      id: plugin.metadata.id,
      name: plugin.metadata.name,
      enabled: enabledPluginIds.has(plugin.metadata.id),
      required: Boolean(plugin.metadata.required),
      defaultEnabled: Boolean(plugin.metadata.defaultEnabled),
    }));
  }

  async function registerPlugin(
    plugin: DronePlugin
  ): Promise<RegisteredPluginState> {
    const pluginLogger = createConsoleLogger(plugin.metadata.id, {
      toStderr: logToStderr,
    });
    const pluginTools: DroneToolDefinition[] = [];
    const pluginPrompts: DronePromptFragment[] = [];
    const dependencyIds = new Set<string>();
    const optionalDependencyIds = new Set<string>();
    for (const dep of plugin.metadata.dependencies ?? []) {
      if (dep.optional) {
        optionalDependencyIds.add(dep.id);
      } else {
        dependencyIds.add(dep.id);
      }
    }

    const flagNamespace = `${plugin.metadata.id}.`;
    const scopedFlags: Record<string, string | true> = {};
    for (const [key, value] of Object.entries(pluginFlags)) {
      if (key.startsWith(flagNamespace)) {
        scopedFlags[key.slice(flagNamespace.length)] = value;
      }
    }
    claimedNamespaces.add(plugin.metadata.id);

    await plugin.register({
      logger: pluginLogger,
      getConfig: () => config,
      listPlugins: () => listPluginStatuses(),
      enablePlugin: (pluginId: string) => doEnablePlugin(pluginId),
      resolvePluginEnableClosure: (ids: string[]) =>
        resolvePluginEnableClosureImpl(ids),
      getCliFlags: () => scopedFlags,
      registerTool: tool => {
        const canonicalName = getCanonicalToolName(
          plugin.metadata.id,
          tool.name
        );
        if (toolRegistry.get(canonicalName)) {
          throw new Error(`Tool already registered: ${canonicalName}`);
        }
        toolRegistry.add(canonicalName, tool);
        logToolChange('register', canonicalName);
        pluginTools.push(tool);
      },
      registerPromptFragment: fragment => {
        const promptKey = `${plugin.metadata.id}.${fragment.key}`;
        if (promptKeys.has(promptKey)) {
          throw new Error(`Prompt fragment already registered: ${promptKey}`);
        }
        promptKeys.add(promptKey);
        promptFragments.push(fragment);
        pluginPrompts.push(fragment);
      },
      registerHelp: (help: string) => {
        const existing = helpSnippets.get(plugin.metadata.id) ?? [];
        existing.push(help);
        helpSnippets.set(plugin.metadata.id, existing);
      },
      registerWorkflow: workflow => {
        const canonicalName = getCanonicalToolName(
          plugin.metadata.id,
          workflow.name
        );
        if (workflows.has(canonicalName)) {
          throw new Error(`Workflow already registered: ${canonicalName}`);
        }
        workflows.set(canonicalName, workflow);
      },
      registerSlashCommand: command => {
        const existing = slashCommands.get(plugin.metadata.id) ?? [];
        // Check for duplicates within the same plugin.
        if (existing.some(cmd => cmd.command === command.command)) {
          throw new Error(
            `Slash command already registered: ${command.command}`
          );
        }
        existing.push(command);
        slashCommands.set(plugin.metadata.id, existing);
      },
      unregisterSlashCommand: (command: string) => {
        const existing = slashCommands.get(plugin.metadata.id);
        if (!existing) return false;
        const idx = existing.findIndex(cmd => cmd.command === command);
        if (idx === -1) return false;
        existing.splice(idx, 1);
        if (existing.length === 0) slashCommands.delete(plugin.metadata.id);
        return true;
      },
      listSlashCommands: () => [
        ...[...slashCommands.values()].flat(),
        ...builtInSlashCommands,
      ],
      hooks: {
        onPluginsLoaded: callback =>
          hookBuckets.onPluginsLoaded.push({
            pluginId: plugin.metadata.id,
            fn: callback,
          }),
        onSessionStart: callback =>
          hookBuckets.onSessionStart.push({
            pluginId: plugin.metadata.id,
            fn: callback,
          }),
        onBeforePrompt: callback => hookBuckets.onBeforePrompt.push(callback),
        onAfterToolCall: callback => hookBuckets.onAfterToolCall.push(callback),
        onConversationEvent: callback => conversationEventHooks.push(callback),
        onSessionClear: callback => hookBuckets.onSessionClear.push(callback),
        onSessionRecycle: callback =>
          hookBuckets.onSessionRecycle.push(callback),
        onShutdown: (callback, options) =>
          hookBuckets.onShutdown.push({
            fn: callback,
            priority: options?.priority,
          }),
        onSessionSafetyTrimWillRun: callback =>
          sessionSafetyTrimWillRunHooks.push(callback),
        onSessionSafetyTrimApplied: callback =>
          sessionSafetyTrimAppliedHooks.push(callback),
      },
      emitEvent: (event: DroneConversationEvent) => {
        dispatchConversationEvent(event).catch(err => {
          logger.error(`emitEvent dispatch failed: ${err}`);
        });
      },
      offer: capability => {
        // The registry holds ONE capability per plugin id. A second offer()
        // from the same plugin would silently clobber the first, so any
        // consumer that later request()s a field from the overwritten object
        // fails far from the cause (e.g. `getAgentId is not a function`). A
        // plugin that needs to expose several capabilities must offer ONE
        // merged object that satisfies each capability type.
        const pluginId = plugin.metadata.id;
        if (capabilities.has(pluginId)) {
          throw new Error(
            `Plugin ${pluginId} offered a capability twice. The engine keeps at most one capability per plugin id, so the second offer would overwrite the first and break consumers that request() it. Offer one merged object that satisfies every capability this plugin exposes.`
          );
        }
        capabilities.set(pluginId, capability);
      },
      request: <T>(pluginId: string) => {
        // Special case: allow requesting 'runtime' without declaration
        if (pluginId === 'runtime') {
          return capabilities.get('_runtime') as T | undefined;
        }
        if (
          !dependencyIds.has(pluginId) &&
          !optionalDependencyIds.has(pluginId)
        ) {
          throw new Error(
            `Plugin ${plugin.metadata.id} requested undeclared capability ${pluginId}`
          );
        }
        return capabilities.get(pluginId) as T | undefined;
      },
      runWorkflow: (canonicalName, args) => runWorkflow(canonicalName, args),
      requestElicitation: () => elicitationCapability,
      mountTool: (canonicalName: string) => {
        return mountTracked(canonicalName);
      },
      unmountTool: (canonicalName: string) => {
        return unmountTracked(canonicalName);
      },
      listMountedTools: () => {
        return toolRegistry.listMounted();
      },
      unregisterPluginTools: (pluginId: string) => {
        unregisterPluginToolsImpl(pluginId);
      },
      unregisterTool: (canonicalName: string) => {
        unregisterToolImpl(canonicalName);
      },
    });

    return {
      plugin,
      tools: pluginTools,
      prompts: pluginPrompts,
    };
  }

  /**
   * Detect built-in commands that have been overridden by plugin commands
   * and log a warning for each.
   */
  function logOverrideWarnings(): void {
    const pluginCommandSet = new Set<string>();
    for (const [, commands] of slashCommands) {
      for (const cmd of commands) {
        pluginCommandSet.add(cmd.command);
      }
    }
    for (const builtIn of builtInSlashCommands) {
      if (pluginCommandSet.has(builtIn.command)) {
        // Find which plugin overrode it.
        for (const [pluginId, commands] of slashCommands) {
          if (commands.some(cmd => cmd.command === builtIn.command)) {
            logger.warn(
              `⚠ Built-in command ${builtIn.command} overridden by plugin "${pluginId}"`
            );
            break;
          }
        }
      }
    }
  }

  /**
   * Mount every tool whose definition sets `defaultMounted`. These are fixtures
   * the model always needs (for example `subagent__return`).
   */
  function mountDefaultMountedTools(): void {
    for (const tool of toolRegistry.listAll()) {
      if (!tool.defaultMounted) continue;
      if (toolRegistry.isMounted(tool.name)) continue;
      mountTracked(tool.name);
    }
  }

  /**
   * Register the three runtime meta-tools that are always available:
   * runtime__list_tools, runtime__mount_tool, runtime__unmount_tool.
   */
  function registerRuntimeMetaTools(): void {
    const metaTools: DroneToolDefinition[] = [
      {
        name: 'runtime__list_tools',
        alwaysVisible: true,
        preventUnmount: true,
        description:
          'List all registered tools and their mount status. Optionally filter by plugin (e.g. "file"). Pass includeSchemas=true to include input schemas.',
        inputSchema: {
          type: 'object',
          properties: {
            plugin: {
              type: 'string',
              description:
                'Optional plugin ID to filter by (e.g. "file", "git", "mcp").',
            },
            includeSchemas: {
              type: 'boolean',
              description: 'If true, include input schemas in the response.',
            },
          },
          additionalProperties: false,
        },
        execute: async input => {
          const pluginFilter =
            typeof input.plugin === 'string' ? input.plugin : undefined;
          const includeSchemas = input.includeSchemas === true;

          // Always build full descriptors (with real defaultHidden) for filtering.
          let descriptors = toolRegistry.listAll(pluginFilter);

          // Filter by persona visibility (default-hidden + allowedTools overlay).
          const personaCap = capabilities.get('persona') as
            | {
                getFilteredTools: (
                  tools: import('drone-core').DroneToolDescriptor[]
                ) => import('drone-core').DroneToolDescriptor[];
              }
            | undefined;

          const declaredAvailableTools = (
            personaCap
              ? personaCap.getFilteredTools(descriptors)
              : descriptors.filter(t => !t.defaultHidden)
          ).map(t => t.name);

          descriptors = descriptors.filter(
            t =>
              toolRegistry.isMounted(t.name) ||
              declaredAvailableTools.includes(t.name)
          );

          // Build the response, stripping schemas unless requested.
          const tools = descriptors.map(t => {
            const d: DroneToolDescriptor = {
              name: t.name,
              description: t.description,
              mounted: toolRegistry.isMounted(t.name),
            };
            if (includeSchemas) {
              d.inputSchema = t.inputSchema;
              d.defaultHidden = t.defaultHidden;
            }
            return d;
          });

          const mounted = tools.filter(t => t.mounted).length;
          const unmounted = tools.length - mounted;
          return JSON.stringify(
            { toolCount: { total: tools.length, mounted, unmounted }, tools },
            null,
            2
          );
        },
      },
      {
        name: 'runtime__mount_tool',
        alwaysVisible: true,
        preventUnmount: true,
        description:
          'Mount a tool by canonical name (e.g. "file__read"). Once mounted, the tool appears in your tool list with its full schema.',
        inputSchema: {
          type: 'object',
          properties: {
            tool: {
              type: 'string',
              description: 'Canonical tool name to mount (e.g. "file__read").',
            },
          },
          required: ['tool'],
          additionalProperties: false,
        },
        execute: async input => {
          const toolName =
            typeof input.tool === 'string' ? input.tool.trim() : '';
          if (!toolName) {
            throw new Error(
              'runtime__mount_tool requires a non-empty tool name.'
            );
          }

          if (!toolRegistry.get(toolName)) {
            return JSON.stringify(
              {
                success: false,
                error: `Unknown tool: ${toolName}. Use runtime__list_tools to see available tools.`,
              },
              null,
              2
            );
          }
          if (toolRegistry.isMounted(toolName)) {
            return JSON.stringify(
              {
                success: true,
                tool: toolName,
                alreadyMounted: true,
                message: `${toolName} was already mounted.`,
              },
              null,
              2
            );
          }
          const result = mountTracked(toolName);
          return JSON.stringify(
            {
              success: true,
              tool: toolName,
              description: result?.description,
            },
            null,
            2
          );
        },
      },
      {
        name: 'runtime__unmount_tool',
        alwaysVisible: true,
        preventUnmount: true,
        description:
          'Unmount a previously mounted tool by canonical name. Reduces clutter.',
        inputSchema: {
          type: 'object',
          properties: {
            tool: {
              type: 'string',
              description: 'Canonical tool name to unmount.',
            },
          },
          required: ['tool'],
          additionalProperties: false,
        },
        execute: async input => {
          const toolName =
            typeof input.tool === 'string' ? input.tool.trim() : '';
          if (!toolName) {
            throw new Error(
              'runtime__unmount_tool requires a non-empty tool name.'
            );
          }

          const outcome = unmountTracked(toolName, { announce: false });
          if (!outcome.unmounted) {
            return JSON.stringify(
              { success: false, tool: toolName, error: outcome.reason },
              null,
              2
            );
          }
          return JSON.stringify({ success: true, tool: toolName }, null, 2);
        },
      },
    ];

    for (const tool of metaTools) {
      toolRegistry.add(tool.name, tool);
      logToolChange('register', tool.name);
      toolRegistry.mount(tool.name);
      logToolChange('mount', tool.name);
    }
  }

  /**
   * Register the engine-owned footer fragment disclosing tools that were
   * available earlier this session but are no longer available. Sticky (it
   * survives turns) and self-healing: it renders `false` once the unavailable
   * set is empty again.
   */
  function registerUnavailableToolsFragment(): void {
    promptFragments.push({
      key: 'unavailable-tools',
      phase: 'footer',
      render: async () => {
        if (config.session?.announceToolRemovals === false) return false;
        const unavailable = computeUnavailableTools();
        if (unavailable.length === 0) return false;
        const CAP = 20;
        const shown = unavailable.slice(0, CAP);
        const lines = shown.map(name =>
          toolRegistry.get(name)
            ? `- ${name} (Automatically unmounted, mount again if needed)`
            : `- ${name} (Unregistered, do not attempt to call or mount again)`
        );
        const extra = unavailable.length - shown.length;
        if (extra > 0) {
          lines.push(
            `- …and ${extra} more (call runtime__list_tools for the current set)`
          );
        }
        return `# No-longer callable tools\n\nThe following tools were callable earlier in the session but are no longer callable.\n\n${lines.join('\n')}`;
      },
    });
  }

  async function renderFragmentsByPhase(
    phase: 'header' | 'footer'
  ): Promise<string[]> {
    const renderedPrompts = await Promise.all(
      promptFragments
        .filter(fragment => fragment.phase === phase)
        .map(fragment => fragment.render())
    );
    return renderedPrompts.filter(
      (prompt): prompt is string =>
        typeof prompt === 'string' && prompt.length > 0
    );
  }

  return captureEngine({
    initialize: async () => {
      // Register built-in slash commands before plugins load.
      for (const cmd of BUILT_IN_SLASH_COMMANDS) {
        builtInSlashCommands.push(cmd);
      }

      // Set _runtime BEFORE plugin registration so plugins can request it during register()
      capabilities.set('_runtime', {
        subagentId: runtimeOptions?.subagentId,
        persona: runtimeOptions?.persona,
        isSubagent: !!runtimeOptions?.subagentId,
        swarmSpawned: !!runtimeOptions?.swarmSpawned,
        extensionHint: runtimeOptions?.extensionHint,
        pluginFlags,
        debugFlags,
        flags: runtimeFlagRegistry,
        getSessionId: () => currentSessionId,
        resetStuckDetectors: resetStuckDetectorsFromHost,
        submitUserMessage: submitUserMessageFromHost,
        cancelCurrentRequest: cancelCurrentRequestFromHost,
        requestShutdown: onRequestShutdownFromHost,
        queueSystemReminder: (content: string) =>
          systemReminders.queue(content),
        emitEvent: (event: DroneConversationEvent) => {
          dispatchConversationEvent(event).catch(err => {
            logger.error(`emitEvent hook dispatch failed: ${err}`);
          });
        },
      });

      // Seed the reference-expansion capability BEFORE plugin registration so
      // plugins (e.g. skills) can register their kinds during register().
      capabilities.set(
        DRONE_REFERENCE_CAPABILITY_ID,
        referenceCapability ?? createReferenceCapability()
      );

      // Seed the portable-context capability BEFORE plugin registration so
      // contributors (todo/focus/notepad/persona) can register during
      // register(), and so the NDJSON host commands work with no plugin.
      capabilities.set(
        DRONE_PORTABLE_CONTEXT_CAPABILITY_ID,
        createPortableContextCapability({
          sessionManager,
          listAllTools: () => toolRegistry.listAll(),
          listMountedTools: () => toolRegistry.listMounted(),
          mountTool: name => mountTracked(name),
          isToolRegistered: name => Boolean(toolRegistry.get(name)),
          clearSession,
          getSessionId: () => currentSessionId,
          emitEvent: event => {
            dispatchConversationEvent(event).catch(err => {
              logger.error(`portable-context emitEvent failed: ${err}`);
            });
          },
          logger,
        })
      );

      logger.info(`initializing ${sortedPlugins.length} plugin(s)`);
      for (const plugin of sortedPlugins) {
        registeredPlugins.push(await registerPlugin(plugin));
      }

      // Register runtime meta-tools (always available)
      registerRuntimeMetaTools();
      mountDefaultMountedTools();

      // Register the engine-owned tool-availability disclosure fragment last.
      registerUnavailableToolsFragment();

      // Inject enabled plugin list into system prompt
      const enabledPluginList = Array.from(enabledPluginIds).sort().join(', ');
      runtimeFlagRegistry.set('plugins', enabledPluginList);

      // Log override warnings after all plugins are loaded.
      logOverrideWarnings();

      // Warn once per plugin-flag namespace that no enabled plugin claimed.
      for (const namespace of pluginFlagNamespaces(pluginFlags)) {
        if (!claimedNamespaces.has(namespace)) {
          logger.warn(`no enabled plugin owns CLI flag '${namespace}.*'`);
        }
      }

      return registeredPlugins;
    },
    enablePlugin: doEnablePlugin,
    resolvePluginEnableClosure: resolvePluginEnableClosureImpl,
    addExternalPlugin: doAddExternalPlugin,
    runHooks: async (
      hookName: StandardHookName,
      payload?: DroneAfterToolCallPayload
    ) => {
      if (hookName === 'onShutdown') {
        // onShutdown hooks support an optional per-hook priority. Hooks with an
        // explicit numeric priority run first, ascending; hooks without one run
        // last, in registration order (stable). A missing priority preserves the
        // legacy behavior of running after every prioritized hook.
        const prioritized = hookBuckets.onShutdown.filter(
          hook => hook.priority !== undefined
        );
        const implicit = hookBuckets.onShutdown.filter(
          hook => hook.priority === undefined
        );
        prioritized.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
        for (const hook of [...prioritized, ...implicit]) {
          await hook.fn();
        }
        return;
      }
      if (hookName === 'onPluginsLoaded' || hookName === 'onSessionStart') {
        for (const hook of hookBuckets[hookName]) {
          await hook.fn();
        }
        return;
      }

      const callbacks = hookBuckets[hookName] as Array<
        (p?: DroneAfterToolCallPayload) => Promise<void>
      >;
      for (const callback of callbacks) {
        try {
          await callback(payload);
        } catch (hookError) {
          // A failure in onBeforePrompt must not abort the conversation
          // turn or terminate the loop — log it and keep going so the
          // user's message is still processed. Mirrors the non-fatal
          // onAfterToolCall handling in the conversation service.
          if (hookName === 'onBeforePrompt') {
            const msg =
              hookError instanceof Error
                ? hookError.message
                : String(hookError);
            logger.warn(`onBeforePrompt hook error (non-fatal): ${msg}`);
            continue;
          }
          throw hookError;
        }
      }
    },
    runSessionSafetyTrimWillRunHooks: async payload => {
      for (const callback of sessionSafetyTrimWillRunHooks) {
        await callback(payload);
      }
    },
    runSessionSafetyTrimAppliedHooks: async payload => {
      for (const callback of sessionSafetyTrimAppliedHooks) {
        await callback(payload);
      }
    },
    runConversationEventHooks: dispatchConversationEvent,
    onConversationEvent: callback => {
      externalConversationEventListeners.push(callback);
      return () => {
        const idx = externalConversationEventListeners.indexOf(callback);
        if (idx !== -1) externalConversationEventListeners.splice(idx, 1);
      };
    },
    renderPromptFragments: async () => {
      const renderedPrompts = await Promise.all(
        promptFragments.map(fragment => fragment.render())
      );
      return renderedPrompts.filter(
        (prompt): prompt is string =>
          typeof prompt === 'string' && prompt.length > 0
      );
    },
    renderPromptFragmentsByPhase: async phase => renderFragmentsByPhase(phase),
    getTool: canonicalName => toolRegistry.get(canonicalName),
    executeTool: async (canonicalName, input, onProgress, context) => {
      const tool = toolRegistry.get(canonicalName);
      if (!tool) {
        throw new Error(`Unknown tool: ${canonicalName}`);
      }
      return tool.execute(input, onProgress, context);
    },
    listTools: () => toolRegistry.listMounted(),
    listAllTools: () => toolRegistry.listAll(),
    mountTool: canonicalName => mountTracked(canonicalName),
    unmountTool: canonicalName => unmountTracked(canonicalName),
    listMountedTools: () => toolRegistry.listMounted(),
    getCapability: <T>(pluginId: string) =>
      capabilities.get(pluginId) as T | undefined,
    listPlugins: () => listPluginStatuses(),
    getRegisteredPluginCount: () => registeredPlugins.length,
    getRegisteredToolCount: () => toolRegistry.getTotalCount(),
    getMountedToolCount: () => toolRegistry.getMountedCount(),
    getConfig: () => config,
    getRuntimeFlags: () => runtimeFlagRegistry,
    buildSystemMessages: buildSystemMessagesFromHost,
    buildFooterMessages: buildFooterMessagesFromHost,
    unregisterPluginTools: (pluginId: string) => {
      unregisterPluginToolsImpl(pluginId);
    },
    drainSystemReminders: () => systemReminders.drainAll(),
    clearSystemReminders: () => systemReminders.clear(),
    clearSession,
    getSessionId: () => currentSessionId,
    queueSystemReminder: (content: string) => systemReminders.queue(content),
    unregisterTool: (canonicalName: string) => {
      unregisterToolImpl(canonicalName);
    },
    getHelpSnippets: () => {
      const result: string[] = [];
      for (const [pluginId, snippets] of helpSnippets) {
        if (enabledPluginIds.has(pluginId)) {
          result.push(...snippets);
        }
      }
      return result;
    },
    setElicitation: capability => {
      elicitationCapability = capability;
    },
    getElicitation: () => elicitationCapability,
    runWorkflow,
    classifySlashCommand: line => {
      const cmd = resolveSlashCommand(line);
      if (!cmd) return { kind: 'unknown' };
      // A universal `--now` overrides queue→immediate for ANY command and is
      // stripped from the line before dispatch, so it never leaks into args.
      const { line: strippedLine, hadNow } = stripNowFlag(line);
      const invocation = parseSlashInvocation(
        strippedLine.slice(cmd.command.length)
      );
      const behavior =
        hadNow ||
        (typeof cmd.busyBehavior === 'function'
          ? cmd.busyBehavior(invocation)
          : (cmd.busyBehavior ?? false));
      return {
        kind: 'command',
        command: cmd,
        behavior,
        invocation,
        strippedLine,
      };
    },

    dispatchSlashCommand: async (line, ctx) => {
      const cmd = resolveSlashCommand(line);
      if (!cmd) return false;
      const { line: strippedLine } = stripNowFlag(line);
      const args = strippedLine
        .slice(cmd.command.length)
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const invocation = parseSlashInvocation(
        strippedLine.slice(cmd.command.length)
      );
      const handled = await cmd.handler({
        ...ctx,
        line: strippedLine,
        args,
        subcommand: invocation.subcommand,
        flags: invocation.flags,
        invocation,
      });
      return handled;
    },
    getSlashCommands: () => {
      const result: DroneSlashCommand[] = [];
      // Plugin commands first.
      for (const [pluginId, commands] of slashCommands) {
        if (enabledPluginIds.has(pluginId)) {
          result.push(...commands);
        }
      }
      // Then built-in commands.
      result.push(...builtInSlashCommands);
      return result;
    },
    registerBuiltinSlashCommand: (command: DroneSlashCommand) => {
      // Check for duplicates.
      if (builtInSlashCommands.some(cmd => cmd.command === command.command)) {
        throw new Error(
          `Built-in slash command already registered: ${command.command}`
        );
      }
      builtInSlashCommands.push(command);
    },
    getBuiltinSlashCommands: () => [...builtInSlashCommands],
  });
}

function normalizeWorkflowResult(
  raw: DroneWorkflowRunReturn | undefined | null
): DroneWorkflowResult {
  if (raw === undefined || raw === null) {
    return { toolResult: '{}' };
  }
  if (typeof raw === 'string') {
    return { toolResult: raw };
  }
  // Treat any object with at least one of `kickMessage`/`toolResult` as a
  // result shape (don't JSON.stringify it). Anything else gets serialized.
  if (
    typeof raw === 'object' &&
    ('kickMessage' in raw || 'toolResult' in raw)
  ) {
    const result: DroneWorkflowResult = {};
    if (typeof raw.kickMessage === 'string') {
      result.kickMessage = raw.kickMessage;
    }
    if ('continueSession' in raw && typeof raw.continueSession === 'boolean') {
      result.continueSession = raw.continueSession;
    }
    if (typeof raw.toolResult === 'string') {
      result.toolResult = raw.toolResult;
    }
    return result;
  }
  return { toolResult: JSON.stringify(raw) };
}
