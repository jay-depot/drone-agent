import { createInterface, type Interface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  makePlainOutputEventHandler,
  makeNdjsonOutputEventHandler,
} from './output-handlers.js';
import type {
  createConversationService,
  ConversationEvent,
  ConversationEventHandler,
} from './runtime/conversation-service.js';
import { CANCEL_SENTINEL } from './runtime/conversation-service.js';
import type { DronePortableContextExport } from 'drone-core';
import type { DroneImageContent } from 'drone-core';
import { DRONE_PORTABLE_CONTEXT_CAPABILITY_ID } from 'drone-core';
import type { DronePortableContextCapability } from 'drone-core';
import type { createDronePluginEngine } from './runtime/plugin-engine.js';
import type { createConsoleLogger, DroneLlmCapability } from 'drone-core';
import type { createSessionManager } from './runtime/session-manager.js';
import {
  capToolResultContent,
  resolveToolResultBudget,
} from './runtime/cap-tool-result.js';

export type CreateConsoleLogger = ReturnType<typeof createConsoleLogger>;
export type CreateConversationService = ReturnType<
  typeof createConversationService
>;
export type CreateDronePluginEngine = ReturnType<
  typeof createDronePluginEngine
>;
export type CreateSessionManager = ReturnType<typeof createSessionManager>;

/**
 * Input event types for JSON mode (NDJSON input from stdin).
 */
export type InputEvent =
  | { type: 'kickoff'; task: string }
  | {
      type: 'chat';
      message: string;
      /**
       * A non-persisted system instruction to deliver with this turn. Queued
       * as a system reminder (never entered into session history).
       */
      systemReminder?: string;
      /** Inbound image attachments to deliver with this turn. */
      images?: DroneImageContent[];
    }
  /**
   * Portable-context control commands. These are NOT turns: they never run
   * `onBeforePrompt`/`onAfterToolCall` and never emit `turnComplete`.
   */
  | { type: 'exportContext' }
  | { type: 'importContext'; context: DronePortableContextExport };

function getPersonaCapability(
  engine: CreateDronePluginEngine
): { getActivePersona: () => { name: string } } | undefined {
  return engine.getCapability<{ getActivePersona: () => { name: string } }>(
    'persona'
  );
}

function buildPromptLabel(
  _conversation: CreateConversationService,
  engine: CreateDronePluginEngine
): string {
  const persona = getPersonaCapability(engine)?.getActivePersona();
  return persona
    ? `${persona.name.toLowerCase().replace(/\s+/g, '-')}> `
    : 'drone> ';
}

/**
 * Read all NDJSON lines from stdin.
 * Returns an array of parsed JSON objects.
 */
export async function readNdjsonInput(): Promise<unknown[]> {
  const rl = createInterface({ input });
  const lines: string[] = [];

  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed) {
      lines.push(trimmed);
    }
  }
  rl.close();

  return lines.map(line => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`Invalid JSON line: ${line}`);
    }
  });
}

/**
 * Install one-shot SIGTERM and SIGINT handlers. Return a function that removes
 * them. Each run mode supplies its own signal body.
 */
export function installSignalHandlers(onSignal: () => void): () => void {
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  return () => {
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
  };
}

export const ABORT_BACKSTOP_MS = 3000;

/**
 * A backstop for a cancelled turn. The signal handler calls `trigger()`.
 * If the turn does not settle inside `timeoutMs`, `race()` resolves to
 * CANCEL_SENTINEL, so the run mode unwinds and onShutdown can run.
 * It never calls process.exit.
 */
export function createAbortBackstop(timeoutMs: number = ABORT_BACKSTOP_MS): {
  trigger: () => void;
  race: <T>(work: Promise<T>) => Promise<T | string>;
  disarm: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveSentinel: ((value: string) => void) | undefined;
  const sentinel = new Promise<string>(resolve => {
    resolveSentinel = resolve;
  });
  let armed = false;
  return {
    trigger: () => {
      if (armed) return;
      armed = true;
      timer = setTimeout(() => resolveSentinel?.(CANCEL_SENTINEL), timeoutMs);
      timer.unref();
    },
    race: <T>(work: Promise<T>) => Promise.race([work, sentinel]),
    disarm: () => {
      if (timer) clearTimeout(timer);
    },
  };
}

/**
 * Run in JSON mode (for subagent). Reads kickoff from stdin,
 * executes the task, and outputs NDJSON events.
 *
 * IMPORTANT: This function ensures a 'return' event is always emitted.
 * If the LLM completes without calling subagent__return, an implicit
 * return event is sent with the final assistant message as the result.
 */
export async function runJsonMode(
  conversation: CreateConversationService,
  engine: CreateDronePluginEngine
): Promise<void> {
  // Read stdin as NDJSON
  const events = await readNdjsonInput();

  // Find the first kickoff event
  const kickoffEvent = events.find(
    (e): e is InputEvent =>
      typeof e === 'object' &&
      e !== null &&
      'type' in e &&
      (e as InputEvent).type === 'kickoff'
  );

  if (!kickoffEvent) {
    throw new Error(
      'No kickoff event found in input. Expected: { "type": "kickoff", "task": "..." }'
    );
  }

  const task = (kickoffEvent as { type: 'kickoff'; task: string }).task;
  if (typeof task !== 'string' || !task.trim()) {
    throw new Error('Invalid kickoff event: task must be a non-empty string');
  }

  // Run the task with NDJSON output
  await engine.runHooks('onBeforePrompt');

  // Create handler that converts OutputEvent to ConversationEvent
  const ndjsonHandler = makeNdjsonOutputEventHandler();
  let hasExplicitReturn = false;
  const conversationHandler: ConversationEventHandler = (
    event: ConversationEvent
  ) => {
    // Track if an explicit return event was emitted
    if (event.kind === 'toolCallBatch') {
      for (const tc of event.toolCalls) {
        if (tc.name === 'subagent__return') {
          hasExplicitReturn = true;
        }
      }
    }
    // Convert ConversationEvent to OutputEvent format
    switch (event.kind) {
      case 'assistantMessage':
        ndjsonHandler({ kind: 'assistantMessage', content: event.content });
        break;
      case 'reasoning':
        ndjsonHandler({ kind: 'reasoning', content: event.content });
        break;
      case 'reasoningComplete':
      case 'assistantMessageComplete':
        // No-op — these markers are only meaningful for the TUI tail region
        break;
      case 'toolCall':
        ndjsonHandler({
          kind: 'toolCall',
          name: event.name,
          input: event.arguments,
        });
        break;
      case 'toolCallBatch':
        // Flatten batch into individual events for NDJSON consumers
        if (event.toolCalls) {
          for (const tc of event.toolCalls) {
            ndjsonHandler({
              kind: 'toolCall',
              name: tc.name,
              input: tc.arguments,
            });
          }
        }
        break;
      case 'toolResult':
        ndjsonHandler({
          kind: 'toolResult',
          name: event.name,
          result: event.content,
        });
        break;
      case 'toolResultBatch':
        // No-op: the per-call `toolResult` events already cover every result,
        // so flattening the batch here would double-emit.
        break;
      case 'error':
        ndjsonHandler({ kind: 'error', message: event.message });
        break;
    }
  };

  // Resolve runtime info early so it's available in both success and error paths
  const runtime = engine.getCapability<{
    subagentId?: string;
    cancelCurrentRequest?: () => void;
  }>('runtime');
  const subagentId = runtime?.subagentId;

  // A SIGTERM or SIGINT cancels the in-flight turn. If the turn does not
  // settle inside the backstop window, the race resolves to CANCEL_SENTINEL
  // so control returns to main(), which runs onShutdown one time.
  const backstop = createAbortBackstop();
  const removeSignalHandlers = installSignalHandlers(() => {
    runtime?.cancelCurrentRequest?.();
    backstop.trigger();
  });

  let response: string;
  try {
    response = await backstop.race(
      conversation.sendUserMessage(task, conversationHandler)
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ndjsonHandler({ kind: 'error', message });
    ndjsonHandler({ kind: 'return', result: '', error: message, subagentId });
    process.exitCode = 1;
    return;
  } finally {
    removeSignalHandlers();
    backstop.disarm();
  }

  if (response === CANCEL_SENTINEL) {
    ndjsonHandler({ kind: 'error', message: 'turn cancelled' });
    ndjsonHandler({
      kind: 'return',
      result: '',
      error: 'cancelled',
      subagentId,
    });
    process.exitCode = 1;
    return;
  }

  // Output the final assistant message
  ndjsonHandler({ kind: 'assistantMessage', content: response });

  // CRITICAL FIX: If no explicit return event was emitted, send an implicit one.
  // This ensures the parent always receives a result, even if the LLM
  // didn't call the subagent__return tool.
  if (!hasExplicitReturn) {
    ndjsonHandler({
      kind: 'return',
      result: response,
      subagentId,
    });
  }

  await engine.runHooks('onAfterToolCall');
}

/**
 * Run in JSON listen mode (for gateway integration).
 * Reads `chat` events from stdin in a loop, processes each via the
 * conversation service, writes NDJSON events to stdout, and emits a
 * `turnComplete` event after each turn.
 *
 * This mode is used when `--output-json` is specified WITHOUT `--once`,
 * enabling a parent process (like drone-gateway) to maintain a persistent
 * agent session across multiple turns.
 */
export async function runJsonListenMode(
  conversation: CreateConversationService,
  engine: CreateDronePluginEngine
): Promise<void> {
  const rl = createInterface({ input });
  const ndjsonHandler = makeNdjsonOutputEventHandler();

  // Reference-expansion notices (the `[expanded @…]` receipt, unresolved/binary
  // warnings) are emitted through the engine's conversation-event hooks, which
  // do NOT reach the per-turn handler passed to sendUserMessage. A global
  // listener is therefore the only seam that sees them. It is scoped to
  // `notice` so it cannot duplicate the kinds the per-turn handler already
  // forwards.
  const unregisterNotices =
    engine.onConversationEvent?.(event => {
      if (event.kind === 'notice') {
        ndjsonHandler({ kind: 'notice', content: event.content });
      }
    }) ?? null;

  // Hoisted above the try so the finally block can remove the listeners.
  const runtime = engine.getCapability<{
    cancelCurrentRequest?: () => void;
  }>('runtime');
  const backstop = createAbortBackstop();
  const onSignal = () => {
    runtime?.cancelCurrentRequest?.();
    backstop.trigger();
    rl.close();
  };
  const removeSignalHandlers = installSignalHandlers(onSignal);

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let event: InputEvent;
      try {
        event = JSON.parse(trimmed) as InputEvent;
      } catch {
        ndjsonHandler({ kind: 'error', message: `Invalid JSON: ${trimmed}` });
        continue;
      }

      // Portable-context control commands. These are not turns: they never
      // run the prompt hooks and never emit `turnComplete`. Handled before
      // the chat-only rejection branch below.
      if (event.type === 'exportContext' || event.type === 'importContext') {
        const capability = engine.getCapability<DronePortableContextCapability>(
          DRONE_PORTABLE_CONTEXT_CAPABILITY_ID
        );
        if (!capability) {
          ndjsonHandler({
            kind:
              event.type === 'exportContext'
                ? 'contextExport'
                : 'contextImport',
            ok: false,
            error: 'portable-context capability is unavailable',
          });
          continue;
        }
        if (event.type === 'exportContext') {
          try {
            const context = await capability.exportContext();
            ndjsonHandler({ kind: 'contextExport', ok: true, context });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            ndjsonHandler({ kind: 'contextExport', ok: false, error: message });
          }
        } else {
          try {
            const result = await capability.importContext(event.context);
            ndjsonHandler({
              kind: 'contextImport',
              ok: true,
              warnings: result.warnings,
              unregisteredTools: result.unregisteredTools,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            ndjsonHandler({ kind: 'contextImport', ok: false, error: message });
          }
        }
        continue;
      }

      if (event.type !== 'chat') {
        ndjsonHandler({
          kind: 'error',
          message: `Expected 'chat' event, got '${event.type}'`,
        });
        continue;
      }

      const message = event.message;
      if (typeof message !== 'string' || !message.trim()) {
        ndjsonHandler({
          kind: 'error',
          message: 'Invalid chat event: message must be a non-empty string',
        });
        continue;
      }

      // Process the message
      await engine.runHooks('onBeforePrompt');

      // A per-turn system instruction (e.g. the room "decide whether to
      // respond" prompt) rides the chat event as a non-persisted reminder.
      if (
        typeof event.systemReminder === 'string' &&
        event.systemReminder.trim()
      ) {
        engine.queueSystemReminder(event.systemReminder);
      }

      const conversationHandler: ConversationEventHandler = (
        convEvent: ConversationEvent
      ) => {
        switch (convEvent.kind) {
          case 'assistantMessage':
            ndjsonHandler({
              kind: 'assistantMessage',
              content: convEvent.content,
            });
            break;
          case 'reasoning':
            ndjsonHandler({ kind: 'reasoning', content: convEvent.content });
            break;
          case 'reasoningComplete':
          case 'assistantMessageComplete':
            // No-op — these markers are only meaningful for the TUI tail region
            break;
          case 'toolCall':
            ndjsonHandler({
              kind: 'toolCall',
              name: convEvent.name,
              input: convEvent.arguments,
            });
            break;
          case 'toolCallBatch':
            // Flatten batch into individual events for NDJSON consumers
            if (convEvent.toolCalls) {
              for (const tc of convEvent.toolCalls) {
                ndjsonHandler({
                  kind: 'toolCall',
                  name: tc.name,
                  input: tc.arguments,
                });
              }
            }
            break;
          case 'toolResult':
            ndjsonHandler({
              kind: 'toolResult',
              name: convEvent.name,
              result: convEvent.content,
            });
            break;
          case 'toolResultBatch':
            // No-op: the per-call `toolResult` events already cover every
            // result, so flattening the batch here would double-emit.
            break;
          case 'error':
            ndjsonHandler({ kind: 'error', message: convEvent.message });
            break;
        }
      };

      const response = await backstop.race(
        conversation.sendUserMessage(message, conversationHandler, event.images)
      );

      if (response !== CANCEL_SENTINEL) {
        ndjsonHandler({ kind: 'assistantMessage', content: response });
      }

      // Signal that this turn is complete
      ndjsonHandler({ kind: 'turnComplete' });

      await engine.runHooks('onAfterToolCall');
    }
  } finally {
    removeSignalHandlers();
    unregisterNotices?.();
    rl.close();
  }
}

/**
 * Run in swarm listen-mode (beacon-spawned interactive agent).
 *
 * Unlike runJsonListenMode (which reads turns from stdin), this mode keeps
 * the process alive and sources turns from the swarm WebSocket: the swarm
 * plugin's `userMessage` WS handler calls `_runtime.submitUserMessage`, which
 * injects a synthetic user turn into the conversation loop. NDJSON events
 * stream to stdout so the beacon/coordinator can observe the turn stream.
 *
 * The function resolves when the process receives SIGTERM/SIGINT (the beacon's
 * terminateAgent sends SIGTERM), releasing the process for a clean exit.
 */
export async function runSwarmListenMode(
  engine: CreateDronePluginEngine,
  shutdownSignal?: { current?: () => void }
): Promise<void> {
  const ndjsonHandler = makeNdjsonOutputEventHandler();

  // Register a global conversation-event listener that streams NDJSON to
  // stdout, mirroring runJsonListenMode's per-turn handler. This covers turns
  // injected via _runtime.submitUserMessage (which has no per-call handler).
  const unregister =
    engine.onConversationEvent?.(event => {
      switch (event.kind) {
        case 'assistantMessage':
          ndjsonHandler({ kind: 'assistantMessage', content: event.content });
          break;
        case 'reasoning':
          ndjsonHandler({ kind: 'reasoning', content: event.content });
          break;
        case 'toolCall':
          ndjsonHandler({
            kind: 'toolCall',
            name: event.name,
            input: event.arguments,
          });
          break;
        case 'toolCallBatch':
          if (event.toolCalls) {
            for (const tc of event.toolCalls) {
              ndjsonHandler({
                kind: 'toolCall',
                name: tc.name,
                input: tc.arguments,
              });
            }
          }
          break;
        case 'toolResult':
          ndjsonHandler({
            kind: 'toolResult',
            name: event.name,
            result: event.content,
          });
          break;
        case 'toolResultBatch':
          // No-op: the per-call `toolResult` events already cover every
          // result, so flattening the batch here would double-emit.
          break;
        case 'error':
          ndjsonHandler({ kind: 'error', message: event.message });
          break;
        case 'notice':
          ndjsonHandler({ kind: 'notice', content: event.content });
          break;
        case 'roundComplete':
          ndjsonHandler({ kind: 'turnComplete' });
          break;
        case 'aside':
          ndjsonHandler({
            kind: 'aside',
            question: event.question,
            answer: event.answer,
          });
          break;
        default:
          break;
      }
    }) ?? null;

  // Hoisted above the try so the finally block can remove the listeners.
  let removeSignalHandlers: (() => void) | undefined;
  const runtime = engine.getCapability<{
    cancelCurrentRequest?: () => void;
  }>('runtime');
  try {
    // Keep the process alive until the beacon asks us to exit. Two triggers
    // resolve the same deferred: an OS signal (SIGTERM/SIGINT from the
    // beacon's terminateAgent), or `_runtime.requestShutdown()` driven by the
    // WebSocket `shutdown` command. The in-process path runs onShutdown
    // without a signal, so it also works where SIGTERM is not catchable.
    await new Promise<void>(resolve => {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      removeSignalHandlers = installSignalHandlers(() => {
        runtime?.cancelCurrentRequest?.();
        settle();
      });
      if (shutdownSignal) shutdownSignal.current = settle;
    });
  } finally {
    if (shutdownSignal) shutdownSignal.current = undefined;
    removeSignalHandlers?.();
    unregister?.();
  }
}

/**
 * Run the interactive chat loop using readline.
 */
export async function runInteractiveLoop(
  conversation: CreateConversationService,
  engine: CreateDronePluginEngine,
  logger: CreateConsoleLogger,
  sessionManager: CreateSessionManager
): Promise<void> {
  const rl: Interface = createInterface({ input, output });
  const promptLabel = buildPromptLabel(conversation, engine);

  let shouldExit = false;
  // Render conversation events (reasoning, tool calls, results, assistant
  // messages) as they stream from any source (regular messages and macro
  // chat-prompt steps alike). This is the console-mode counterpart to the
  // TUI's global listener.
  const unregisterConversationEvents =
    engine.onConversationEvent?.(
      makePlainOutputEventHandler({ renderAssistantMessage: true })
    ) ?? null;

  // Hoisted above the try so the finally block can remove the listeners.
  const runtime = engine.getCapability<{
    cancelCurrentRequest?: () => void;
  }>('runtime');
  const backstop = createAbortBackstop();
  const onSignal = () => {
    runtime?.cancelCurrentRequest?.();
    backstop.trigger();
    rl.close();
  };
  const removeSignalHandlers = installSignalHandlers(onSignal);

  try {
    while (true) {
      const raw = await rl.question(promptLabel);
      const line = raw.trim();

      if (line.length === 0) continue;

      // Check for slash commands first
      if (line.startsWith('/')) {
        // Dispatch through engine (checks plugin commands, then built-ins).
        const handled = await engine.dispatchSlashCommand(line, {
          logger,
          engine: {
            executeTool: (name, input) => engine.executeTool(name, input),
            runWorkflow: (name, args) => engine.runWorkflow(name, args),
            runHooks: hookName => engine.runHooks(hookName),
            getCapability: <T>(id: string) => engine.getCapability<T>(id),
            dispatchSlashCommand: (l, ctx) =>
              engine.dispatchSlashCommand(l, ctx),
            onConversationEvent: cb => engine.onConversationEvent?.(cb),
            mountTool: name => engine.mountTool(name),
            unmountTool: name => engine.unmountTool(name),
            listMountedTools: () => engine.listMountedTools(),
          },
          conversation: {
            getModel: () => conversation.getModel(),
            setModel: m => conversation.setModel(m),
            getReasoningLevel: () => conversation.getReasoningLevel(),
            setReasoningLevel: l => conversation.setReasoningLevel(l),
            sendUserMessage: (p, onEvent) =>
              conversation.sendUserMessage(p, onEvent),
            clearSession: () => conversation.clearSession(),
            steerMessage: c => conversation.steerMessage(c),
            askAside: q => conversation.askAside(q),
            enqueueSlashCommand: (line: string) =>
              conversation.enqueueSlashCommand?.(line),
            getDebugSubsystems: () => conversation.getDebugSubsystems(),
            enableDebugSubsystem: name =>
              conversation.enableDebugSubsystem(name),
            disableDebugSubsystem: name =>
              conversation.disableDebugSubsystem(name),
          },
          sessionManager: {
            appendUserMessage: m => sessionManager.appendUserMessage(m),
            appendAssistantMessage: (content, toolCalls) =>
              sessionManager.appendAssistantMessage(content, toolCalls),
            appendToolResult: (name, content, id) =>
              sessionManager.appendToolResult(
                name,
                capToolResultContent(
                  content,
                  resolveToolResultBudget(engine.getConfig().session)
                ),
                id
              ),
          },
          exit: () => {
            shouldExit = true;
          },
          printHelp: () => {
            const commands = engine.getSlashCommands();
            const lines = ['Available slash commands:'];
            for (const cmd of commands) {
              lines.push(`  ${cmd.command.padEnd(20)} ${cmd.description}`);
            }
            logger.info(lines.join('\n'));
          },
        });

        if (handled) {
          if (shouldExit) break;
          continue;
        }

        logger.warn(
          `Unknown command: ${line}. Type /help for available commands.`
        );
        continue;
      }

      // Regular chat message
      await engine.runHooks('onBeforePrompt');
      // The global listener above renders the assistant reply and tool
      // events; pass no per-call handler to avoid double-rendering.
      await backstop.race(conversation.sendUserMessage(line));
      await engine.runHooks('onAfterToolCall');
    }
  } finally {
    removeSignalHandlers();
    backstop.disarm();
    unregisterConversationEvents?.();
    rl.close();
  }
}

export function getLlmCapability(
  engine: CreateDronePluginEngine
): DroneLlmCapability | undefined {
  return engine.getCapability<DroneLlmCapability>('llm');
}
