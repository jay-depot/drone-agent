// ── Plugin system types ────────────────────────────────────────────

import type { DroneReasoningLevel } from './config-types.js';
import type {
  DroneToolCall,
  DroneToolJsonSchema,
  DroneToolResult,
  DroneImageContent,
} from './session-types.js';
import type { DroneAgentConfig } from './config-types.js';

// ── Plugin infrastructure ─────────────────────────────────────────

export type DronePlugin = {
  metadata: import('./config-types.js').DronePluginMetadata;
  register: (registration: DronePluginRegistration) => Promise<void>;
};

export type DroneToolExecutionContext = {
  /** Signal the conversation loop to stop after processing the current tool batch. */
  stopLoop?: () => void;
};

export type DroneToolDefinition = {
  name: string;
  description: string;
  inputSchema?: DroneToolJsonSchema;
  /**
   * If true, this tool is hidden from the LLM by default unless the active
   * persona explicitly includes it via `allowedTools`. Useful for powerful
   * or swarm-scoped tools (wiki write, principles store, etc.) that should
   * be opt-in rather than always available.
   */
  defaultHidden?: boolean;
  /**
   * If true, this tool is exempt from the active persona's `allowedTools`
   * inclusion patterns. An explicit `!` exclusion pattern still hides the
   * tool. The engine sets this on its own meta-tools.
   */
  alwaysVisible?: boolean;
  /**
   * If true, the engine refuses to unmount this tool. The engine owns the
   * tool and guarantees its presence. The unmount guard in `unmountTracked`
   * reads this flag.
   */
  preventUnmount?: boolean;
  /**
   * If true, the engine mounts this tool at start, and the tool is always
   * visible to the model. A default-mounted tool is a fixture that the model
   * always needs. Do not combine this field with `defaultHidden`.
   */
  defaultMounted?: boolean;
  /** Optional custom React component for rendering in the TUI tail region. */
  renderComponent?: (
    state: import('./session-types.js').ToolRenderState
  ) => unknown;
  execute: (
    input: Record<string, unknown>,
    onProgress?: (chunk: string) => void,
    context?: DroneToolExecutionContext
  ) => Promise<string | DroneToolResult>;
};

/**
 * Result of an unmount request. `unmounted` is false when the engine refused
 * the request. `reason` explains the refusal.
 */
export type DroneToolUnmountResult = {
  unmounted: boolean;
  reason?: string;
};

export type DronePromptFragment = {
  key: string;
  phase: 'header' | 'footer';
  render: () => Promise<string | false>;
};

/**
 * Payload delivered to `onAfterToolCall` callbacks. `calls` lists every tool
 * call executed in the round that just finished — a parallel batch from one
 * LLM response, or a single entry for slash-command-driven executions — in
 * execution order, with the raw inputs as received.
 */
export type DroneAfterToolCallPayload = {
  calls: Array<{
    name: string;
    arguments: Record<string, unknown>;
  }>;
};

/**
 * Payload delivered to `onSessionClear` callbacks. The outgoing session is
 * still intact (turns present, old id) when this fires — it is the boundary
 * snapshot point, before the mechanical clear. Optional so existing zero-arg
 * callbacks stay valid.
 */
export type DroneSessionClearPayload = { sessionId: string };

/**
 * Payload delivered to `onSessionRecycle` callbacks, which fire after the
 * session has been cleared and a fresh id minted. `sessionId` is the new id;
 * `previousSessionId` is the id of the session that just ended. Session-id
 * owners (e.g. the swarm plugin) re-register under the new id here.
 */
export type DroneSessionRecyclePayload = {
  sessionId: string;
  previousSessionId: string;
};

export type DronePluginHooks = {
  onPluginsLoaded: (callback: () => Promise<void>) => void;
  onSessionStart: (callback: () => Promise<void>) => void;
  onBeforePrompt: (callback: () => Promise<void>) => void;
  onAfterToolCall: (
    callback: (payload?: DroneAfterToolCallPayload) => Promise<void>
  ) => void;
  onConversationEvent: (
    callback: (
      event: import('./session-types.js').DroneConversationEvent
    ) => Promise<void>
  ) => void;
  onShutdown: (
    callback: () => Promise<void>,
    options?: { priority?: number }
  ) => void;
  onSessionClear: (
    callback: (payload?: DroneSessionClearPayload) => Promise<void>
  ) => void;
  onSessionRecycle: (
    callback: (payload: DroneSessionRecyclePayload) => Promise<void>
  ) => void;
  onSessionSafetyTrimWillRun: (
    callback: (
      payload: import('./session-types.js').DroneSessionSafetyTrimPayload
    ) => Promise<void>
  ) => void;
  onSessionSafetyTrimApplied: (
    callback: (
      payload: import('./session-types.js').DroneSessionSafetyTrimPayload
    ) => Promise<void>
  ) => void;
};

/**
 * The set of hook names that `engine.runHooks` accepts — all
 * `DronePluginHooks` keys except the safety-trim hooks (which use
 * their own dedicated engine methods with payloads).
 */
export type DroneStandardHookName = Exclude<
  keyof DronePluginHooks,
  | 'onSessionSafetyTrimWillRun'
  | 'onSessionSafetyTrimApplied'
  | 'onConversationEvent'
>;

export type DronePluginStatus = {
  id: string;
  name: string;
  enabled: boolean;
  required: boolean;
  defaultEnabled: boolean;
};

export type DronePluginRegistration = {
  logger: import('./session-types.js').DroneLogger;
  getConfig: () => DroneAgentConfig;
  /**
   * List every registered plugin with its resolved enablement state, as
   * computed by the engine (defaults → config overrides → `required` →
   * CLI-flag namespaces). Lets a plugin observe whether another plugin is
   * active without reaching into the engine.
   */
  listPlugins: () => DronePluginStatus[];
  /**
   * Enable a plugin in the running session. Returns `false` if the id is
   * unknown, `true` if enabled or already enabled. Throws if a required
   * dependency is not enabled.
   */
  enablePlugin: (pluginId: string) => Promise<boolean>;
  /**
   * Resolve the ids plus every required transitive dependency, dependency
   * first, de-duplicated. Throws on an unknown id, a cycle, or a missing
   * non-optional dependency.
   */
  resolvePluginEnableClosure: (ids: string[]) => string[];
  /**
   * This plugin's CLI flags, with the `"<pluginId>."` namespace stripped.
   * Values are the raw strings the user passed, or `true` for flag-only
   * forms. Populated from `--<pluginId>.<flag>[=<value>]` arguments.
   */
  getCliFlags: () => Record<string, string | true>;
  registerTool: (tool: DroneToolDefinition) => void;
  registerPromptFragment: (fragment: DronePromptFragment) => void;
  registerHelp: (help: string) => void;
  registerWorkflow: (workflow: DroneWorkflow) => void;
  /**
   * Register a slash command handler. When the user enters a line
   * starting with `command` (e.g. `/persona`), the engine dispatches
   * to the handler instead of the host's hardcoded dispatch chain.
   * Multiple plugins may register different commands; only commands
   * from enabled plugins are dispatched.
   */
  registerSlashCommand: (command: DroneSlashCommand) => void;
  /** Unregister one slash command of this plugin. Returns true when removed. */
  unregisterSlashCommand?: (command: string) => boolean;
  /** List every registered slash command (built-in and plugin). */
  listSlashCommands?: () => DroneSlashCommand[];
  hooks: DronePluginHooks;
  /**
   * Emit a conversation event into the engine's shared event stream — the same
   * one the conversation service and `_runtime.emitEvent` feed. Plugins use
   * this to publish session-parameter and lifecycle events (`personaChanged`,
   * `focusChanged`, `macroExecuted`, `sessionStarted`) that consumers like the
   * swarm buffering plugin observe via `onConversationEvent`. Fire-and-forget;
   * safe to call outside a conversation round.
   */
  emitEvent: (
    event: import('./session-types.js').DroneConversationEvent
  ) => void;
  offer: <T>(capability: T) => void;
  request: <T>(pluginId: string) => T | undefined;
  /**
   * Run a workflow registered by any plugin. Used by tools that
   * want to delegate to a workflow so all entry points share one
   * implementation. Returns the same shape as `DronePluginEngine.runWorkflow`.
   */
  runWorkflow: (
    canonicalName: string,
    args: Record<string, unknown>
  ) => Promise<DroneWorkflowResult>;
  /**
   * Mount a tool by its canonical name (`pluginId__toolName`). Makes the
   * tool visible to the LLM immediately. Returns the tool definition if
   * found and not already mounted, or `undefined` if the tool is not
   * registered. Used by plugins that register tools dynamically and
   * want them available without requiring the LLM to mount them first.
   */
  mountTool: (canonicalName: string) => DroneToolDefinition | undefined;
  /**
   * Unmount a tool by its canonical name (`pluginId__toolName`). The tool
   * remains registered but is hidden from the LLM. Silently does nothing
   * if the tool is not found or not mounted. Used by plugins that manage
   * their own tool lifecycle (e.g. MCP plugin's unmount_tool).
   */
  unmountTool: (canonicalName: string) => DroneToolUnmountResult;
  /**
   * List all currently-mounted tools as `DroneToolDescriptor` objects.
   * Used by plugins that need to enumerate what is currently visible to
   * the LLM (e.g. the persona plugin's applyToolPremount which unmounts
   * everything non-runtime before mounting a new persona's tools).
   */
  listMountedTools: () => import('./session-types.js').DroneToolDescriptor[];
  /**
   * Returns the host's elicitation capability (set by the CLI shell or
   * the TUI at engine init time). Lets plugins ask the user structured
   * questions (closed-set or freeform) without coupling to a host.
   * Returns `undefined` in non-interactive modes (e.g. `--once`).
   */
  requestElicitation: () => DroneElicitation | undefined;
  /**
   * Remove all tools previously registered by the given plugin ID.
   * Used when re-mounting tools after a reconnection (e.g. MCP server
   * respawn) or when handling notifications/tools/list_changed.
   * Clears the plugin's tool list so subsequent registerTool calls
   * for the same names won't hit the duplicate check.
   */
  unregisterPluginTools: (pluginId: string) => void;
  /**
   * Remove a single tool by its canonical name (`pluginId__toolName`).
   * Used for unmounting individual dynamically-mounted tools (e.g. MCP
   * tools mounted via `__mount_tool` that are no longer needed or whose
   * server no longer lists them). Silently does nothing if the tool
   * name is not found.
   */
  unregisterTool: (canonicalName: string) => void;
};

// ── Elicitation types ───────────────────────────────────────────────

export type DroneElicitationQuestionChoice = {
  value: string;
  label: string;
};

/**
 * One question for the host to render. Exactly one of `choices` or
 * `freeform: true` must be set. Hosts validate this at `ask()` time.
 */
export type DroneElicitationQuestion = {
  id: string;
  prompt: string;
  /** Closed-set answers. Omit (and set `freeform: true`) for open text. */
  choices?: DroneElicitationQuestionChoice[];
  /** When true, accept arbitrary text input. Mutually exclusive with `choices`. */
  freeform?: boolean;
  placeholder?: string;
  /** For closed-set: returned on empty input. For freeform: returned on empty input. */
  defaultValue?: string;
  /**
   * Optional short label printed before the user's response (readline host).
   * The TUI host renders the prompt inline and ignores this field.
   */
  inputLabel?: string;
};

/** Answers keyed by question id. Always strings. */
export type DroneElicitationAnswers = Record<string, string>;

export type DroneElicitation = {
  ask: (
    questions: DroneElicitationQuestion[]
  ) => Promise<DroneElicitationAnswers>;
};

// ── Workflow types ──────────────────────────────────────────────────

/**
 * Context passed to a workflow's `run` function. Bundles everything a
 * workflow commonly needs (elicitation, project dir, config, and a way to
 * resolve other plugin capabilities) without leaking the raw engine handle.
 */
export type DroneWorkflowContext = {
  elicit: DroneElicitation;
  projectDir: string;
  config: DroneAgentConfig;
  /**
   * Re-exposed reference to `registration.request`. Lets a workflow resolve
   * another plugin's capability (e.g. the `ollama` provider) without
   * needing the engine handle directly.
   */
  requestCapability: <T>(pluginId: string) => T | undefined;
  /**
   * Dynamically enable and register a plugin mid-session.
   * Returns `true` if the plugin was enabled (or was already enabled),
   * `false` if the plugin ID is unknown. Throws if a hard dependency
   * is not enabled.
   *
   * This is the key mechanism for bootstrap workflows: after writing
   * plugin config to disk, the workflow can immediately enable the
   * plugins so they're available for the kickMessage chat turn.
   */
  enablePlugin: (pluginId: string) => Promise<boolean>;
  /**
   * Run one agent-assisted step inside the workflow: `prompt` is sent as a
   * synthetic user turn through the full conversation machinery (registered
   * tools, guardrails, conversation events), and the final assistant reply
   * is returned as a string.
   *
   * Agent steps share a workflow-scoped EPHEMERAL conversation with the
   * other `agent` calls of the same workflow run: later steps see what
   * earlier steps concluded, but nothing is written to the main session's
   * chat history or persisted. Uses the active provider/model.
   */
  agent: (prompt: string, opts?: { label?: string }) => Promise<string>;
};

/**
 * Workflows may return any of these shapes; the engine normalizes them.
 *   - object with `kickMessage`/`toolResult`: pass through.
 *   - string: treated as `toolResult`.
 *   - void / undefined: `{ toolResult: '{}' }`.
 *   - raw object: serialized as `{ toolResult: JSON.stringify(obj) }`.
 */
export type DroneWorkflowResult = {
  /** If set, the engine injects this as a synthetic user turn and re-enters the chat loop. */
  kickMessage?: string;
  /**
   * When true, the host keeps the session alive after processing the
   * kickMessage reply (TUI stays open; plain mode drops into the
   * interactive loop) instead of exiting. The workflow owns this flag.
   */
  continueSession?: boolean;
  /** Human-readable JSON for the tool caller. Defaults to '{}' if the workflow produces nothing else. */
  toolResult?: string;
};

export type DroneWorkflowRunReturn =
  DroneWorkflowResult | void | string | Record<string, unknown>;

export type DroneWorkflow = {
  /** Unique within the registering plugin. */
  name: string;
  description: string;
  /** Documents the input args the workflow accepts; surfaced as `--workflow-arg key=value` help. */
  inputSchema?: import('./session-types.js').DroneToolJsonSchema;
  run: (
    input: Record<string, unknown>,
    ctx: DroneWorkflowContext
  ) => Promise<DroneWorkflowRunReturn> | DroneWorkflowRunReturn;
};

// ── Slash command types ────────────────────────────────────────────

/**
 * The subset of the session manager a slash-command handler receives.
 * Enough to inject synthetic messages, tool-call/result pairs, and read
 * the current user message. Used by `DroneSlashCommandContext` and the TUI
 * host so both construct the same contract.
 */
export type DroneSlashCommandSessionManager = {
  appendUserMessage: (message: string) => void;
  appendAssistantMessage: (
    content: string,
    toolCalls?: DroneToolCall[]
  ) => void;
  appendToolResult: (
    toolName: string,
    content: string,
    toolCallId?: string
  ) => void;
};

/**
 * Parsed positional/flag structure of the portion of a slash-command line
 * that follows the command token. `subcommand` is the first non-flag token
 * (e.g. `"set"` in `/focus set clear`); `flags` lists every dash-prefixed
 * token in order (e.g. `["all"]` for `/tools --all`). Handlers use this to
 * make subcommand-aware decisions (e.g. `busyBehavior` classifiers).
 */
export type DroneSlashInvocation = {
  /** First non-flag token after the command token, if any. */
  subcommand: string | undefined;
  /** Dash-prefixed tokens after the command token, in order. */
  flags: string[];
};

/**
 * Context passed to a slash command handler. Bundles the host-side
 * services a handler needs (engine for tool execution/capabilities,
 * conversation for model switching, session manager, and a logger)
 * without the handler needing to import host types directly.
 *
 * The host (CLI or TUI) constructs this context at dispatch time.
 */
export type DroneSlashCommandContext = {
  /** The full raw line the user entered, including the leading slash command. */
  line: string;
  /** The subcommand arguments after the command string, split by whitespace. */
  args: string[];
  /**
   * Opt-in parsed invocation: the first non-flag token after the command
   * token (e.g. `"set"` for `/focus set clear`). Set by the engine when it
   * parses the line; absent when a minimal host constructs the context.
   */
  subcommand?: string | undefined;
  /**
   * Opt-in parsed invocation: dash-prefixed tokens after the command token
   * (e.g. `["all"]` for `/tools --all`), in order. Set by the engine when it
   * parses the line.
   */
  flags?: string[];
  /** Opt-in parsed invocation bundling `subcommand` and `flags`. */
  invocation?: DroneSlashInvocation;
  /** Logger for user-facing output (info/warn/error). */
  logger: import('./session-types.js').DroneLogger;
  /** Engine handle for executing tools, running workflows, accessing capabilities. */
  engine: {
    executeTool: (
      canonicalName: string,
      input: Record<string, unknown>,
      onProgress?: (chunk: string) => void,
      context?: DroneToolExecutionContext
    ) => Promise<string | DroneToolResult>;
    /** Optional — may be absent in minimal hosts. */
    runWorkflow?: (
      canonicalName: string,
      args: Record<string, unknown>
    ) => Promise<DroneWorkflowResult>;
    runHooks: {
      (
        hookName: 'onAfterToolCall',
        payload: DroneAfterToolCallPayload
      ): Promise<void>;
      (hookName: DroneStandardHookName): Promise<void>;
    };
    getCapability: <T>(pluginId: string) => T | undefined;
    /**
     * Optional — dispatch a slash command line through the engine's
     * registered slash command handlers. Used by macros to invoke
     * other slash commands.
     */
    dispatchSlashCommand?: (
      line: string,
      ctx: Omit<DroneSlashCommandContext, 'line' | 'args'>
    ) => Promise<boolean>;
    /**
     * Optional — register a listener for conversation events.
     */
    onConversationEvent?: (
      callback: (
        event: import('./session-types.js').DroneConversationEvent
      ) => void
    ) => () => void;
    /** List all plugins (for /plugins). */
    listPlugins?: () => {
      id: string;
      name: string;
      enabled: boolean;
      required: boolean;
      defaultEnabled: boolean;
    }[];
    /** List all tools (for /tools). */
    listTools?: () => import('./session-types.js').DroneToolDescriptor[];
    /** List all registered tools (mounted + unmounted, for /tools --all). */
    listAllTools?: () => import('./session-types.js').DroneToolDescriptor[];
    /** Mount a tool by canonical name (for /tool mount). Returns the tool definition if newly mounted, else undefined. */
    mountTool?: (canonicalName: string) => DroneToolDefinition | undefined;
    /** Unmount a mounted tool by canonical name (for /tool unmount). */
    unmountTool?: (canonicalName: string) => DroneToolUnmountResult;
    /** List currently-mounted tools (for /tool unmount --all). */
    listMountedTools?: () => import('./session-types.js').DroneToolDescriptor[];
    /** Get the total count of registered tools (for /tools). */
    getRegisteredToolCount?: () => number;
    /**
     * The session boundary + id generator (for /clear). Optional — hosts that
     * do not expose it fall back to `conversation.clearSession`.
     */
    clearSession?: () => Promise<void>;
    /** The engine-owned current session id. */
    getSessionId?: () => string;
    /** Render prompt fragments (for /systemprompt). */
    renderPromptFragments?: () => Promise<string[]>;
    /** Build header system messages (config prompt + runtime flags + header prompt fragments). */
    buildSystemMessages?: () => Promise<
      import('./session-types.js').DroneChatMessage[]
    >;
    /** Build footer system messages from footer prompt fragments. */
    buildFooterMessages?: () => Promise<
      import('./session-types.js').DroneChatMessage[]
    >;
    /** Get the resolved config (for /systemprompt). */
    getConfig?: () => import('./config-types.js').DroneAgentConfig;
    /** Get all slash commands (for /help fallback). */
    getSlashCommands?: () => DroneSlashCommand[];
  };
  /**
   * Conversation service for model management. Optional — hosts
   * that don't expose model switching (e.g. non-interactive) may omit.
   */
  conversation?: {
    getModel: () => string;
    setModel: (model: string) => void;
    getReasoningLevel: () => DroneReasoningLevel | undefined;
    setReasoningLevel: (level: DroneReasoningLevel | undefined) => void;
    sendUserMessage: (
      prompt: string,
      onEvent?: (event: unknown) => void,
      images?: DroneImageContent[],
      options?: { skipCommandHint?: boolean }
    ) => Promise<string>;
    /** Clear the session (for /clear). */
    clearSession?: () => void;
    /** Enqueue a message to be processed at the next loop boundary. */
    enqueueUserMessage?: (prompt: string) => void;
    /** Enqueue a slash-command line to be processed at the next loop boundary. */
    enqueueSlashCommand?: (line: string) => void;
    /** Soft-cancel the current in-flight request. */
    cancelCurrentRequest?: () => void;
    /** Inject a message into the in-flight round; sends normally when idle. */
    steerMessage?: (content: string) => Promise<void>;
    /** Ask an ephemeral side question against a copy of the current context. */
    askAside?: (question: string) => Promise<string>;
    /** Get the list of currently enabled debug subsystems. */
    getDebugSubsystems: () => string[];
    /** Enable a debug subsystem by name (e.g. "llm"). */
    enableDebugSubsystem: (name: string) => void;
    /** Disable a debug subsystem by name (e.g. "llm"). */
    disableDebugSubsystem: (name: string) => void;
    /** Estimated context usage percent (0-100) for /context-style displays. */
    getEstimatedContextUsagePercent?: () => Promise<number>;
  };
  /** Session manager for appending synthetic messages. */
  sessionManager?: DroneSlashCommandSessionManager;
  /** Request the host to exit (for /exit, /quit). */
  exit?: () => void;
  /** Host-provided help display function (TUI passes its printHelp, CLI passes its own). */
  printHelp?: () => void;
};

/**
 * A plugin-registered slash command. When the user enters a line
 * starting with `command` (e.g. `/persona`), the engine dispatches to
 * `handler` with a context carrying the raw line, engine, conversation,
 * and other host services.
 */
export type DroneSlashCommand = {
  /** The command string including leading slash, e.g. `/persona` or `/model`. */
  command: string;
  /** Description for help output. */
  description: string;
  /**
   * The literal positional subcommands this command accepts (e.g.
   * `['create', 'restore', 'delete', 'rename', 'list']`). Used by the
   * bare-command interceptor to decide if a slash-less line is
   * subcommand-shaped. Omit for commands with no positional subcommands.
   * NOTE: this duplicates the set the handler branches on; ADR 335 tracks
   * the 0.2.x consolidation that makes this field the single source.
   */
  subcommands?: string[];
  /**
   * How the host behaves when this command is submitted while the LLM is
   * actively working:
   *   - `undefined` or `false` → queue the command; it runs when the current
   *     task finishes (the universal `--now` flag overrides to immediate);
   *   - `true` → run immediately without queueing;
   *   - `(invocation) => boolean` → subcommand/flag-aware decision.
   */
  busyBehavior?: boolean | ((invocation: DroneSlashInvocation) => boolean);
  /**
   * Handler invoked when the user enters a line starting with `command`.
   * Receives the full raw line and host-side services. Return `true` if
   * the command was handled; `false` to fall through to the next handler.
   */
  handler: (ctx: DroneSlashCommandContext) => Promise<boolean>;
};

// Re-export commonly used types from other modules
export type { DroneToolJsonSchema } from './session-types.js';
