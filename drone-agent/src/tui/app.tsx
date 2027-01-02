import type React from 'react';
/**
 * Root TUI component for drone-agent.
 *
 * Four regions stacked vertically:
 *
 *   ┌──────────────────────────────────────┐
 *   │ Chat log (scrollable via <Static>)   │
 *   │                                      │
 *   ├──────────────────────────────────────┤
 *   │ Tail region (live-updating items)    │
 *   ├──────────────────────────────────────┤
 *   │ Mid panel (widgets)                  │
 *   ├──────────────────────────────────────┤
 *   │ Input line                           │
 *   ├──────────────────────────────────────┤
 *   │ Status bar (model | plugins | pwd)   │
 *   └──────────────────────────────────────┘
 *
 * The TUI manages a stack of color overrides (one per plugin) and
 * cycles through them on a 5s timer. Pushed overrides are not
 * auto-cleaned up — plugins pop when they're done.
 *
 * Tail region: all in-flight content (reasoning, tool calls, assistant
 * messages) is rendered as live React components in the tail. When the
 * content completes, it is atomically committed to the <Static> scrollback.
 * This enables parallel tool execution and fixes the soft-wrap color bug.
 *
 * Tool render components: plugins can optionally register a custom JSX
 * component for rendering their tool call state via DroneToolDefinition's
 * `renderComponent` field. When not provided, the default ToolCallProgress
 * (JSON with arrows) is used as fallback.
 */

import { Box, useApp, useInput } from 'ink';
import os from 'node:os';
import path from 'node:path';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertBar } from './components/AlertBar.js';
import { ChatLog } from './components/ChatLog.js';
import { CompletionMenu } from './components/CompletionMenu.js';
import { ElicitationPrompt } from './components/ElicitationPrompt.js';
import { InputLine } from './components/InputLine.js';
import { MidPanel } from './components/MidPanel.js';
import {
  INTERCEPT_CHOICE_VALUES,
  SlashCommandInterceptPrompt,
} from './components/SlashCommandInterceptPrompt.js';
import { StatusBar } from './components/StatusBar.js';
import { useChatLog } from './hooks/useChatLog.js';
import { useColorOverrides } from './hooks/useColorOverrides.js';
import { useCompletion } from './hooks/useCompletion.js';
import { useConversationEventBridge } from './hooks/useConversationEventBridge.js';
import { useDebouncedWindowSize } from './hooks/useDebouncedWindowSize.js';
import { usePerformanceDrain } from './hooks/usePerformanceDrain.js';
import { useElicitation } from './hooks/useElicitation.js';
import { useLlmIndicator } from './hooks/useLlmIndicator.js';
import { useSlashIntercept } from './hooks/useSlashIntercept.js';
import { useStatusBar } from './hooks/useStatusBar.js';
import { useStatusAlerts } from './hooks/useStatusAlerts.js';
import { useTailRegion } from './hooks/useTailRegion.js';
import {
  isMidPanelWidget,
  type DroneTuiOptions,
  type MidPanelWidget,
} from './types.js';
import type { DroneToolDescriptor } from 'drone-core';
import { CANCEL_SENTINEL } from '../runtime/conversation-service.js';
import { matchSubcommandShapedLine } from '../runtime/slash-command-detection.js';

/** Number of choices the bare-command intercept picker offers. */
const INTERCEPT_CHOICE_COUNT = INTERCEPT_CHOICE_VALUES.length;

/** Map an intercept picker index to its choice value. */
function interceptChoiceAt(
  index: number
): (typeof INTERCEPT_CHOICE_VALUES)[number] {
  return INTERCEPT_CHOICE_VALUES[index];
}

/** Build a prompt label like `drone> ` or `unix-beard> `. */
function buildPromptLabel(opts: DroneTuiOptions): string {
  const persona = opts.engine
    .getCapability<{
      getActivePersona: () => { name: string } | null;
    }>('persona')
    ?.getActivePersona();
  if (persona) {
    return `${persona.name.toLowerCase().replace(/\s+/g, '-')}> `;
  }
  return 'drone> ';
}

function shortHomePath(cwd: string): string {
  const home = os.homedir();
  if (cwd === home) return '~';
  if (cwd.startsWith(home + path.sep)) {
    return '~' + cwd.slice(home.length);
  }
  return cwd;
}

export function App(opts: DroneTuiOptions): React.JSX.Element {
  const { exit } = useApp();

  // ── Hooks ────────────────────────────────────────────────────────────
  const { scheme, pushColorOverride, popColorOverride } = useColorOverrides();
  const { isLlmActive, llmFrame, setIsLlmActive } = useLlmIndicator();
  const { entries, appendEntry, log } = useChatLog(opts.initialEntries);
  const {
    items: tailItems,
    addItem,
    updateItem,
    commitItem,
    removeItem,
    clear: clearTail,
  } = useTailRegion();
  const {
    activeQuestion,
    pickerIndex,
    setPickerIndex,
    commitAnswer,
    cancelQuestion,
  } = useElicitation(opts.engine);
  const {
    pending: interceptPending,
    selection: interceptSelection,
    isOpen: interceptOpen,
    open: openIntercept,
    move: moveIntercept,
    close: closeIntercept,
  } = useSlashIntercept();
  const { ctxPct, cwd } = useStatusBar(
    opts.conversation.getEstimatedContextUsagePercent,
    entries.length
  );
  const statusAlerts = useStatusAlerts(opts.engine, opts.alertPollMs);
  // Debounce resize events to reduce flicker during window-drag gestures.
  usePerformanceDrain();
  const { columns } = useDebouncedWindowSize(120);

  // ── TUI config: syntax highlighting colors and code background ─────
  const tuiConfig = useMemo(() => {
    try {
      return opts.engine.getConfig().tui;
    } catch {
      return undefined;
    }
  }, [opts.engine]);

  // ── Initial workflow host mode (--workflow) ─────────────────────────
  // Runs once on mount. Elicitations surface through useElicitation (the
  // engine capability is wired there), conversation events stream through
  // the subscription above, and a kickMessage reply is a normal chat turn
  // through the main conversation (the envelope was applied by the
  // runner). When the workflow owns continueSession=false, the App exits
  // Ink programmatically after the reply renders.
  const workflowStartedRef = useRef(false);
  const workflowLogRef = useRef(log);
  workflowLogRef.current = log;
  useEffect(() => {
    if (!opts.initialWorkflow || workflowStartedRef.current) return;
    workflowStartedRef.current = true;
    const logFn = (
      text: string,
      kind?: import('./types.js').ChatEntry['kind']
    ) => workflowLogRef.current(text, kind);
    void (async () => {
      const { name, args } = opts.initialWorkflow!;
      logFn(`Running workflow ${name}...`, 'info');
      setIsLlmActive(true);
      try {
        await opts.engine.runHooks('onBeforePrompt');
        const result = await opts.engine.runWorkflow(name, args);
        if (result.toolResult) {
          logFn(result.toolResult, 'toolResult');
        }
        await opts.engine.runHooks('onAfterToolCall');
        if (result.kickMessage) {
          logFn(result.kickMessage, 'user');
          await opts.engine.runHooks('onBeforePrompt');
          const reply = await opts.conversation.sendUserMessage(
            result.kickMessage
          );
          if (reply !== CANCEL_SENTINEL) {
            await opts.engine.runHooks('onAfterToolCall');
          }
        }
        opts.onWorkflowComplete?.({
          continueSession: result.continueSession === true,
        });
        if (result.continueSession !== true) {
          exit();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logFn(`Workflow failed: ${msg}`, 'error');
        opts.onWorkflowComplete?.({ continueSession: false });
        exit();
      } finally {
        setIsLlmActive(false);
      }
    })();
  }, []);
  const syntaxColors = tuiConfig?.syntaxHighlighting?.colors;
  const codeBackground = tuiConfig?.syntaxHighlighting?.codeBackground;

  // ── Mid-panel widget state ────────────────────────────────────────────
  const midPanelWidgetsRef = useRef<MidPanelWidget[]>([]);

  // Discover mid-panel widgets from plugin capabilities on mount.
  useEffect(() => {
    for (const plugin of opts.engine.listPlugins()) {
      if (!plugin.enabled) {
        continue;
      }
      const widget = opts.engine.getCapability<MidPanelWidget>(plugin.id);
      if (!widget || !isMidPanelWidget(widget)) {
        continue;
      }
      const existingIdx = midPanelWidgetsRef.current.findIndex(
        w => w.id === widget.id
      );
      if (existingIdx !== -1) {
        midPanelWidgetsRef.current[existingIdx] = widget;
      } else {
        midPanelWidgetsRef.current.push(widget);
      }
    }
  }, [opts.engine]);

  // ── Input line state ────────────────────────────────────────────────
  const [input, setInput] = useState<string>('');
  const inputValueRef = useRef<string>('');
  inputValueRef.current = input;

  // Controlled caret + completion menu. The caret lives here so accepting
  // a completion can reposition it; the menu recomputes from (input, caret).
  const [cursorOffset, setCursorOffset] = useState<number>(0);
  const completion = useCompletion({
    value: input,
    caret: cursorOffset,
    engine: opts.engine,
    cwd,
    homedir: os.homedir(),
  });

  useConversationEventBridge({
    engine: opts.engine,
    scheme,
    syntaxColors,
    codeBackground,
    columns,
    log,
    appendEntry,
    addItem,
    updateItem,
    commitItem,
    removeItem,
    clearTail,
  });

  // ── Host slash-command context ────────────────────────────────────────
  // Wire the TUI's rich context (colored logger, exit, printHelp) into the
  // conversation service so queued and remote-dispatched (submitUserMessage)
  // slash commands run with the same UX as interactive ones — falling back
  // to the service's bare logger otherwise.
  useEffect(() => {
    opts.conversation.setSlashCommandContext?.(() => ({
      logger: {
        info: msg => log(msg, 'user'),
        warn: msg => log(msg, 'error'),
        error: msg => log(msg, 'error'),
      },
      engine: opts.engine,
      conversation: opts.conversation,
      sessionManager: opts.sessionManager,
      exit: () => exit(),
      printHelp: () => printHelp(opts, log),
    }));
  }, [opts.engine, opts.conversation, opts.sessionManager, log]);

  // ── Slash command handlers ──────────────────────────────────────────
  type SlashDispatchCtx = Omit<
    import('drone-core').DroneSlashCommandContext,
    'line' | 'args'
  >;
  const buildSlashDispatchCtx = useCallback(
    (): SlashDispatchCtx => ({
      logger: {
        info: (msg: string) => log(msg, 'user'),
        warn: (msg: string) => log(msg, 'error'),
        error: (msg: string) => log(msg, 'error'),
      },
      engine: opts.engine,
      conversation: opts.conversation,
      sessionManager: opts.sessionManager,
      exit: () => exit(),
      printHelp: () => printHelp(opts, log),
    }),
    [opts, log, exit]
  );

  /**
   * Dispatch a slash line WITHOUT toggling the LLM-active indicator. Used by
   * busy-immediate commands (busyBehavior true subcommand, or the universal
   * --now override) so a genuinely in-flight LLM turn keeps its spinner while
   * the side command runs, and the busy branch stays active for the next
   * input.
   */
  const dispatchSlashLine = useCallback(
    async (line: string) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;

      log(`> ${trimmed}`, 'user');

      if (trimmed.startsWith('/')) {
        const handled = await opts.engine.dispatchSlashCommand(
          trimmed,
          buildSlashDispatchCtx()
        );
        if (handled) return;
        log(
          `Unknown command: ${trimmed}. Type /help for available commands.`,
          'error'
        );
      }
    },
    [opts.engine, buildSlashDispatchCtx, log]
  );

  const runSlashCommand = useCallback(
    async (line: string) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;

      if (!trimmed.startsWith('/')) {
        const cmd = matchSubcommandShapedLine(
          trimmed,
          opts.engine.getSlashCommands()
        );
        if (cmd) {
          openIntercept(trimmed, cmd);
          return;
        }
      }

      log(`> ${trimmed}`, 'user');

      if (trimmed.startsWith('/')) {
        setIsLlmActive(true);
        try {
          const handled = await opts.engine.dispatchSlashCommand(
            trimmed,
            buildSlashDispatchCtx()
          );
          if (handled) return;
          log(
            `Unknown command: ${trimmed}. Type /help for available commands.`,
            'error'
          );
          return;
        } finally {
          setIsLlmActive(false);
        }
      }

      // Regular chat message
      setIsLlmActive(true);
      try {
        await opts.engine.runHooks('onBeforePrompt');
        const response = await opts.conversation.sendUserMessage(trimmed);

        if (response === CANCEL_SENTINEL) return;
        await opts.engine.runHooks('onAfterToolCall');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`Error: ${msg}`, 'error');
      } finally {
        setIsLlmActive(false);
      }
    },
    [opts, log, buildSlashDispatchCtx, setIsLlmActive, openIntercept]
  );

  const cancelIntercept = useCallback(() => {
    const pending = interceptPending;
    closeIntercept();
    if (pending) {
      setInput(pending.originalLine);
      setCursorOffset(pending.originalLine.length);
    }
  }, [interceptPending, closeIntercept]);

  const commitIntercept = useCallback(
    async (index: number) => {
      const pending = interceptPending;
      if (!pending) return;
      const choice = interceptChoiceAt(index);
      if (choice === 'cancel') {
        cancelIntercept();
        return;
      }
      closeIntercept();
      if (choice === 'run') {
        await runSlashCommand(`/${pending.originalLine}`);
        return;
      }
      log(`> ${pending.originalLine}`, 'user');
      setIsLlmActive(true);
      try {
        await opts.engine.runHooks('onBeforePrompt');
        const response = await opts.conversation.sendUserMessage(
          pending.originalLine,
          undefined,
          undefined,
          { skipCommandHint: true }
        );
        if (response === CANCEL_SENTINEL) return;
        await opts.engine.runHooks('onAfterToolCall');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`Error: ${msg}`, 'error');
      } finally {
        setIsLlmActive(false);
      }
    },
    [
      interceptPending,
      cancelIntercept,
      closeIntercept,
      runSlashCommand,
      log,
      opts,
      setIsLlmActive,
    ]
  );

  // ── Unified keybindings ──────────────────────────────────────────────
  // Elicitation questions take priority; if none active, fall through to
  // global bindings.
  useInput((inputChar, key) => {
    // ── Elicitation handling (highest priority) ────────────────────────
    if (activeQuestion) {
      if (key.ctrl && inputChar === 'c') {
        cancelQuestion();
        return;
      }
      if (activeQuestion.freeform) {
        if (key.escape) {
          cancelQuestion();
        }
        return;
      }
      const choices = activeQuestion.choices ?? [];
      if (key.upArrow) {
        setPickerIndex(prev => (prev - 1 + choices.length) % choices.length);
        return;
      }
      if (key.downArrow) {
        setPickerIndex(prev => (prev + 1) % choices.length);
        return;
      }
      if (key.return) {
        const choice = choices[pickerIndex];
        if (choice) commitAnswer(choice.value);
        return;
      }
      if (/^[1-9]$/.test(inputChar)) {
        const idx = Number.parseInt(inputChar, 10) - 1;
        if (idx >= 0 && idx < choices.length) {
          commitAnswer(choices[idx].value);
        }
      }
      return;
    }

    // ── Completion menu (below elicitation, above the global bindings) ──
    // ── Bare-command intercept picker (below elicitation, above menu) ───
    if (interceptOpen) {
      if (key.ctrl && inputChar === 'c') {
        cancelIntercept();
        return;
      }
      if (key.escape) {
        cancelIntercept();
        return;
      }
      if (key.upArrow) {
        moveIntercept('up', INTERCEPT_CHOICE_COUNT);
        return;
      }
      if (key.downArrow) {
        moveIntercept('down', INTERCEPT_CHOICE_COUNT);
        return;
      }
      if (key.return) {
        if (interceptSelection !== null) {
          void commitIntercept(interceptSelection);
        }
        return;
      }
      if (/^[1-9]$/.test(inputChar)) {
        const idx = Number.parseInt(inputChar, 10) - 1;
        if (idx >= 0 && idx < INTERCEPT_CHOICE_COUNT) {
          void commitIntercept(idx);
        }
      }
      return;
    }

    if (completion.open) {
      if (key.escape) {
        completion.close();
        return;
      }
      if (key.tab && key.shift) {
        completion.move(-1);
        return;
      }
      if (key.tab) {
        completion.move(1);
        return;
      }
      if (key.upArrow) {
        completion.move(-1);
        return;
      }
      if (key.downArrow) {
        completion.move(1);
        return;
      }
      if (key.return) {
        const accepted = completion.accept();
        if (accepted) {
          setInput(accepted.value);
          setCursorOffset(accepted.caret);
        }
        return;
      }
      // Any other key falls through; typing continues to filter live.
    } else if (key.tab && activeQuestion === null) {
      completion.openAt();
      return;
    }

    // ── Global keybindings (fall through) ─────────────────────────────
    if (key.escape) {
      if (isLlmActive) {
        opts.conversation.cancelCurrentRequest?.();
        log('Cancelled current request.', 'info');
      }
      return;
    }
    if (key.ctrl && inputChar === 'c') {
      exit();
      return;
    }
    if (inputChar === '?' && inputValueRef.current === '') {
      printHelp(opts, log);
    }
  });

  // ── Persona-driven color override ─────────────────────────────────
  useEffect(() => {
    const personaCap = opts.engine.getCapability<{
      getActivePersona: () => { id: string; uiColor?: string } | null;
      onPersonaChange: (
        callback: (persona: { id: string; uiColor?: string } | null) => void
      ) => void;
    }>('persona');
    if (!personaCap) return;
    const PERSONA_OVERRIDE_PREFIX = 'persona:';
    let activePersonaOverrideId: string | null = null;
    personaCap.onPersonaChange(persona => {
      if (activePersonaOverrideId !== null) {
        popColorOverride(activePersonaOverrideId);
        activePersonaOverrideId = null;
      }
      if (persona?.uiColor) {
        activePersonaOverrideId = `${PERSONA_OVERRIDE_PREFIX}${persona.id}`;
        pushColorOverride({
          id: activePersonaOverrideId,
          label: persona.id,
          tint: persona.uiColor,
        });
      }
    });
  }, [opts.engine, pushColorOverride, popColorOverride]);

  // ── Status bar content ─────────────────────────────────────────────
  // Full-form identity: <providerId>/<modelLocalId>. The conversation's
  // getModel() may already return the full form (after /model) or a bare
  // local id (initial activation); normalize for display.
  const llmCapForStatus = opts.engine.getCapability<{
    getActiveProviderId: () => string;
    getActiveModelFullId?: () => string;
  }>('llm');
  const model =
    llmCapForStatus?.getActiveModelFullId?.() ?? opts.conversation.getModel();
  const pluginCount = opts.engine.getRegisteredPluginCount();
  const totalTools = opts.engine.getRegisteredToolCount();
  const allToolsDescs = opts.engine.listTools();
  const personaCapForTools = opts.engine.getCapability<{
    getFilteredTools?: (tools: DroneToolDescriptor[]) => DroneToolDescriptor[];
  }>('persona');
  const availableTools = personaCapForTools?.getFilteredTools
    ? personaCapForTools.getFilteredTools(allToolsDescs).length
    : allToolsDescs.filter(t => !t.defaultHidden).length;
  const personaLabel = useMemo(() => {
    const persona = opts.engine
      .getCapability<{
        getActivePersona: () => { name: string } | null;
      }>('persona')
      ?.getActivePersona();
    return persona ? ` persona:${persona.name}` : '';
  }, [opts.engine]);
  const statusLeft = ` model:${model} │ plugins:${pluginCount} │ tools:${availableTools}/${totalTools} │ ctx:${
    ctxPct ?? '?'
  }%${personaLabel} `;

  // ── LLM working indicator: compute current frame and color ────────
  const llmColor = isLlmActive ? scheme.border : 'gray';

  // ── Render ─────────────────────────────────────────────────────────
  return (
    <Box flexDirection="column" width="100%" height="100%">
      <ChatLog
        entries={entries}
        tailItems={tailItems}
        scheme={scheme}
        syntaxColors={syntaxColors}
        codeBackground={codeBackground}
      />
      <MidPanel widgets={midPanelWidgetsRef.current} scheme={scheme} />
      <InputLine
        value={input}
        onChange={setInput}
        onSubmit={value => {
          setInput('');
          const trimmed = value.trim();
          if (trimmed.length === 0) return;

          if (isLlmActive) {
            if (trimmed === '/cancel') {
              opts.conversation.cancelCurrentRequest?.();
              log('Cancelled current request.', 'info');
              return;
            }
            if (trimmed.startsWith('/')) {
              // Command channel while busy: classify the line (never send a
              // slash command as plain text — ADR 040 unified channel).
              const cls = opts.engine.classifySlashCommand(trimmed);
              if (cls.kind === 'unknown') {
                log(
                  `Unknown command: ${trimmed}. Type /help for available commands.`,
                  'error'
                );
                return;
              }
              if (cls.behavior) {
                // Immediate (declared busyBehavior true, subcommand-aware fn,
                // or the universal --now override). Dispatch directly WITHOUT
                // toggling isLlmActive — no spinner clear for an immediate
                // command.
                void dispatchSlashLine(cls.strippedLine);
                return;
              }
              // Queued: defer until the current task finishes (the --now
              // escape hatch was already consumed by classify).
              log(`> ${trimmed}`, 'user');
              log(
                `${cls.command.command} (deferred — runs when the current task finishes)`,
                'notice'
              );
              opts.conversation.enqueueSlashCommand?.(cls.strippedLine);
              return;
            }
            opts.conversation.enqueueUserMessage?.(trimmed);
            log(`> ${trimmed}`, 'user');
            return;
          }

          void runSlashCommand(value);
        }}
        scheme={scheme}
        promptLabel={buildPromptLabel(opts)}
        llmFrame={llmFrame}
        llmColor={llmColor}
        disabled={activeQuestion !== null || interceptOpen}
        columns={columns}
        cursorOffset={cursorOffset}
        onCursorChange={setCursorOffset}
        completionActive={completion.open}
      />
      <AlertBar alerts={statusAlerts} scheme={scheme} />
      {completion.open ? (
        <CompletionMenu
          items={completion.items}
          selectedIndex={completion.index}
          scheme={scheme}
        />
      ) : null}
      {interceptPending ? (
        <SlashCommandInterceptPrompt
          line={interceptPending.originalLine}
          command={interceptPending.command}
          selection={interceptSelection}
          scheme={scheme}
        />
      ) : null}
      {activeQuestion ? (
        <ElicitationPrompt
          question={activeQuestion}
          pickerIndex={pickerIndex}
          scheme={scheme}
          onSubmit={commitAnswer}
          columns={columns}
        />
      ) : null}
      <StatusBar
        left={statusLeft}
        cwd={` ${shortHomePath(cwd)} `}
        scheme={scheme}
      />
    </Box>
  );
}

function printHelp(
  opts: DroneTuiOptions,
  log: (text: string, kind?: import('./types.js').ChatEntry['kind']) => void
): void {
  const helpLines: string[] = [
    'Keybindings:',
    '',
    '  Ctrl+C            Quit',
    '  Escape            Cancel current request (when LLM is active)',
    '  F1 / ?            Show this help',
    '  Ctrl+J            Insert newline in multi-line input',
    '',
    'Text selection:',
    '',
    "  Use your terminal's native selection (Shift-drag in GNOME Terminal",
    '  and WezTerm, mouse drag in iTerm2 / kitty). Ink does not use the',
    '  alternate screen buffer, so chat history stays in scrollback.',
    '',
    'Slash commands:',
    '',
  ];

  const commands = opts.engine.getSlashCommands();
  for (const cmd of commands) {
    helpLines.push(`  ${cmd.command.padEnd(20)} ${cmd.description}`);
  }

  log('Help', 'info');
  log(helpLines.join('\n'));
}
