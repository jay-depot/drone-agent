import type { ReactNode } from 'react';
import type {
  DroneReasoningLevel,
  DroneSlashCommandSessionManager,
  DroneImageContent,
} from 'drone-core';
import type { DronePluginEngine } from '../runtime/plugin-engine.js';

/**
 * A mid-panel widget registered by a plugin.
 *
 * `id` must be unique across all widgets. `label` is a short header string
 * shown before the widget's content (e.g. "TODO"). `getContent()` returns
 * the lines to render; return an empty array to hide the widget. Each line
 * is rendered inline in a horizontal bar.
 */
export type MidPanelWidget = {
  id: string;
  label: string;
  getContent: () => string[];
};

/**
 * Structural check that a capability object really is a mid-panel widget.
 * Widget discovery iterates every enabled plugin's capability, so this is
 * the filter that keeps non-widget capabilities out of the mid panel.
 */
export function isMidPanelWidget(widget: unknown): widget is MidPanelWidget {
  return (
    typeof widget === 'object' &&
    widget !== null &&
    typeof (widget as MidPanelWidget).id === 'string' &&
    typeof (widget as MidPanelWidget).label === 'string' &&
    typeof (widget as MidPanelWidget).getContent === 'function'
  );
}

/** How prominently an alert renders. */
export type StatusAlertSeverity = 'warning' | 'error';

/** A persistent single-line warning contributed by a plugin. */
export type StatusAlert = {
  /** Stable id. Also the React key. */
  id: string;
  severity: StatusAlertSeverity;
  /** One line. No trailing newline. */
  text: string;
};

/** A plugin capability that can contribute a status alert. */
export type StatusAlertProvider = {
  getStatusAlert: () => StatusAlert | null;
};

/**
 * Structural check that a capability can contribute a status alert. Alert
 * discovery iterates every enabled plugin's capability, so this is the filter
 * that keeps non-alert capabilities out of the alert bar.
 */
export function isStatusAlertProvider(x: unknown): x is StatusAlertProvider {
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof (x as StatusAlertProvider).getStatusAlert === 'function'
  );
}

/**
 * A single entry in the chat log.
 *
 * `id` is a stable React key. `kind` categorises the entry for
 * color/prefix rendering. `text` is the primary content; multi-line
 * strings render with hard newlines.
 */
export type ChatEntry = {
  /**
   * Stable id used as a React key. Numbers come from a monotonic
   * counter in App; strings are reserved for plugin-injected entries.
   */
  id: number | string;
  /** Categorises the entry for color/prefix. */
  kind:
    | 'info'
    | 'user'
    | 'reasoning'
    | 'toolCall'
    | 'toolResult'
    | 'error'
    | 'plain'
    | 'success'
    | 'markdown'
    | 'compaction'
    | 'notice'
    | 'aside';
  /** Primary text. Multi-line strings render with hard newlines. */
  text: string;
  /**
   * Pre-rendered node for the <Static> scrollback. When present, ChatLog
   * renders this instead of renderEntry(text), preserving the live
   * component's formatting (color, structure) in history.
   */
  node?: ReactNode;
};

/**
 * A single item in the tail region — a live-updating component that
 * will later be committed to the <Static> scrollback.
 *
 * `id` is a stable React key. `kind` categorises the item for
 * rendering. `component` is the live React element that re-renders
 * as state changes. `toEntry()` returns the ChatEntry to append
 * to <Static> when this item is committed.
 *
 * Color wrap fix: each tail component wraps its entire content in a
 * single `<Text color={...} wrap="wrap">` element, so Ink applies
 * the color across all soft-wrapped continuation lines.
 */
export type TailItem = {
  id: string;
  kind: 'reasoning' | 'toolCall' | 'assistantMessage' | 'compaction';
  component: React.ReactNode;
  toEntry: () => Omit<ChatEntry, 'id'>;
};

/** Options for creating the TUI. */
export type DroneTuiOptions = {
  engine: Pick<
    DronePluginEngine,
    | 'listTools'
    | 'listPlugins'
    | 'getRegisteredPluginCount'
    | 'getRegisteredToolCount'
    | 'getMountedToolCount'
    | 'getCapability'
    | 'runHooks'
    | 'executeTool'
    | 'getHelpSnippets'
    | 'renderPromptFragments'
    | 'getConfig'
    | 'buildSystemMessages'
    | 'buildFooterMessages'
    | 'dispatchSlashCommand'
    | 'setElicitation'
    | 'onConversationEvent'
    | 'runWorkflow'
    | 'getSlashCommands'
    | 'classifySlashCommand'
    | 'getTool'
  >;
  conversation: {
    sendUserMessage: (
      prompt: string,
      onEvent?: (
        event: import('../runtime/conversation-service.js').ConversationEvent
      ) => void,
      images?: DroneImageContent[],
      options?: { skipCommandHint?: boolean }
    ) => Promise<string>;
    clearSession: () => void;
    getEstimatedContextUsagePercent: () => Promise<number>;
    setModel: (newModel: string) => void;
    getModel: () => string;
    getReasoningLevel: () => DroneReasoningLevel | undefined;
    setReasoningLevel: (level: DroneReasoningLevel | undefined) => void;
    enqueueUserMessage?: (prompt: string) => void;
    /** Enqueue a slash-command line for the next loop boundary. */
    enqueueSlashCommand?: (line: string) => void;
    /** Wire the host's slash-command context (colored logger/exit/printHelp). */
    setSlashCommandContext?: (
      builder: () => Omit<
        import('drone-core').DroneSlashCommandContext,
        'line' | 'args'
      >
    ) => void;
    cancelCurrentRequest?: () => void;
    /** Inject a message into the in-flight round (wired from the service). */
    steerMessage?: (content: string) => Promise<void>;
    /** Ask an ephemeral side question (wired from the service). */
    askAside?: (question: string) => Promise<string>;
    getDebugSubsystems: () => string[];
    enableDebugSubsystem: (name: string) => void;
    disableDebugSubsystem: (name: string) => void;
  };
  sessionManager: DroneSlashCommandSessionManager;
  model: string;
  logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  /**
   * When set (CLI `--workflow` host mode), the App runs this workflow once
   * on mount: elicitations render inline in the TUI, tool activity streams
   * through the normal event subscription, and a kickMessage reply is sent
   * as a normal chat turn.
   */
  initialWorkflow?: { name: string; args: Record<string, unknown> };
  /**
   * Called after the initial workflow completes (or fails). `continueSession`
   * mirrors the workflow's own flag: true → the host keeps the session live;
   * false → the host may exit (the App exits itself in that case).
   */
  onWorkflowComplete?: (info: { continueSession: boolean }) => void;
  /**
   * Pre-rendered chat-log entries committed on mount. Used by the host to
   * surface startup work that ran before the App subscribed to conversation
   * events (e.g. a `--swarm.session-import` summary).
   */
  initialEntries?: ChatEntry[];
  /**
   * How often plugin status alerts are polled, in milliseconds. Defaults to
   * `STATUS_ALERT_POLL_MS`. Tests inject a short value so a clearing alert is
   * observable without a fake-timer render race.
   */
  alertPollMs?: number;
};
