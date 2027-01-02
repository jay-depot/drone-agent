import {
  DroneLlmError,
  createDebugFlagRegistry,
  parseModelSelection,
  resolveConfiguredReasoningLevel,
  toToolResultContent,
  DRONE_REFERENCE_CAPABILITY_ID,
  type DroneGuardrailConfig,
  type DroneGuardrailThresholdConfig,
  type DebugFlagRegistry,
  type DroneChatRequest,
  type DroneChatResponse,
  type DroneReasoningLevel,
} from 'drone-core';
import type {
  DroneAgentConfig,
  DroneChatMessage,
  DroneConversationEvent,
  DroneImageContent,
  DroneLlmCapability,
  DroneLlmProvider,
  DroneLogger,
  DroneReferenceCapability,
  DroneReferenceExpansion,
  DroneSessionSafetyTrimPayload,
  DroneSlashCommandContext,
  DroneToolCall,
  DroneToolDescriptor,
  DroneToolExecutionContext,
} from 'drone-core';
import { randomUUID } from 'node:crypto';
import { coerceOrphanToolMessages } from '../shared/tool-message-integrity.js';
import { buildSystemReminderMessage } from '../shared/system-reminder-envelope.js';
import {
  DEFAULT_RETRY_CONFIG,
  isContextWindowExceeded,
  withBoundedSilentRetry,
  type RetryPolicyConfig,
} from './llm-retry.js';
import type { DronePluginEngine } from './plugin-engine.js';
import type { DroneSessionManager } from './session-manager.js';
import type { ContextBudgetService } from './context-budget-service.js';
import { buildAsideMessages } from './aside.js';
import {
  buildMissedCommandReminder,
  matchFirstTokenCommand,
} from './slash-command-detection.js';
import { buildRequestMessages } from './turn-utils.js';
import { deduplicateToolCalls, toolCallSignature } from './tool-call-utils.js';
import { capToolResultContent, resolveTokenBudget } from './cap-tool-result.js';
import { applyBatchBudget } from './tool-result-budget.js';
import {
  DEFAULT_MAX_IMAGES_PER_MESSAGE,
  capImages,
  referenceImageOmissionMarker,
  toolImageOmissionMarker,
} from './image-cap.js';

export type ConversationEventHandler = (event: DroneConversationEvent) => void;
// Re-export for convenience — used by interactive.ts and tui/types.ts
export type { DroneConversationEvent as ConversationEvent } from 'drone-core';

/**
 * Sentinel value returned by `sendUserMessage` when the current request
 * is cancelled via `cancelCurrentRequest()`.
 */
export const CANCEL_SENTINEL = '__CANCELLED__';

/**
 * A tool call whose `id` is guaranteed to be set. Providers may omit the id,
 * so the conversation service assigns one (via `randomUUID`) before executing,
 * emitting, or persisting the call. The batch event, the per-call events, and
 * the session all correlate on this id.
 */
type ResolvedToolCall = DroneToolCall & { id: string };

const IDENTICAL_CALL_NUDGE =
  'You appear to be stuck in a loop, making the same tool call repeatedly. Try a different approach, use different arguments, or explain why you cannot proceed differently.';
const BROKEN_RESPONSE_HINT =
  'Your last response was empty (no text and no tool calls). Please respond to the user. If you have nothing to say, provide a brief acknowledgment.';

export type ConversationService = {
  sendUserMessage: (
    prompt: string,
    onEvent?: ConversationEventHandler,
    images?: DroneImageContent[],
    options?: { skipCommandHint?: boolean }
  ) => Promise<string>;
  /**
   * Concurrency-safe synthetic-turn submission. If a turn is currently in
   * flight, the message is queued (enqueueUserMessage) and processed when the
   * current turn completes; otherwise it is sent immediately. Multiple plugins
   * may call this concurrently — calls are serialized through an internal
   * mutex. Returns the final assistant reply for the immediate-send path, or
   * an empty string when the message was queued behind an in-flight turn.
   */
  submitUserMessage: (content: string) => Promise<string>;
  clearSession: () => void;
  getMessages: () => DroneChatMessage[];
  getEstimatedContextUsagePercent: () => Promise<number>;
  setModel: (newModel: string) => void;
  getModel: () => string;
  getReasoningLevel: () => DroneReasoningLevel | undefined;
  setReasoningLevel: (level: DroneReasoningLevel | undefined) => void;
  /**
   * Enqueue a user message to be processed when the current loop iteration
   * completes. Has no effect unless a `sendUserMessage` call is in flight.
   * When `sendUserMessage` returns, any remaining queued messages are
   * preserved and will be drained at the start of the next call.
   */
  enqueueUserMessage: (prompt: string) => void;
  /**
   * Enqueue a slash-command line to be processed when the current loop
   * iteration completes. Entries share a single ordered queue with
   * `enqueueUserMessage` (arrival order preserved across kinds).
   */
  enqueueSlashCommand?: (line: string) => void;
  /**
   * Host wiring for slash-command dispatch. When the host has a richer
   * command context (e.g. the TUI's colored logger + exit + printHelp), it
   * supplies a builder via this setter so queued and remote-dispatched
   * commands (submitUserMessage path) run with the same context. Falls
   * back to a bare context (the service's own logger) when unset.
   */
  setSlashCommandContext?: (
    builder: () => Omit<DroneSlashCommandContext, 'line' | 'args'>
  ) => void;
  /** Request soft cancellation of the current in-flight `sendUserMessage`. */
  cancelCurrentRequest: () => void;
  /**
   * Inject a message into the current in-flight round at the next loop
   * boundary, so the model sees it on its very next call. When no turn is in
   * flight, sends the message as a normal round instead.
   */
  steerMessage: (content: string) => Promise<void>;
  /** Ask an ephemeral side question against a copy of the current context. */
  askAside: (question: string) => Promise<string>;
  /** True while a `sendUserMessage` turn is actively processing. */
  isTurnInFlight: () => boolean;
  /** Get the list of currently enabled debug subsystems. */
  getDebugSubsystems: () => string[];
  /** Enable a debug subsystem by name (e.g. "llm"). */
  enableDebugSubsystem: (name: string) => void;
  /** Disable a debug subsystem by name (e.g. "llm"). */
  disableDebugSubsystem: (name: string) => void;
  /**
   * Reset the stuck-error and identical-tool-call streak detectors.
   * Used by the host to clear detectors after user intervention.
   */
  resetStuckDetectors: () => void;
};

type CreateConversationServiceOptions = {
  engine: DronePluginEngine;
  config: DroneAgentConfig;
  logger: DroneLogger;
  sessionManager: DroneSessionManager;
  debugFlags?: DebugFlagRegistry;
  budgetService: ContextBudgetService;
  maxToolIterations?: number;
  /**
   * Number of consecutive tool errors with the same (name, errorCode) before
   * the loop bails with a "model appears stuck" error. Defaults to 3.
   */
  stuckErrorThreshold?: number;
  /**
   * Optional callback invoked when the tool iteration limit is reached.
   * The host can prompt the user to continue. Return `true` to reset the
   * counter and keep going, or `false` to abort with the default error.
   * When omitted, the limit always produces a hard error.
   */
  onToolIterationLimitReached?: (
    currentCount: number,
    maxCount: number
  ) => Promise<boolean>;
  /**
   * Optional callback invoked when the stuck error threshold is reached
   * (same tool failing repeatedly). The host can prompt the user to continue.
   * Return `true` to reset the stuck counter and keep going, or `false` to
   * abort with the default error. When omitted, the threshold always produces
   * a hard error.
   */
  onStuckErrorThresholdReached?: (
    toolName: string,
    errorCode: string | null,
    failureCount: number
  ) => Promise<boolean>;
  /**
   * Optional callback invoked when the broken-response retry limit is
   * reached (empty, reasoning-only, or malformed-tool-call-argument
   * responses). The host can prompt the user to continue. Return `true`
   * to reset and continue, or `false` to return an empty string. When
   * omitted, the limit returns an empty string.
   */
  onBrokenResponseLimitReached?: (
    type: 'empty' | 'reasoning-only' | 'malformed tool-call arguments'
  ) => Promise<boolean>;
  /**
   * Optional callback invoked when the identical tool-call streak limit
   * is reached. The host can prompt the user to continue. Return `true`
   * to reset the streak and continue, or `false` to abort. When omitted,
   * the limit always produces a hard error.
   */
  onIdenticalToolCallLimitReached?: (
    toolName: string,
    args: Record<string, unknown>,
    count: number
  ) => Promise<boolean>;
  /**
   * Optional callback invoked when an LLM chat() failure warrants prompting
   * the user to retry (Tier 2: non-transient HTTP statuses, or Tier 1
   * auto-retries exhausted). The host should present a terse yes/no question
   * (default no). Return `true` to retry, `false` to rethrow the underlying
   * error. When omitted, the conversation service fails fast (rethrows)
   * instead of prompting — this is the non-interactive behavior.
   */
  onRetryPrompt?: (error: DroneLlmError, attempt: number) => Promise<boolean>;
  /**
   * Expand `@` references in a user string before it becomes a session turn.
   * Applied at every direct-append site (sendUserMessage, the deferred
   * 'append' drain, and the mid-round steering loop). Defaults to identity.
   */
  expandUserMessage?: (text: string) => Promise<DroneReferenceExpansion>;
};

export function createConversationService({
  engine,
  config,
  logger,
  debugFlags = createDebugFlagRegistry(),
  sessionManager,
  budgetService,
  maxToolIterations,
  stuckErrorThreshold = 3,
  onToolIterationLimitReached,
  onStuckErrorThresholdReached,
  onBrokenResponseLimitReached,
  onIdenticalToolCallLimitReached,
  onRetryPrompt,
  expandUserMessage,
}: CreateConversationServiceOptions): ConversationService {
  let hasWarnedAboutSafetyTrim = false;
  let reasoningLevel: DroneReasoningLevel | undefined;

  // ── Guardrail config ───────────────────────────────────────────────────
  const guardrail: DroneGuardrailConfig = config.session.guardrail;

  // ── Retry policy ──────────────────────────────────────────────────────
  const retryConfig: RetryPolicyConfig = {
    maxRetries:
      config.session.retry?.maxRetries ?? DEFAULT_RETRY_CONFIG.maxRetries,
    maxWaitMs:
      config.session.retry?.maxWaitMs ?? DEFAULT_RETRY_CONFIG.maxWaitMs,
    promptOnError:
      config.session.retry?.promptOnError ?? DEFAULT_RETRY_CONFIG.promptOnError,
    backoffBaseMs:
      config.session.retry?.backoffBaseMs ?? DEFAULT_RETRY_CONFIG.backoffBaseMs,
    backoffFactor:
      config.session.retry?.backoffFactor ?? DEFAULT_RETRY_CONFIG.backoffFactor,
  };

  /** Fully-resolved threshold with no optional fields. */
  type ResolvedGuardrailThreshold = {
    hintAfter: number;
    maxHints: number;
  };

  const DEFAULT_GUARDRAIL: {
    brokenResponses: ResolvedGuardrailThreshold;
    reasoningOnlyResponses: ResolvedGuardrailThreshold;
    identicalToolCalls: ResolvedGuardrailThreshold;
  } = {
    brokenResponses: { hintAfter: 2, maxHints: 2 },
    reasoningOnlyResponses: { hintAfter: 4, maxHints: 2 },
    identicalToolCalls: { hintAfter: 2, maxHints: 3 },
  };

  /** Resolve a threshold config, filling in any missing field with its default
   * so callers never have to null-check optional schema fields. */
  function resolveThreshold(
    threshold: DroneGuardrailThresholdConfig | undefined,
    defaults: ResolvedGuardrailThreshold
  ): ResolvedGuardrailThreshold {
    return {
      hintAfter: threshold?.hintAfter ?? defaults.hintAfter,
      maxHints: threshold?.maxHints ?? defaults.maxHints,
    };
  }

  /** Fully-resolved guardrail thresholds, with defaults for any missing fields. */
  const resolvedGuardrail = {
    brokenResponses: resolveThreshold(
      guardrail.brokenResponses,
      DEFAULT_GUARDRAIL.brokenResponses
    ),
    reasoningOnlyResponses: resolveThreshold(
      guardrail.reasoningOnlyResponses,
      DEFAULT_GUARDRAIL.reasoningOnlyResponses
    ),
    identicalToolCalls: resolveThreshold(
      guardrail.identicalToolCalls,
      DEFAULT_GUARDRAIL.identicalToolCalls
    ),
  };
  // Dedup is a plain on/off toggle (not a hint/maxHints threshold ladder).
  const dedupToolCallsEnabled = guardrail.deduplicateToolCalls?.enabled ?? true;

  // ── Streak / broken-response state (reset by resetStuckDetectors) ────
  let identicalToolCallStreak = 0;
  let lastIdenticalToolCall: {
    name: string;
    arguments: Record<string, unknown>;
  } | null = null;
  // Per-tier degenerate-response counters: truly-empty and reasoning-only use
  // independent thresholds, so they are counted separately (otherwise a model
  // alternating between the two could conflate their hintAfter/maxHints limits).
  let emptyResponseCount = 0;
  let reasoningOnlyResponseCount = 0;
  let malformedToolCallResponseCount = 0;
  let stuckCount = 0;
  let identicalCallNudgeActive = false;
  let brokenResponseHintActive = false;

  // ── Unified ordered entries queue and cancel support ──────────────────
  // Single source of truth for ALL deferred user intent: steering text and
  // pending slash commands share one queue so arrival order is preserved
  // across kinds (ADR 040 immediate/queued split, v6).
  type PendingEntry =
    { kind: 'text'; content: string } | { kind: 'slash'; line: string };
  const pendingEntries: PendingEntry[] = [];
  // Opt-in mid-round steering (/steer). Kept separate from pendingEntries
  // because its drain point differs: a steering message is absorbed INSIDE the
  // current round, not deferred to a round boundary.
  const steeringMessages: string[] = [];
  let cancelled = false;
  let activeTurnAbort: AbortController | undefined;
  // True while a sendUserMessage turn is actively processing. Used by the
  // concurrency-safe submitUserMessage path to decide queue-vs-send.
  let turnInFlight = false;
  // Serializes submitUserMessage calls so multiple plugins can submit
  // concurrently without interleaving their queue/send decisions.
  let submitChain: Promise<unknown> = Promise.resolve();

  function getLlmCapability(): DroneLlmCapability {
    const llm = engine.getCapability<DroneLlmCapability>('llm');
    if (!llm) {
      throw new Error('LLM provider broker is not available.');
    }
    return llm;
  }

  /**
   * Default `@`-reference expander: resolves the engine's `reference`
   * capability lazily (it is seeded during `initialize()`, after this service
   * is constructed) and falls back to identity when no capability is
   * registered. This makes the capability the single source of truth for every
   * host, so a host never has to remember to wire an expander.
   */
  async function defaultExpandUserMessage(
    text: string
  ): Promise<DroneReferenceExpansion> {
    const capability = engine.getCapability<DroneReferenceCapability>(
      DRONE_REFERENCE_CAPABILITY_ID
    );
    if (!capability) {
      return { text, images: [], notices: [] };
    }
    return capability.expandUserMessage(text);
  }

  const resolveExpandUserMessage =
    expandUserMessage ?? defaultExpandUserMessage;

  function resolveEffectiveMaxToolIterations(): number {
    // Check active persona's toolCallLimit first
    const personaCap = engine.getCapability<{
      getActivePersona: () => { toolCallLimit?: number } | null;
    }>('persona');
    const personaLimit = personaCap?.getActivePersona()?.toolCallLimit;
    if (personaLimit !== undefined && personaLimit > 0) {
      return personaLimit;
    }
    return maxToolIterations ?? config.session.maxToolIterations ?? 50;
  }

  /**
   * Resolve the effective reasoning level: session override → selected model
   * entry → llm-level config (shared helper). Used by the main loop and by the
   * `/btw` side-query so both inherit the same level.
   */
  function resolveEffectiveReasoningLevel(
    providerId: string,
    model: string
  ): DroneReasoningLevel | undefined {
    const selection = parseModelSelection(`${providerId}/${model}`);
    return (
      reasoningLevel ??
      (selection
        ? resolveConfiguredReasoningLevel(config, selection)
        : undefined)
    );
  }

  function getCurrentModel(): string {
    return getLlmCapability().getModel();
  }

  /**
   * Get the list of tools visible to the LLM, filtered by the active
   * persona's `allowedTools` patterns (if any).
   */
  function getLlmTools(): DroneToolDescriptor[] {
    const allTools = engine.listTools();
    const personaCap = engine.getCapability<{
      getFilteredTools: (tools: DroneToolDescriptor[]) => DroneToolDescriptor[];
    }>('persona');
    return personaCap
      ? personaCap.getFilteredTools(allTools)
      : allTools.filter(t => !t.defaultHidden);
  }

  // ── Slash-command dispatch context ─────────────────────────────────────
  // Queued and remote-dispatched (submitUserMessage) slash commands run via
  // engine.dispatchSlashCommand with a context built by the host. The TUI
  // wires its colored logger + exit + printHelp once mounted; the default is
  // a bare context with the service's own logger (no exit/printHelp).
  let slashCommandContextBuilder:
    (() => Omit<DroneSlashCommandContext, 'line' | 'args'>) | undefined;

  function buildBareSlashCommandContext(): Omit<
    DroneSlashCommandContext,
    'line' | 'args'
  > {
    return {
      logger,
      engine,
      conversation: {
        getModel: () => service.getModel(),
        setModel: m => service.setModel(m),
        getReasoningLevel: () => service.getReasoningLevel(),
        setReasoningLevel: l => service.setReasoningLevel(l),
        sendUserMessage: (p, onEvent, images) =>
          service.sendUserMessage(p, onEvent, images),
        clearSession: () => service.clearSession(),
        enqueueUserMessage: p => service.enqueueUserMessage(p),
        enqueueSlashCommand: line => service.enqueueSlashCommand?.(line),
        cancelCurrentRequest: () => service.cancelCurrentRequest(),
        steerMessage: c => service.steerMessage(c),
        askAside: q => service.askAside(q),
        getDebugSubsystems: () => service.getDebugSubsystems(),
        enableDebugSubsystem: name => service.enableDebugSubsystem(name),
        disableDebugSubsystem: name => service.disableDebugSubsystem(name),
      },
      sessionManager,
    };
  }

  /**
   * Expand `@` references in a user string, append it as a session turn (with
   * any attached images), emit an expansion notice per reference, and return
   * the expanded text for the caller's `userMessage` event. Expansion runs at
   * exactly the direct-append sites; the `'own-round'` drain re-enters
   * `sendUserMessage`, so it is covered indirectly and not expanded here.
   *
   * `images` are caller-supplied attachments (e.g. inbound gateway images).
   * They lead the merged list, ahead of `@`-reference images, so the cap keeps
   * the explicitly attached ones first.
   */
  async function expandAndAppend(
    content: string,
    images?: DroneImageContent[]
  ): Promise<string> {
    const result = await resolveExpandUserMessage(content);
    const capped = capImages(
      [...(images ?? []), ...result.images],
      config.session.maxImagesPerMessage ?? DEFAULT_MAX_IMAGES_PER_MESSAGE
    );
    let text = result.text;
    if (capped.omitted > 0) {
      text = `${text}\n\n${referenceImageOmissionMarker(capped.omitted)}`;
    }
    sessionManager.appendUserMessage(
      text,
      capped.images.length > 0 ? capped.images : undefined
    );
    for (const notice of result.notices) {
      engine
        .runConversationEventHooks({ kind: 'notice', content: notice })
        .catch(err => {
          logger.warn(`Conversation event hook threw: ${err}`);
        });
    }
    return text;
  }

  /**
   * Run a queued slash command through the engine's dispatch. Called from
   * both drain points (finally-on-completion and start-of-next-send). Uses
   * the host-supplied context builder when wired, else the bare context.
   */
  async function dispatchQueuedSlash(line: string): Promise<void> {
    const ctx =
      slashCommandContextBuilder?.() ?? buildBareSlashCommandContext();
    await engine.dispatchSlashCommand(line, ctx);
  }

  /**
   * Drain the unified pending-entries queue. `mode` controls how text
   * entries are handled:
   *   - `'append'`  — append to the session as user turns (bundled into the
   *                   upcoming round; used at the start of sendUserMessage).
   *   - `'own-round'` — run each text entry as its OWN full round so the
   *                   agent answers it even if no new sendUserMessage
   *                   arrives (used in the finally drain on normal
   *                   completion). Slash entries are dispatched (awaited)
   *                   in BOTH modes.
   * Drains until empty (each entry is processed exactly once). Assumes the
   * caller has set turnInFlight=false before invoking.
   */
  async function drainPendingEntries(
    mode: 'append' | 'own-round'
  ): Promise<void> {
    while (pendingEntries.length > 0) {
      const entry = pendingEntries.shift()!;
      if (entry.kind === 'slash') {
        await dispatchQueuedSlash(entry.line);
      } else if (mode === 'append') {
        const expanded = await expandAndAppend(entry.content);
        engine
          .runConversationEventHooks({
            kind: 'userMessage',
            content: expanded,
          })
          .catch(err => {
            logger.warn(`Conversation event hook threw: ${err}`);
          });
      } else {
        // own-round: the queued text becomes its own full conversation round,
        // with the host-level prompt hooks around it (mirrors the TUI host's
        // onBeforePrompt/sendUserMessage/onAfterToolCall sequence).
        await engine.runHooks('onBeforePrompt');
        await service.sendUserMessage(entry.content);
        await engine.runHooks('onAfterToolCall');
      }
    }
  }

  async function ensureSafeBudget(
    systemMessages: DroneChatMessage[],
    tools: ReturnType<DronePluginEngine['listTools']>
  ): Promise<void> {
    const contextWindow = await budgetService.resolveContextWindow();
    const currentModel = getCurrentModel();

    while (true) {
      const currentTurns = sessionManager.getTurns();
      const evaluation = budgetService.evaluateSafetyTrim({
        systemMessages,
        contextWindow,
        turns: currentTurns,
        tools,
      });

      if (evaluation === null) {
        throw new Error(
          `Session exceeds the safe context budget for ${currentModel}, and no conversational turns remain to drop. Use /clear to reset the session.`
        );
      }

      if (!evaluation.requiresTrim) {
        return;
      }

      const snapshot = budgetService.getBudgetSnapshot({
        systemMessages,
        contextWindow,
        turns: currentTurns,
        tools,
      });

      const payload: DroneSessionSafetyTrimPayload = {
        model: currentModel,
        contextWindow,
        budget: snapshot.budget,
        currentTurns,
        proposedDropTurnCount: evaluation.requiredDropTurnCount,
      };

      await engine.runSessionSafetyTrimWillRunHooks(payload);

      const turnsToDrop = Math.max(1, payload.proposedDropTurnCount);
      const droppedTurns =
        sessionManager.dropOldestNonSummaryTurns(turnsToDrop);
      if (droppedTurns.length === 0) {
        throw new Error(
          `Session exceeds the safe context budget for ${currentModel}, but no turns could be dropped. Use /clear to reset the session.`
        );
      }

      payload.droppedTurns = droppedTurns;
      payload.warningMessage =
        'Session context exceeded the safe budget; oldest turns were dropped. Use /clear to reset the session fully.';

      await engine.runSessionSafetyTrimAppliedHooks(payload);

      logger.warn(
        `Safety trim: dropping ${turnsToDrop} turn(s) to stay under budget ` +
          `(model=${currentModel}, ctx=${contextWindow.contextWindowTokens}, ` +
          `usage=${snapshot.budget.estimatedPromptTokens}/${contextWindow.contextWindowTokens})`
      );

      if (!hasWarnedAboutSafetyTrim) {
        logger.warn(payload.warningMessage);
        hasWarnedAboutSafetyTrim = true;
      }
    }
  }

  async function estimateCurrentContextUsagePercent(): Promise<number> {
    const systemMessages = await budgetService.buildSystemMessages();
    const footerMessages = await budgetService.buildFooterMessages();
    const contextWindow = await budgetService.resolveContextWindow();
    const tools = engine.listTools();
    const turns = sessionManager.getTurns();

    return budgetService.getEstimatedContextUsagePercent({
      systemMessages: [...systemMessages, ...footerMessages],
      contextWindow,
      turns,
      tools,
    });
  }

  async function executeToolSafely(
    canonicalName: string,
    input: Record<string, unknown>,
    onProgress?: (chunk: string) => void,
    context?: DroneToolExecutionContext
  ): Promise<
    | { kind: 'ok'; content: string; images?: DroneImageContent[] }
    | { kind: 'error'; content: string; code: string | null }
  > {
    try {
      const result = await engine.executeTool(
        canonicalName,
        input,
        onProgress,
        context
      );
      return {
        kind: 'ok',
        content: toToolResultContent(result),
        images: typeof result === 'string' ? undefined : result.images,
      };
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const code = (err as NodeJS.ErrnoException)?.code ?? null;
      const message = code
        ? `${canonicalName} failed (${code}): ${rawMessage}`
        : `${canonicalName} failed: ${rawMessage}`;
      return { kind: 'error', content: message, code };
    }
  }

  const service: ConversationService = {
    sendUserMessage: async (prompt, onEvent, images, options) => {
      // True when the turn reached a real-content return (assistant reply,
      // empty-string from a broken-response limit, or stopLoop early exit).
      // NOT set when cancelled (CANCEL_SENTINEL) or on a thrown error — the
      // finally drain only runs for normally-completed turns (Q10).
      let completedNormally = false;
      const turnAbort = new AbortController();
      const streamingEnabled = config.llm.streaming ?? true;
      let deltasEmitted = false;

      const emit = (event: DroneConversationEvent): void => {
        if (onEvent) {
          try {
            onEvent(event);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn(`Conversation event handler threw: ${message}`);
          }
        }
        // Fire the engine hook (fire-and-forget so a slow/failing hook
        // doesn't block the conversation loop).
        engine.runConversationEventHooks(event).catch(err => {
          logger.warn(`Conversation event hook threw: ${err}`);
        });
      };

      try {
        hasWarnedAboutSafetyTrim = false;

        // Drain point B: at the start of the next sendUserMessage, BEFORE
        // turnInFlight=true and before appending the new prompt. Slash
        // entries dispatch (awaited); text entries append only (bundled
        // into this upcoming round). Entries preserved from a cancelled
        // request also drain here (Q6/Q10).
        await drainPendingEntries('append');

        turnInFlight = true;
        activeTurnAbort = turnAbort;

        const expandedPrompt = await expandAndAppend(prompt, images);

        if (
          !options?.skipCommandHint &&
          config.session.announceSlashCommandHints !== false
        ) {
          const commands = engine.getSlashCommands();
          const name = matchFirstTokenCommand(prompt, commands);
          if (name) {
            engine.queueSystemReminder(
              buildMissedCommandReminder(name, commands)
            );
          }
        }

        // A new user message resets the identical-tool-call streak and
        // the broken-response counter (this is a fresh turn).
        identicalToolCallStreak = 0;
        lastIdenticalToolCall = null;
        emptyResponseCount = 0;
        reasoningOnlyResponseCount = 0;
        identicalCallNudgeActive = false;
        brokenResponseHintActive = false;

        // Fire the user message event through the engine hook
        engine
          .runConversationEventHooks({
            kind: 'userMessage',
            content: expandedPrompt,
          })
          .catch(err => {
            logger.warn(`Conversation event hook threw: ${err}`);
          });

        const llm = getLlmCapability();
        let iterationCount = 0;
        let lastBudgetKey: string | undefined;
        let shouldStopLoop = false;

        /**
         * Run a chat() call with the unified error/retry classification:
         *   T1  bounded silent auto-retry on transient statuses (429/5xx),
         *       honoring Retry-After / exponential backoff, capped at
         *       `retryConfig.maxRetries` attempts.
         *   T2  prompt the user to retry (via onRetryPrompt) on other HTTP
         *       statuses or after T1 is exhausted — unless promptOnError is
         *       false or no callback is wired (non-interactive → fail fast).
         *   T3  fail fast on transport errors and context-window overflow.
         */
        async function runWithRetry(
          provider: DroneLlmProvider,
          request: DroneChatRequest,
          onBeforeRetry?: () => void
        ): Promise<DroneChatResponse> {
          let failureCount = 0;
          while (true) {
            try {
              return await withBoundedSilentRetry(
                async () => {
                  try {
                    return await provider.chat(request);
                  } catch (error) {
                    if (!(error instanceof DroneLlmError)) {
                      // T3: transport/network/bad-shape — not classifiable.
                      throw error;
                    }
                    // Context-window overflow → fail fast with guidance. This
                    // happens when compaction failed AND the token estimate
                    // undercounts the window; retrying would never succeed.
                    // Convert to a non-transient error so the shared helper
                    // throws it immediately (no auto-retry).
                    if (isContextWindowExceeded(error.status, error.message)) {
                      throw new DroneLlmError(error.message, {
                        status: error.status,
                        retryable: false,
                        retryAfterMs: error.retryAfterMs,
                        providerId: error.providerId,
                        body: error.body,
                      });
                    }
                    throw error;
                  }
                },
                retryConfig,
                (llmErr, attempt, delay) => {
                  failureCount = attempt;
                  onBeforeRetry?.();
                  emit({
                    kind: 'notice',
                    content: `LLM API error (${llmErr.status ?? '?'}), retrying in ${Math.round(delay / 1000)}s (${attempt}/${retryConfig.maxRetries})`,
                  });
                }
              );
            } catch (error) {
              if (!(error instanceof DroneLlmError)) {
                // T3: transport/network/bad-shape — not classifiable, throw.
                throw error;
              }
              const llmErr = error;

              // Context-window overflow → fail fast with guidance. This happens
              // when compaction failed AND the token estimate undercounts the
              // window; retrying would never succeed.
              if (isContextWindowExceeded(llmErr.status, llmErr.message)) {
                emit({
                  kind: 'error',
                  message: `LLM context window exceeded: ${llmErr.message}`,
                });
                throw new Error(
                  'The LLM context window was exceeded, but compaction did not reclaim enough space (or the token estimate undercounts it). Enable compaction and run /compact to reset the session.',
                  { cause: error }
                );
              }

              // T2: prompt the user to retry, or fail fast.
              emit({
                kind: 'error',
                message: `LLM request failed: ${llmErr.message}`,
              });
              if (retryConfig.promptOnError && onRetryPrompt) {
                const shouldRetry = await onRetryPrompt(
                  llmErr,
                  failureCount + 1
                );
                if (shouldRetry) {
                  failureCount += 1;
                  onBeforeRetry?.();
                  continue;
                }
              }
              throw llmErr;
            }
          }
        }

        // Shared tool-execution pipeline used by both the primary tool-call path
        // and the Feature-1 hint-recovery path: execute all tool calls in
        // parallel, truncate results, buffer them, emit batch/error events,
        // append results to the session, run onAfterToolCall hooks, and carry
        // structured images. Returns the buffered results plus stuck-detector
        // info so the caller can make its own loop decisions (iteration limit,
        // stop, throw).
        async function executeToolCalls(
          toolCalls: ResolvedToolCall[]
        ): Promise<{
          bufferedResults: Array<{
            name: string;
            content: string;
            toolCallId: string;
            images?: DroneImageContent[];
          }>;
          allErrors: boolean;
          firstErrorSignature: {
            name: string;
            code: string | null;
          } | null;
          allSameSignature: boolean;
        }> {
          // Resolve the tool-result budgets one time per batch. The per-result
          // cap is applied before the per-call emit so the TUI and the session
          // see the same content. The per-batch cap is applied at the session
          // append only.
          const ctxWindow = await budgetService.resolveContextWindow();
          const maxResultPct = config.session.maxToolResultTokensPercent ?? 15;
          const maxBatchPct = config.session.maxToolBatchTokensPercent ?? 30;
          const maxResultTokens = resolveTokenBudget(
            ctxWindow.contextWindowTokens,
            maxResultPct
          );
          const maxBatchTokens = resolveTokenBudget(
            ctxWindow.contextWindowTokens,
            maxBatchPct
          );

          // Execute all tool calls in parallel.
          const rawResults = await Promise.all(
            toolCalls.map(toolCall =>
              executeToolSafely(
                toolCall.name,
                toolCall.arguments,
                (chunk: string) => {
                  emit({
                    kind: 'toolProgress',
                    callId: toolCall.id,
                    name: toolCall.name,
                    content: chunk,
                  });
                },
                {
                  stopLoop: () => {
                    shouldStopLoop = true;
                  },
                }
              ).then(toolResult => {
                toolResult.content = capToolResultContent(
                  toolResult.content,
                  maxResultTokens
                );
                emit({
                  kind: 'toolResult',
                  callId: toolCall.id,
                  name: toolCall.name,
                  arguments: toolCall.arguments,
                  content: toolResult.content,
                });
                return {
                  name: toolCall.name,
                  toolResult,
                  toolCallId: toolCall.id,
                };
              })
            )
          );

          // ── Tool result batch budget ────────────────────────────────────
          // Cap the whole batch of parallel results to a percentage of the
          // context window so that many results in one turn cannot sum past
          // the budget. Applied at the session append seam only; the TUI
          // already received the per-result-capped content above.
          const omitted = applyBatchBudget(
            rawResults.map(r => r.toolResult),
            maxBatchTokens
          );
          if (omitted > 0) {
            emit({
              kind: 'notice',
              content: `Per-batch tool-result budget exceeded; ${omitted} result(s) omitted from the model context.`,
            });
          }

          // Collect results in order (the map preserves the array order),
          // enforcing the per-message image count cap so the images channel
          // stays bounded. Over-cap images are dropped (kept-first-N) and a
          // marker is appended to content telling the model how to retrieve
          // the rest.
          const maxImagesPerMessage =
            config.session.maxImagesPerMessage ??
            DEFAULT_MAX_IMAGES_PER_MESSAGE;
          const bufferedResults: Array<{
            name: string;
            content: string;
            toolCallId: string;
            images?: DroneImageContent[];
          }> = [];
          for (const result of rawResults) {
            const toolResult = result.toolResult;
            let content = toolResult.content;
            let images =
              toolResult.kind === 'ok' ? toolResult.images : undefined;
            if (images && images.length > 0) {
              const capped = capImages(images, maxImagesPerMessage);
              if (capped.omitted > 0) {
                images = capped.images;
                content = `${content}\n\n${toolImageOmissionMarker(capped.omitted)}`;
              }
            }
            bufferedResults.push({
              name: result.name,
              content,
              toolCallId: result.toolCallId,
              images,
            });
          }

          // Stuck detector: check all results. If all errors with the same
          // signature, increment stuckCount; otherwise reset. (Both callers
          // compute this harmlessly; only the primary path acts on it.)
          const allErrors = rawResults.every(
            r => r.toolResult.kind === 'error'
          );
          const firstErrorSignature =
            allErrors && rawResults.length > 0
              ? {
                  name: rawResults[0].name,
                  code:
                    rawResults[0].toolResult.kind === 'error'
                      ? rawResults[0].toolResult.code
                      : null,
                }
              : null;
          const allSameSignature =
            allErrors &&
            firstErrorSignature !== null &&
            rawResults.every(
              r =>
                r.toolResult.kind === 'error' &&
                r.name === firstErrorSignature.name &&
                r.toolResult.code === firstErrorSignature.code
            );

          if (allSameSignature) {
            stuckCount += 1;
          } else {
            // Any successful tool call or mixed errors resets the stuck detector.
            stuckCount = 0;
          }

          // Emit the batch result so the TUI can commit all TailItems at once.
          emit({
            kind: 'toolResultBatch',
            results: rawResults.map(r => ({
              name: r.name,
              content: r.toolResult.content,
              arguments:
                toolCalls.find(tc => tc.id === r.toolCallId)?.arguments ?? {},
            })),
          });

          // Emit individual error events for any failed tool calls (for
          // non-TUI consumers that pattern-match on individual events).
          for (const result of rawResults) {
            if (result.toolResult.kind === 'error') {
              emit({ kind: 'error', message: result.toolResult.content });
            }
          }

          // Tool results are appended before onAfterToolCall hooks run, so that
          // hooks observe the full session state including the latest tool
          // results. This is critical for plugins like compaction, which need
          // an accurate view of context usage to decide whether to summarize.
          for (const result of bufferedResults) {
            sessionManager.appendToolResult(
              result.name,
              result.content,
              result.toolCallId
            );
          }

          try {
            await engine.runHooks('onAfterToolCall', {
              calls: toolCalls.map(toolCall => ({
                name: toolCall.name,
                arguments: toolCall.arguments,
              })),
            });
          } catch (hookError) {
            const msg =
              hookError instanceof Error
                ? hookError.message
                : String(hookError);
            logger.warn(`onAfterToolCall hook error (non-fatal): ${msg}`);
          }

          // After appending tool results, carry the structured images (already
          // capped to maxImagesPerMessage) out of the content string and into
          // the session. When the durability gate is on (log enabled or swarm
          // active) we eagerly describe images so the description lands in the
          // persisted store (D5). Otherwise we describe lazily at the request
          // seam when a non-vision model is about to receive the image (D3).
          const durabilityGate =
            config.log.enabled || engine.getCapability('swarm') !== undefined;
          // D1: describe across the batch in parallel (Promise.all), then apply
          // the results to the session store in order. The describe calls are
          // the expensive part; the session mutations must stay sequential.
          const activeProvider = llm.getActiveProvider();
          const supportsInline = activeProvider.supportsImagesInToolResults;
          const describeWork: Array<{
            result: (typeof bufferedResults)[number];
            described: Promise<DroneImageContent[]>;
          }> = [];
          for (const result of bufferedResults) {
            const images = result.images ?? [];
            if (images.length === 0) continue;
            const described = durabilityGate
              ? describeImagesSafely(llm, images)
              : Promise.resolve(images);
            describeWork.push({ result, described });
          }
          const settled = await Promise.all(
            describeWork.map(work => work.described)
          );
          for (let i = 0; i < describeWork.length; i++) {
            const { result } = describeWork[i];
            const described = settled[i];
            if (supportsInline) {
              sessionManager.updateLastToolResultImages(described);
            } else {
              sessionManager.appendUserMessage(
                `[Image from ${result.name} tool]`,
                described
              );
            }
          }

          return {
            bufferedResults,
            allErrors,
            firstErrorSignature,
            allSameSignature,
          };
        }

        while (true) {
          const activeProviderId = llm.getActiveProviderId();
          const currentModel = llm.getModel();
          const budgetKey = `${activeProviderId}/${currentModel}`;
          if (budgetKey !== lastBudgetKey) {
            budgetService.resetContextWindowCache();
            lastBudgetKey = budgetKey;
          }

          // ── Soft cancel check ──
          if (cancelled) {
            cancelled = false;
            if (deltasEmitted) {
              emit({ kind: 'streamReset' });
              deltasEmitted = false;
            }
            return CANCEL_SENTINEL;
          }

          // Discard any provisional streaming output left over from the
          // previous iteration (or a discarded response) before the next
          // request. The whole-payload event is the commit point.
          if (deltasEmitted) {
            emit({ kind: 'streamReset' });
            deltasEmitted = false;
          }

          // Absorb any /steer messages queued since the previous iteration.
          // Each becomes a real user turn in THIS round, so the model sees it
          // on the very next call. Emitted via the engine hook directly (the
          // per-call onEvent is not involved), matching the pre-loop
          // userMessage emission.
          while (steeringMessages.length > 0) {
            const steer = steeringMessages.shift()!;
            const expandedSteer = await expandAndAppend(steer);
            engine
              .runConversationEventHooks({
                kind: 'userMessage',
                content: expandedSteer,
              })
              .catch(err => {
                logger.warn(`Conversation event hook threw: ${err}`);
              });
            // Confirm the injection now that it has actually reached the round
            // (a message that never reaches this boundary is discarded with a
            // different notice in the finally).
            engine
              .runConversationEventHooks({
                kind: 'notice',
                content: `[steering: ${steer}]`,
              })
              .catch(err => {
                logger.warn(`Conversation event hook threw: ${err}`);
              });
            // A steer is genuine user intervention: clear the degeneracy
            // guards so a stale streak cannot immediately re-trip, but leave
            // iterationCount alone (tool-call depth stays a hard safety limit).
            identicalToolCallStreak = 0;
            lastIdenticalToolCall = null;
            emptyResponseCount = 0;
            reasoningOnlyResponseCount = 0;
            identicalCallNudgeActive = false;
            brokenResponseHintActive = false;
          }

          // Re-fetch tools each iteration so dynamic changes (MCP mount/unmount,
          // persona switches) are reflected immediately.
          const tools = getLlmTools();

          const systemMessages = await budgetService.buildSystemMessages();
          const footerMessages = await budgetService.buildFooterMessages();
          await ensureSafeBudget([...systemMessages, ...footerMessages], tools);

          const provider = llm.getActiveProvider();

          const effectiveReasoningLevel = resolveEffectiveReasoningLevel(
            activeProviderId,
            currentModel
          );

          const targetHasVision =
            (await llm.hasVision?.(currentModel)) ?? false;
          const chatRequest: DroneChatRequest = {
            model: currentModel,
            signal: turnAbort.signal,
            onDelta: streamingEnabled
              ? delta => {
                  deltasEmitted = true;
                  emit(
                    delta.channel === 'reasoning'
                      ? { kind: 'reasoningDelta', content: delta.text }
                      : { kind: 'assistantMessageDelta', content: delta.text }
                  );
                }
              : undefined,
            messages: await (async () => {
              // Summaries are stored as separate head turns but travel as ONE
              // coalesced user message; see buildRequestMessages.
              const base: DroneChatMessage[] = [
                ...systemMessages,
                ...buildRequestMessages(sessionManager.getTurns()),
              ];
              const trailing = buildSystemReminderMessage([
                ...footerMessages.map(message => message.content),
                ...(identicalCallNudgeActive ? [IDENTICAL_CALL_NUDGE] : []),
                ...(brokenResponseHintActive ? [BROKEN_RESPONSE_HINT] : []),
                ...engine.drainSystemReminders(),
              ]);
              if (trailing) {
                base.push(trailing);
              }
              // Lazy description (D3): when a non-vision model is about to
              // receive an undescribed image, describe it now (once-cached into
              // the stored message). Vision-capable targets skip generation.
              if (!targetHasVision) {
                await describeUndescribedImages(base, llm);
              }
              // Presentation stripping (D11): derive the wire representation
              // per target model. Vision-capable target → image via images[]
              // (base64 blob stripped from content, marker left). Non-vision
              // target → description substituted into content, image omitted.
              return prepareRequestMessages(base, targetHasVision);
            })(),
            tools,
            reasoningLevel: effectiveReasoningLevel,
            debug: debugFlags.isEnabled('llm'),
          };

          // ── Unified error/retry classification ─────────────────────────
          // T1  bounded silent auto-retry on transient statuses (429/5xx),
          //     honoring Retry-After / exponential backoff.
          // T2  prompt the user to retry on other HTTP statuses (auth too)
          //     after T1 is exhausted.
          // T3  fail fast on transport errors and context-window overflow.
          const response = await runWithRetry(provider, chatRequest, () => {
            if (deltasEmitted) {
              emit({ kind: 'streamReset' });
              deltasEmitted = false;
            }
          });

          // ── Deduplicate parallel identical tool calls ─────────────────
          // A degenerate model loop can spew a massive batch of identical
          // parallel tool calls (same name + arguments) in a single response.
          // Collapse each group down to its first occurrence before anything
          // else, so the session, execution pipeline, and TUI never see the
          // wasted duplicates. Gated by session.guardrail.deduplicateToolCalls.
          let toolCalls = response.toolCalls ?? [];
          if (dedupToolCallsEnabled && toolCalls.length > 1) {
            const { deduped, collapsedGroups } =
              deduplicateToolCalls(toolCalls);
            for (const group of collapsedGroups) {
              emit({
                kind: 'notice',
                content: `Deduplicated ${group.removed} identical parallel tool call(s) to 1 (${group.name})`,
              });
            }
            toolCalls = deduped;
          }

          // Guarantee a stable, non-empty id for every tool call. Providers may
          // omit the id (e.g. Ollama), but the session, the batch event, and the
          // TUI all correlate tool calls by this id, so it must always be set.
          const resolvedToolCalls: ResolvedToolCall[] = toolCalls.map(tc => ({
            ...tc,
            id: tc.id ?? randomUUID(),
          }));

          const assistantText = response.message ?? '';
          const isBrokenResponse =
            toolCalls.length === 0 && assistantText.length === 0;
          const isReasoningOnlyResponse =
            toolCalls.length === 0 &&
            assistantText.length === 0 &&
            (response.reasoning?.length ?? 0) > 0;

          // ── Feature 1: Broken response detection & retry ──────────────
          // A degenerate response has no tool calls and no assistant message.
          // Truly-empty: no reasoning either. Reasoning-only: has reasoning text
          // but nothing else. We retry with progressively stronger hints rather
          // than polluting the session with useless turns.
          if (isBrokenResponse) {
            const tier: ResolvedGuardrailThreshold = isReasoningOnlyResponse
              ? resolvedGuardrail.reasoningOnlyResponses
              : resolvedGuardrail.brokenResponses;
            const label = isReasoningOnlyResponse ? 'reasoning-only' : 'empty';
            const tierCount = isReasoningOnlyResponse
              ? ++reasoningOnlyResponseCount
              : ++emptyResponseCount;

            if (tierCount <= tier.hintAfter) {
              // Phase 1: retry with identical context (no hint, no session mutation)
              emit({
                kind: 'notice',
                content: `Degenerate response (${label}), retrying (${tierCount}/${tier.hintAfter})`,
              });
              continue;
            }

            if (tierCount < tier.hintAfter + tier.maxHints) {
              // Phase 2: set the hint flag so the next iteration injects a
              // non-persisted system hint (mirrors the identical-call nudge).
              emit({
                kind: 'notice',
                content: `Degenerate response (${label}), retrying with hint (${tierCount - tier.hintAfter}/${tier.maxHints})`,
              });
              brokenResponseHintActive = true;
              continue;
            }

            // Hard limit reached
            emit({
              kind: 'notice',
              content: `Degenerate response (${label}) retry limit reached after ${tierCount} attempts.`,
            });
            if (onBrokenResponseLimitReached) {
              const shouldContinue = await onBrokenResponseLimitReached(label);
              if (shouldContinue) {
                if (isReasoningOnlyResponse) {
                  reasoningOnlyResponseCount = 0;
                } else {
                  emptyResponseCount = 0;
                }
                brokenResponseHintActive = false;
                continue;
              }
            }
            completedNormally = true;
            return '';
          }

          // ── Malformed tool-call arguments: degenerate-response tier ──
          // Unparseable or non-object arguments cannot be acted on. Unlike
          // a missing optional parameter (which the tool's own error
          // feedback lets the model correct in one round), there is nothing
          // to feed back, so the whole response retries under the
          // brokenResponses thresholds. Assistant text is discarded with the
          // retry so the session never holds a turn paired with unusable
          // calls.
          if ((response.malformedToolCalls?.length ?? 0) > 0) {
            const tier = resolvedGuardrail.brokenResponses;
            const label = 'malformed tool-call arguments';
            const tierCount = ++malformedToolCallResponseCount;

            if (tierCount <= tier.hintAfter) {
              emit({
                kind: 'notice',
                content: `Degenerate response (${label}), retrying (${tierCount}/${tier.hintAfter})`,
              });
              continue;
            }

            if (tierCount < tier.hintAfter + tier.maxHints) {
              emit({
                kind: 'notice',
                content: `Degenerate response (${label}), retrying with hint (${tierCount - tier.hintAfter}/${tier.maxHints})`,
              });
              brokenResponseHintActive = true;
              continue;
            }

            emit({
              kind: 'notice',
              content: `Degenerate response (${label}) retry limit reached after ${tierCount} attempts.`,
            });
            if (onBrokenResponseLimitReached) {
              const shouldContinue = await onBrokenResponseLimitReached(label);
              if (shouldContinue) {
                malformedToolCallResponseCount = 0;
                brokenResponseHintActive = false;
                continue;
              }
            }
            completedNormally = true;
            return '';
          }

          // ── Non-broken response: reset broken-response counter ───────
          emptyResponseCount = 0;
          reasoningOnlyResponseCount = 0;
          brokenResponseHintActive = false;
          malformedToolCallResponseCount = 0;

          // Reasoning is only emitted for KEPT responses.
          if (response.reasoning && response.reasoning.length > 0) {
            emit({ kind: 'reasoning', content: response.reasoning });
            emit({ kind: 'reasoningComplete' });
          }
          deltasEmitted = false;

          // Iteration-limit check for tool-call rounds. Runs before the
          // assistant append so a limit hit doesn't leave a dangling turn.
          if (toolCalls.length > 0) {
            // ── Feature 3: emit assistant text before tool call batch ──
            if (assistantText.length > 0) {
              emit({ kind: 'assistantMessage', content: assistantText });
              emit({ kind: 'assistantMessageComplete' });
            }
            deltasEmitted = false;

            // ── Feature 2: identical tool-call streak detection ────────
            if (toolCalls.length === 1) {
              const call = toolCalls[0];
              if (
                lastIdenticalToolCall &&
                toolCallSignature(lastIdenticalToolCall) ===
                  toolCallSignature(call)
              ) {
                identicalToolCallStreak += 1;
              } else {
                identicalToolCallStreak = 1;
              }
              lastIdenticalToolCall = {
                name: call.name,
                arguments: call.arguments,
              };
            } else {
              identicalToolCallStreak = 0;
              lastIdenticalToolCall = null;
            }

            // Check identical tool-call nudge/limit thresholds
            const itcConfig = resolvedGuardrail.identicalToolCalls;
            // Reset nudge flag — it will be set again if the streak persists
            identicalCallNudgeActive = false;
            if (
              identicalToolCallStreak > itcConfig.hintAfter &&
              identicalToolCallStreak <=
                itcConfig.hintAfter + itcConfig.maxHints
            ) {
              emit({
                kind: 'notice',
                content: `Detected repeated identical tool call (${lastIdenticalToolCall?.name}), injecting nudge.`,
              });
              // Inject a non-persisted system nudge on the next LLM call.
              identicalCallNudgeActive = true;
            }

            // Iteration-limit check runs BEFORE the identical-call hard limit
            // so a repeated tool call that also exceeds the configured session
            // depth trips the depth limit (which the host can prompt on) rather
            // than the "model appears stuck" abort.
            iterationCount += 1;
            const effectiveMax = resolveEffectiveMaxToolIterations();
            if (iterationCount > effectiveMax) {
              if (onToolIterationLimitReached) {
                const shouldContinue = await onToolIterationLimitReached(
                  iterationCount,
                  effectiveMax
                );
                if (shouldContinue) {
                  iterationCount = 0;
                  // A fresh run — reset the identical-call streak too so the
                  // same tool call after a user-acknowledged continue doesn't
                  // immediately hit the identical-call limit.
                  identicalToolCallStreak = 0;
                  lastIdenticalToolCall = null;
                  identicalCallNudgeActive = false;
                  continue;
                }
              }
              throw new Error(
                `Tool call depth exceeded the configured session limit of ${effectiveMax}. ` +
                  'Use /clear to reset the session, or raise session.maxToolIterations in your config.'
              );
            }

            if (
              identicalToolCallStreak >
              itcConfig.hintAfter + itcConfig.maxHints
            ) {
              // Hard limit reached
              if (onIdenticalToolCallLimitReached) {
                const shouldContinue = await onIdenticalToolCallLimitReached(
                  lastIdenticalToolCall!.name,
                  lastIdenticalToolCall!.arguments,
                  identicalToolCallStreak
                );
                if (shouldContinue) {
                  identicalToolCallStreak = 0;
                  // Continue processing this tool call normally
                }
              } else {
                throw new Error(
                  `Model appears stuck: repeated identical call to ${lastIdenticalToolCall?.name} ` +
                    `${identicalToolCallStreak} times. Aborting.`
                );
              }
            }
          }

          // Every assistant message is its own turn.
          sessionManager.appendAssistantMessage(
            response.message ?? '',
            resolvedToolCalls.length > 0 ? resolvedToolCalls : undefined
          );

          if (resolvedToolCalls.length > 0) {
            // Emit the batch start so the TUI can create one TailItem per tool call.
            emit({
              kind: 'toolCallBatch',
              toolCalls: resolvedToolCalls.map(tc => ({
                callId: tc.id,
                name: tc.name,
                arguments: tc.arguments,
              })),
            });

            // Execute all tool calls through the shared pipeline.
            const { firstErrorSignature, allSameSignature, allErrors } =
              await executeToolCalls(resolvedToolCalls);

            if (
              firstErrorSignature &&
              allSameSignature &&
              stuckCount >= stuckErrorThreshold &&
              allErrors
            ) {
              const codeSuffix = firstErrorSignature.code
                ? ` (${firstErrorSignature.code})`
                : '';
              if (onStuckErrorThresholdReached) {
                const shouldContinue = await onStuckErrorThresholdReached(
                  firstErrorSignature.name,
                  firstErrorSignature.code,
                  stuckCount
                );
                if (shouldContinue) {
                  // Reset the stuck detector and continue.
                  stuckCount = 0;
                  continue;
                }
              }
              throw new Error(
                `Model appears stuck on ${firstErrorSignature.name}${codeSuffix}: ` +
                  `failed ${stuckCount} times in a row. Aborting. ` +
                  'Use /clear to reset the session, or refine the prompt to give the model more context (e.g. the correct path or arguments).'
              );
            }

            // If a tool signaled the loop to stop (e.g. subagent__return),
            // exit the conversation loop now instead of continuing to the LLM.
            if (shouldStopLoop) {
              completedNormally = true;
              return response.message ?? '';
            }

            continue;
          }

          // No tool calls — this is the final assistant reply (already appended
          // above as its own turn).
          const assistantMessage = response.message ?? '';
          if (assistantMessage.length > 0) {
            emit({ kind: 'assistantMessage', content: assistantMessage });
            emit({ kind: 'assistantMessageComplete' });
          }
          deltasEmitted = false;
          completedNormally = true;
          return assistantMessage;
        }
      } catch (err) {
        // An abort-induced failure is a cancellation, not an error. This is the
        // same result as a between-rounds cancel.
        if (turnAbort.signal.aborted) {
          if (deltasEmitted) {
            emit({ kind: 'streamReset' });
            deltasEmitted = false;
          }
          return CANCEL_SENTINEL;
        }
        throw err;
      } finally {
        turnInFlight = false;
        cancelled = false;
        activeTurnAbort = undefined;
        // Any steering messages that never reached a loop boundary targeted a
        // round that is now over. Discard them and tell the user via the
        // engine hook directly (same fire-and-forget pattern as the loop-top
        // absorption).
        if (steeringMessages.length > 0) {
          for (const msg of steeringMessages.splice(0)) {
            engine
              .runConversationEventHooks({
                kind: 'notice',
                content: `[steering: discarded late steering message: "${msg}"]`,
              })
              .catch(err => {
                logger.warn(`Conversation event hook threw: ${err}`);
              });
          }
        }
        // Emit roundComplete so plugins (e.g. wakelock) can release on every
        // exit path (normal return, cancellation, shouldStopLoop, throws).
        engine
          .runConversationEventHooks({ kind: 'roundComplete' })
          .catch(err => {
            logger.warn(`Conversation event hook threw: ${err}`);
          });
        // Drain point A: on NORMAL completion, after turnInFlight=false and
        // roundComplete, drain any remaining entries. Slash entries dispatch
        // (awaited); text entries run as their OWN full round so the agent
        // answers them. NOT drained on cancel/throw (preserved per Q6) —
        // the completedNormally flag gates this.
        if (completedNormally) {
          // Drain while entries remain and no turn is in flight; each entry
          // is processed exactly once. An own-round text entry sets its own
          // turnInFlight and emits its own roundComplete in its own finally.
          while (pendingEntries.length > 0 && !turnInFlight) {
            await drainPendingEntries('own-round');
          }
        }
      }
    },

    clearSession: () => {
      hasWarnedAboutSafetyTrim = false;
      // Flush BOTH kinds of pending entries (text + slash) — nothing deferred
      // survives a clear (Q9: clearSession flushes).
      pendingEntries.length = 0;
      steeringMessages.length = 0;
      cancelled = false;
      stuckCount = 0;
      identicalToolCallStreak = 0;
      lastIdenticalToolCall = null;
      emptyResponseCount = 0;
      reasoningOnlyResponseCount = 0;
      malformedToolCallResponseCount = 0;
      identicalCallNudgeActive = false;
      brokenResponseHintActive = false;
      engine.clearSystemReminders();
      sessionManager.clearSession();
    },
    getMessages: () => sessionManager.getMessages(),
    getEstimatedContextUsagePercent: () => estimateCurrentContextUsagePercent(),
    setModel: (newModel: string) => {
      // Accept canonical full-form selections (<provider>/<model>) by
      // switching providers when needed; bare ids set within the active
      // provider as before.
      const llm = getLlmCapability();
      if (newModel.includes('/')) {
        const selection = parseModelSelection(newModel);
        if (selection) {
          if (selection.providerId !== llm.getActiveProviderId()) {
            llm.activateProvider(selection.providerId);
          }
          llm.setModel(selection.modelLocalId);
          return;
        }
      }
      llm.setModel(newModel);
      budgetService.resetContextWindowCache();
    },
    getModel: () => getLlmCapability().getModel(),
    getReasoningLevel: () => reasoningLevel,
    setReasoningLevel: (level: DroneReasoningLevel | undefined) => {
      reasoningLevel = level;
    },
    enqueueUserMessage: (prompt: string) => {
      pendingEntries.push({ kind: 'text', content: prompt });
    },
    enqueueSlashCommand: (line: string) => {
      pendingEntries.push({ kind: 'slash', line });
    },
    submitUserMessage: (content: string) => {
      // Serialize concurrent submissions so the queue-vs-send decision is
      // atomic across plugins. Each call chains onto the previous one.
      const run = submitChain.then(async () => {
        // Leading `/` — command channel. A slash command is NEVER sent as
        // plain text (ADR 040 unified channel).
        if (content.startsWith('/')) {
          const cls = engine.classifySlashCommand(content);
          if (cls.kind === 'unknown') {
            logger.warn(
              `Unknown command: ${content}. Type /help for available commands.`
            );
            return '';
          }
          // Immediate (declared busyBehavior true, subcommand-aware fn, or the
          // universal --now override) OR no turn in flight → dispatch now.
          // The line passed to dispatch has --now already stripped
          // (classifySlashCommand does this).
          if (cls.behavior || !turnInFlight) {
            const ctx =
              slashCommandContextBuilder?.() ?? buildBareSlashCommandContext();
            await engine.dispatchSlashCommand(cls.strippedLine, ctx);
            return '';
          }
          // Busy + queued → push the stripped line for drain at the next
          // loop boundary.
          pendingEntries.push({ kind: 'slash', line: cls.strippedLine });
          return '';
        }
        // Plain text.
        if (turnInFlight) {
          // A turn is actively processing — queue it; drained at the start
          // of the next sendUserMessage call (or as its own round on
          // completion).
          pendingEntries.push({ kind: 'text', content });
          return '';
        }
        // Idle — send immediately and return the reply.
        return service.sendUserMessage(content);
      });
      // Keep the chain alive regardless of individual failures so a rejected
      // submission never blocks subsequent ones.
      submitChain = run.catch(() => {});
      return run;
    },
    setSlashCommandContext: builder => {
      slashCommandContextBuilder = builder;
    },
    cancelCurrentRequest: () => {
      cancelled = true;
      activeTurnAbort?.abort();
    },
    steerMessage: async (content: string) => {
      if (turnInFlight) {
        steeringMessages.push(content);
        return;
      }
      // Idle: a steer is just a normal round, with the host lifecycle hooks
      // (mirrors drainPendingEntries('own-round') and the TUI chat branch).
      // Errors are surfaced as an event rather than thrown — a slash handler
      // must never leave an unhandled rejection.
      try {
        await engine.runHooks('onBeforePrompt');
        await service.sendUserMessage(content);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        engine
          .runConversationEventHooks({
            kind: 'error',
            message: `/steer failed: ${message}`,
          })
          .catch(hookErr => {
            logger.warn(`Conversation event hook threw: ${hookErr}`);
          });
      } finally {
        await engine.runHooks('onAfterToolCall').catch(err => {
          logger.warn(`onAfterToolCall hook threw: ${err}`);
        });
      }
    },
    askAside: async (question: string) => {
      const llm = getLlmCapability();
      const provider = llm.getActiveProvider();
      const model = llm.getModel();

      let answer: string;
      try {
        const header = await budgetService.buildSystemMessages();
        const footer = await budgetService.buildFooterMessages();
        const base = buildAsideMessages({
          header,
          sessionMessages: buildRequestMessages(sessionManager.getTurns()),
          footer,
          question,
        });

        // Presentation transform only. Deliberately skip
        // describeUndescribedImages (it mutates stored image objects and spends
        // extra LLM calls, and this call can run concurrently with the main
        // loop).
        const hasVision = (await llm.hasVision?.(model)) ?? false;
        const messages = prepareRequestMessages(base, hasVision);

        const response = await provider.chat({
          model,
          messages,
          reasoningLevel: resolveEffectiveReasoningLevel(
            llm.getActiveProviderId(),
            model
          ),
        });
        answer = (response.message ?? '').trim();
      } catch (err) {
        // A slash handler must never leave an unhandled rejection: surface the
        // failure as an event and return an empty answer.
        const message = err instanceof Error ? err.message : String(err);
        engine
          .runConversationEventHooks({
            kind: 'error',
            message: `/btw failed: ${message}`,
          })
          .catch(hookErr => {
            logger.warn(`Conversation event hook threw: ${hookErr}`);
          });
        return '';
      }

      engine
        .runConversationEventHooks({ kind: 'aside', question, answer })
        .catch(err => {
          logger.warn(`Conversation event hook threw: ${err}`);
        });
      return answer;
    },
    isTurnInFlight: () => turnInFlight,
    resetStuckDetectors: () => {
      stuckCount = 0;
      identicalToolCallStreak = 0;
      lastIdenticalToolCall = null;
      emptyResponseCount = 0;
      reasoningOnlyResponseCount = 0;
      malformedToolCallResponseCount = 0;
      identicalCallNudgeActive = false;
      brokenResponseHintActive = false;
    },
    getDebugSubsystems: () => debugFlags.list(),
    enableDebugSubsystem: (name: string) => {
      debugFlags.enable(name);
    },
    disableDebugSubsystem: (name: string) => {
      debugFlags.disable(name);
    },
  };

  return service;
}

/**
 * Describe images via the broker's describeImages capability, guarded by a
 * ~60s timeout (aligned with retry maxWaitMs). Fails open: on timeout or
 * describer failure, images are returned unchanged (idempotent — a later
 * call can retry). Never hard-errors on describer failure (D9).
 */
async function describeImagesSafely(
  llm: DroneLlmCapability,
  images: DroneImageContent[]
): Promise<DroneImageContent[]> {
  try {
    return await withTimeout(
      llm.describeImages(images),
      60_000,
      'image description timed out'
    );
  } catch {
    // Fail open: return images unchanged. The broker already warns on
    // describer failure; this guard covers the timeout path.
    return images;
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Describe any undescribed images across the given messages, writing the
 * descriptions back onto the stored image objects in place (the messages are
 * references into the session store, so mutation persists). Idempotent —
 * already-described images are skipped. Fails open (D9).
 */
async function describeUndescribedImages(
  messages: DroneChatMessage[],
  llm: DroneLlmCapability
): Promise<void> {
  const undescribed: DroneImageContent[] = [];
  for (const message of messages) {
    for (const img of message.images ?? []) {
      if (!img.description) undescribed.push(img);
    }
  }
  if (undescribed.length === 0) return;
  const described = await describeImagesSafely(llm, undescribed);
  // Write descriptions back onto the original image objects in place.
  for (let i = 0; i < undescribed.length; i++) {
    const desc = described[i]?.description;
    if (desc) undescribed[i].description = desc;
  }
}

/**
 * Derive the wire representation of each message for the target model (D11).
 * - Vision-capable target: image carried via `images[]`; the redundant base64
 *   blob is stripped from the content string, leaving a marker.
 * - Non-vision target: the image is omitted and its description (if present)
 *   is substituted into the content; if no description exists, the image is
 *   sent as-is (today's behavior — fail open).
 * Storage/estimator are untouched; this is presentation-only.
 */
function prepareRequestMessages(
  messages: DroneChatMessage[],
  targetHasVision: boolean
): DroneChatMessage[] {
  return coerceOrphanToolMessages(messages).map(message => {
    if (!message.images || message.images.length === 0) {
      return message;
    }
    if (targetHasVision) {
      // Strip the base64 blob from content, leaving a marker. The image is
      // carried via images[].
      const stripped = stripBase64Blobs(message.content);
      return stripped === message.content
        ? message
        : { ...message, content: stripped };
    }
    // Non-vision target: substitute descriptions into content, omit images.
    const described = message.images.filter(img => img.description);
    if (described.length === 0) {
      // No descriptions available — send as-is (fail open).
      return message;
    }
    const descriptionText = described.map(img => img.description).join('\n');
    const content = message.content
      ? `${message.content}\n\n[Image description]\n${descriptionText}`
      : `[Image description]\n${descriptionText}`;
    return { ...message, content, images: undefined };
  });
}

/** Strip base64 image blobs from a content string, leaving a marker. */
function stripBase64Blobs(content: string): string {
  return content.replace(
    /data:image\/\w+;base64,[A-Za-z0-9+/=]+/g,
    '[Image attached]'
  );
}
