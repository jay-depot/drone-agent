---
key: plan-bare-command-interception-and-slash-hints
tags:
  - plan
  - slash-command
  - tui
  - system-reminder
  - adr-335
created: 2026-12-24T17:31:26.056Z
updated: 2026-12-24T17:51:02.631Z
---

# PLAN — Bare-command interception and missed-slash reminders

Status: READY FOR EXECUTION. Written 2026-12-24. ADR: `docs/adr/335-bare-command-interception-and-slash-hints.md`.
Language: ASD-STE100 Simplified Technical English.

Line numbers below come from one working tree. They drift. Re-grep before you edit.

---

## 1. Purpose

A user can forget the leading `/` in a slash command. Example: the user types
`checkpoint create foo`. The correct line is `/checkpoint create foo`. The bare
line has no `/`. The agent sends it to the model as prose. The model looks for
a tool named `checkpoint`. No such tool exists. `checkpoint` is a slash
command. The model uses several turns and pollutes the session. The checkpoint
then has no value.

This plan removes the problem. It adds two mechanisms.

- **Mechanism 1 — TUI interceptor.** It stops a subcommand-shaped bare command
  before the send. It asks the user to select. It is precise. It never loses
  the message.
- **Mechanism 2 — one-shot reminder.** It tells the model that the message can
  be a slash command. It is broad and reactive. It covers all hosts, the busy
  path, and the shapes that mechanism 1 does not catch.

## 2. Scope

In scope: the TUI (idle state) for the interceptor. All hosts for the reminder.

Out of scope: readline host parity, a remote/gateway hint, a nullable selection
in the elicitation contract, fuzzy typo matching, and the consolidation of the
`subcommands` field. ADR 335 records all of these as 0.2.x future work.

## 3. Decisions (exact selections)

- **D1 — Two mechanisms, two gates.** The interceptor gate is precise (it
  blocks). The reminder gate is broad (it only advises).
- **D2 — Interceptor gate.** A line with no leading `/`, whose first
  whitespace token is a registered command name, and which is
  **subcommand-shaped**: the line is the bare name alone, OR the second token
  is a declared subcommand of that command. The declaration is a new optional
  field `subcommands?: string[]` on `DroneSlashCommand`.
- **D3 — Interceptor behavior.** A confirm picker with three choices in this
  order: `Run /checkpoint create foo`, `Send as message`, `Cancel`. **No
  default selection.** Enter does nothing until the user selects. The `↑` key
  from no selection selects the first item. The `↓` key from no selection
  selects the last item. After a selection, the keys wrap. The keys `1` to `9`
  select and commit an item. The `Esc` key cancels and **restores the text to
  the input line**, with the caret at the end, so the user can prepend `/`.
- **D4 — UI shape.** One shared presentational component `ChoicePicker`
  (`selectedIndex: number | null`). `ElicitationPrompt` reuses it and keeps a
  non-null index. The interceptor has its own hook and component. It does not
  use the elicitation capability.
- **D5 — Reminder.** One-shot, broad, reactive. The conversation service
  queues it at the text-append funnel.
- **D6 — Suppression.** `sendUserMessage` gains an optional 4th argument
  `options?: { skipCommandHint?: boolean }`. The interceptor prose branch and
  all synthetic senders set `skipCommandHint: true`.
- **D7 — Config.** `config.session.announceSlashCommandHints` (default `true`)
  gates the reminder. The interceptor has no toggle.
- **D8 — Scope.** TUI, idle only. The busy path queues as prose; the reminder
  covers it.

## 4. The interceptor gate — exact rules

Input: the raw trimmed line (no leading `/`).

```
tokens = line.split whitespace (drop empties)
name   = tokens[0]
cmd    = the registered command whose command === '/' + name, or none
if cmd is none            -> no interception
if cmd.subcommands is not declared or empty -> no interception
if tokens has exactly 1 item -> INTERCEPT (bare name of a subcommand-bearing command)
if tokens[1] is in cmd.subcommands -> INTERCEPT
otherwise -> no interception
```

Results (use these as test vectors):

| line                    | intercept? | reason                                      |
| ----------------------- | ---------- | ------------------------------------------- |
| `checkpoint create foo` | yes        | `create` is declared                        |
| `checkpoint`            | yes        | bare name, subcommands declared             |
| `checkpoint frobnicate` | no         | `frobnicate` is not declared                |
| `clear the cache`       | no         | `/clear` declares no subcommands            |
| `help me understand`    | no         | `/help` declares no subcommands             |
| `todo add buy milk`     | yes        | `add` is declared                           |
| `model gpt-4o`          | no         | `/model` declares no subcommands (v1 limit) |
| `swarm-memory status`   | yes        | `status` is declared                        |

## 5. The reminder gate — exact rules

Input: one user turn text, at the text-append funnel.

```
name = first whitespace token of the text
if options.skipCommandHint is true -> no reminder
if name is a registered command name (without the slash) -> queue ONE reminder
```

The gate does not look at the second token. That is the "broad" property.

Reminder template (send this string to `engine.queueSystemReminder`):

```
# Possible missed slash command

The user's last message starts with the word "<name>". "<name>" is a slash
command that the user types in the app, not a tool that you call. The user can
have forgotten the leading "/".

If it is not clear that the user wants ordinary prose, ask the user to send the
message again with a leading "/". Do not look for a tool with that name.

Slash commands in this session: <comma-separated bare names>.
```

The list comes from `engine.getSlashCommands()`, mapped with
`cmd.command.slice(1)`.

---

## 6. Steps

Each step lists: the agent type, the dependencies, the files, and the work.

### S0 — Add the `subcommands` field and the config key (agent: coder)

Dependencies: none.

Files:

- `drone-core/src/plugin-system.ts`
- `drone-core/src/config-types.ts`
- `drone-core/src/config-schema.ts`

Work:

1. In `plugin-system.ts`, add the optional field to `DroneSlashCommand`
   (`export type DroneSlashCommand = {`):

```ts
  /**
   * The literal positional subcommands this command accepts (e.g.
   * `['create', 'restore', 'delete', 'rename', 'list']`). Used by the
   * bare-command interceptor to decide if a slash-less line is
   * subcommand-shaped. Omit for commands with no positional subcommands.
   * NOTE: this duplicates the set the handler branches on; ADR 335 tracks
   * the 0.2.x consolidation that makes this field the single source.
   */
  subcommands?: string[];
```

2. In `config-types.ts`, add to `DroneSessionConfig` (near
   `announceToolRemovals`):

```ts
  /**
   * When true (default), a user turn whose first word matches a registered
   * slash-command name queues a one-shot advisory reminder telling the model
   * the user may have forgotten the leading "/". Set false to silence it.
   */
  announceSlashCommandHints?: boolean;
```

3. In `config-types.ts` `DEFAULT_AGENT_CONFIG.session`, add
   `announceSlashCommandHints: true,` next to `announceToolRemovals: true,`.

4. In `config-schema.ts` `session`, add
   `announceSlashCommandHints: Type.Optional(Type.Boolean()),` next to
   `announceToolRemovals`.

5. Populate `subcommands` in the 13 command files (S8). S0 only adds the
   type and the config key.

Validation for S0: LSP clean. `pnpm -r run build` passes.

### S1 — Add the pure detection module (agent: coder)

Dependencies: S0.

File: `drone-agent/src/runtime/slash-command-detection.ts` (new).

Work: export two pure functions. Both take the registered commands as input, so
they are testable without the engine.

```ts
import type { DroneSlashCommand } from 'drone-core';

/** Map registered commands to their bare names (no leading slash). */
export function commandNames(commands: DroneSlashCommand[]): string[] {
  return commands.map(c => c.command.slice(1));
}

/**
 * Return the matched command when `line` is subcommand-shaped, else undefined.
 * See ADR 335 D2. Caller must pass a line with no leading slash.
 */
export function matchSubcommandShapedLine(
  line: string,
  commands: DroneSlashCommand[]
): DroneSlashCommand | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith('/')) return undefined;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const name = tokens[0];
  const cmd = commands.find(c => c.command === `/${name}`);
  if (!cmd) return undefined;
  const subs = cmd.subcommands;
  if (!subs || subs.length === 0) return undefined;
  if (tokens.length === 1) return cmd;
  return subs.includes(tokens[1]) ? cmd : undefined;
}

/**
 * Return the matching command name when the turn's first word is a command
 * name (broad gate, ADR 335 D5), else undefined.
 */
export function matchFirstTokenCommand(
  text: string,
  commands: DroneSlashCommand[]
): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const name = trimmed.split(/\s+/)[0];
  return commands.some(c => c.command === `/${name}`) ? name : undefined;
}

/** Build the one-shot reminder text (ADR 335 D5). */
export function buildMissedCommandReminder(
  name: string,
  commands: DroneSlashCommand[]
): string {
  const list = commandNames(commands).join(', ');
  return [
    '# Possible missed slash command',
    '',
    `The user's last message starts with the word "${name}". "${name}" is a slash command that the user types in the app, not a tool that you call. The user can have forgotten the leading "/".`,
    '',
    'If it is not clear that the user wants ordinary prose, ask the user to send the message again with a leading "/". Do not look for a tool with that name.',
    '',
    `Slash commands in this session: ${list}.`,
  ].join('\n');
}
```

Validation for S1: unit tests in `test/slash-command-detection.test.ts` cover
every row of the S4 vector table, plus `matchFirstTokenCommand` and
`buildMissedCommandReminder`.

### S2 — Add the pure selection helper (agent: coder)

Dependencies: none.

File: `drone-agent/src/tui/choice-nav.ts` (new).

Work:

```ts
/**
 * Move a picker selection. `current` is null when nothing is selected.
 * From null: 'up' selects the first item, 'down' selects the last item.
 * Otherwise the index wraps. Return the new index (never null).
 */
export function moveSelection(
  current: number | null,
  dir: 'up' | 'down',
  count: number
): number {
  if (count <= 0) return 0;
  if (current === null) return dir === 'up' ? 0 : count - 1;
  return dir === 'up' ? (current - 1 + count) % count : (current + 1) % count;
}
```

Validation for S2: unit tests in `test/choice-nav.test.ts`. Cover: null+up -> 0;
null+down -> count-1; wrap at both ends; count 0 -> 0.

### S3 — Extract the shared `ChoicePicker` component (agent: coder)

Dependencies: none.

File: `drone-agent/src/tui/components/ChoicePicker.tsx` (new). Refactor
`drone-agent/src/tui/components/ElicitationPrompt.tsx`.

Work:

1. Create `ChoicePicker`. It is presentational only.

```tsx
import type React from 'react';
import { Box, Text } from 'ink';
import { ColorTag, type DroneColorScheme } from '../theme.js';

export type ChoicePickerItem = { value: string; label: string };

export function ChoicePicker({
  items,
  selectedIndex,
  scheme,
  footer,
}: {
  items: ChoicePickerItem[];
  selectedIndex: number | null;
  scheme: DroneColorScheme;
  footer?: string;
}): React.JSX.Element {
  return (
    <Box flexDirection="column">
      {items.map((item, idx) => {
        const marker = idx === selectedIndex ? '▶' : ' ';
        return (
          <Text key={item.value}>
            <ColorTag color={scheme.userInput}>
              {`  ${marker} ${idx + 1}. ${item.label}`}
            </ColorTag>
          </Text>
        );
      })}
      <Text dimColor>
        {footer ?? '↑/↓ to move, Enter to confirm, 1-9 to jump, Esc to cancel'}
      </Text>
    </Box>
  );
}
```

2. In `ElicitationPrompt.tsx`, replace the inline closed-set rendering with
   `<ChoicePicker items={(question.choices ?? []).map(c => ({ value: c.value,
label: c.label }))} selectedIndex={pickerIndex} scheme={scheme} />`. Keep
   the `(default)` suffix behavior if the component needs it: pass the default
   value through and let `ChoicePicker` append ` (default)`. (Keep the existing
   visible text identical.)

Validation for S3: the existing elicitation TUI tests still pass. No behavior
change.

### S4 — Add the interceptor hook (agent: coder)

Dependencies: S1, S2.

File: `drone-agent/src/tui/hooks/useSlashIntercept.ts` (new).

Work: hold `{ pending: { originalLine: string; command: DroneSlashCommand } |
null }`, a nullable `selection: number | null`, and the actions `open(line)`,
`move(dir)`, `commit(index)`, `cancel()`. The hook is a state holder. The App
owns the key handling and the effects (dispatch, send, restore).

Validation for S4: type-check only (the hook has no logic beyond state).

### S5 — Add the interceptor component (agent: coder)

Dependencies: S3.

File: `drone-agent/src/tui/components/SlashCommandInterceptPrompt.tsx` (new).

Work: render a bordered box with the prompt text and a `ChoicePicker`. Items:

```ts
const items = [
  { value: 'run', label: `Run /${name}${rest}` },
  { value: 'send', label: 'Send as message' },
  { value: 'cancel', label: 'Cancel' },
];
```

The footer is `↑/↓ to choose · Enter to confirm · Esc to edit`.

Validation for S5: type-check only.

### S6 — Wire the interceptor into the TUI (agent: coder)

Dependencies: S4, S5, S1.

Files:

- `drone-agent/src/tui/types.ts`
- `drone-agent/src/tui/app.tsx`

Work:

1. `types.ts`: extend `DroneTuiOptions['conversation']` and the
   `DroneSlashCommandContext` engine slice if needed so the App can (a) get the
   registered commands and (b) dispatch a command. `getSlashCommands` and
   `dispatchSlashCommand` are already present.

2. `app.tsx`: add the hook from S4. In `runSlashCommand` (idle path), before
   the send:

```ts
if (trimmed.startsWith('/')) {
  /* existing slash handling */
} else {
  const cmd = matchSubcommandShapedLine(
    trimmed,
    opts.engine.getSlashCommands()
  );
  if (cmd) {
    intercept.open(trimmed);
    return; // do not send; the picker drives the outcome
  }
  // existing prose send
}
```

3. Add the key handling for the picker in `useInput`, ABOVE the completion
   menu branch and BELOW the elicitation branch. Use `moveSelection` for `↑`/`↓`
   and the number keys. On Enter, if `selection === null` do nothing.

4. On commit `run`: call `opts.engine.dispatchSlashCommand('/' + originalLine,
buildSlashDispatchCtx())`. On commit `send`: call
   `opts.conversation.sendUserMessage(originalLine, undefined, undefined,
{ skipCommandHint: true })`. On commit `cancel`: restore.

5. On cancel, restore the text: `setInput(originalLine)` and
   `setCursorOffset(originalLine.length)`.

6. Disable the input line while the picker is open, in the same way the
   elicitation prompt does (`disabled={activeQuestion !== null || intercept.open}`).

7. Render `<SlashCommandInterceptPrompt ... />` next to the completion menu.

Validation for S6: TUI tests in `test/slash-intercept.test.tsx` (S10).

### S7 — Add the reminder and the suppression flag (agent: coder)

Dependencies: S0, S1.

Files:

- `drone-agent/src/runtime/conversation-service.ts`
- synthetic senders: `drone-agent/src/plugins/macros/index.ts`,
  `drone-agent/src/runtime/ephemeral-conversation.ts`

Work:

1. Extend the `sendUserMessage` signature in the conversation service (and its
   type) with the optional 4th argument:

```ts
sendUserMessage: (
  prompt: string,
  onEvent?: ConversationEventHandler,
  images?: DroneImageContent[],
  options?: { skipCommandHint?: boolean }
) => Promise<string>;
```

Thread `options` to the text-append funnel.

2. At the funnel (right after `expandAndAppend` in `sendUserMessage`), add the
   gate:

```ts
if (
  !options?.skipCommandHint &&
  config.session.announceSlashCommandHints !== false
) {
  const commands = engine.getSlashCommands();
  const name = matchFirstTokenCommand(prompt, commands);
  if (name)
    engine.queueSystemReminder(buildMissedCommandReminder(name, commands));
}
```

Note: `engine` is `DronePluginEngine` (`conversation-service.ts:149`), so
`engine.queueSystemReminder` and `engine.getSlashCommands` are available
directly. The reminder drains into the same request (drain site
`conversation-service.ts:1185`).

3. Synthetic senders pass `{ skipCommandHint: true }`:
   - `macros/index.ts` chat-prompt step send.
   - `ephemeral-conversation.ts` `ctx.agent` send.

   Workflow kick messages are already wrapped in an envelope by the runner, so
   their first token is not a command. No change is needed there.

Validation for S7: unit tests in
`test/conversation-service-slash-hint.test.ts`. Prove the reminder is queued for
a bare-command turn, is NOT queued with `skipCommandHint: true`, is NOT queued
when `announceSlashCommandHints: false`, and is NOT queued for ordinary prose.

### S8 — Declare `subcommands` on the 13 commands (agent: coder)

Dependencies: S0.

Files and values (set `subcommands` on each `registerSlashCommand` object):

| file                                  | command          | subcommands                                         |
| ------------------------------------- | ---------------- | --------------------------------------------------- |
| `runtime/builtin-commands.ts`         | `/tool`          | `['mount', 'unmount']`                              |
| `runtime/builtin-commands.ts`         | `/debug`         | `['enable', 'disable']`                             |
| `plugins/checkpoint/index.ts`         | `/checkpoint`    | `['create', 'restore', 'delete', 'rename', 'list']` |
| `plugins/todo/index.ts`               | `/todo`          | `['show', 'add', 'clear']`                          |
| `plugins/focus.ts`                    | `/focus`         | `['show', 'set', 'clear']`                          |
| `plugins/skills/index.ts`             | `/skills`        | `['list', 'recall', 'reload', 'create']`            |
| `plugins/persona/index.ts`            | `/persona`       | `['list', 'current', 'select', 'create']`           |
| `plugins/macros/index.ts`             | `/macro`         | `['list', 'reload', 'show', 'providers']`           |
| `plugins/mcp/slash-command.ts`        | `/mcp`           | `['list', 'status', 'login', 'logout']`             |
| `plugins/compaction/index.ts`         | `/compact`       | `['show', 'drop']`                                  |
| `plugins/swarm/session-command.ts`    | `/swarm-session` | `['list', 'import']`                                |
| `plugins/swarm/slash-swarm-memory.ts` | `/swarm-memory`  | `['status', 'refresh', 'session-scope']`            |

Do NOT change the handler bodies or the `busyBehavior` predicates. ADR 335
tracks the duplication.

Dynamic macro commands register one command per `.macro` file. Do not add
`subcommands` to them (macro arguments are declared per-macro).

Validation for S8: for each command, a test asserts `cmd.subcommands` equals the
declared list (extend the existing per-plugin command tests).

### S9 — Add `docs/agents/slash-commands.md` text (agent: coder)

Dependencies: S2, S6, S7.

Work: add one section that describes the interceptor (the gate, the three
choices, the no-default rule, the Esc-restore) and the reminder (the broad gate,
the config key, the suppression flag).

Validation for S9: prose only.

### S10 — Tests (agent: tester)

Dependencies: S1, S2, S6, S7, S8.

Files: `test/slash-command-detection.test.ts`, `test/choice-nav.test.ts`,
`test/slash-intercept.test.tsx`, `test/conversation-service-slash-hint.test.ts`,
plus per-command `subcommands` assertions.

Work: write the tests. The TUI test must use `ink-testing-library` and the
existing `test/tui-harness.tsx`. Use a poll helper (`waitUntilFrame`) and NOT a
fixed-tick delay.

Required coverage:

- Every row of the S4 line vector table.
- `moveSelection`: null+up, null+down, wrap, count 0.
- The picker: opening on a subcommand-shaped line, Enter inert with no
  selection, `↑` selects the first item, `↓` selects the last item, `1` commits,
  Esc restores the input line.
- The reminder: queued, suppressed, disabled by config, absent for prose.

Validation for S10: `pnpm --filter drone-agent test` passes.

### S11 — Update the ADR index (agent: coder)

Dependencies: none.

File: `docs/adr/index.md`.

Work: add the 335 row to the table.

Validation for S11: the row is present.

### S12 — Check the work against the validation criteria (agent: reviewer)

Dependencies: all steps.

Work: run every item in the Validation Criteria section below. For each
behavioral test, confirm the test fails if the change is reverted.

---

## 7. Validation criteria

Run all of these. All must pass.

1. **LSP diagnostics clean** on every changed file.
2. `pnpm run lint` passes with zero errors (run it last; prettier reformats).
3. `pnpm -r run build` passes with zero errors.
4. `pnpm run typecheck` passes.
5. `npx tsc -p tsconfig.test.json` passes (the root typecheck does not cover
   test files).
6. `pnpm run test` (the fast suite) passes.
7. `pnpm --filter drone-agent test` passes.
8. **Behavioral proof — interceptor.** With a mock engine, submit
   `checkpoint create foo` in the TUI. Assert the picker opens and the model
   receives NO turn. Revert the gate; assert the test fails.
9. **Behavioral proof — no default.** Open the picker. Press Enter with nothing
   selected. Assert no dispatch and no send.
10. **Behavioral proof — Esc restore.** Open the picker. Press Esc. Assert the
    input line holds `checkpoint create foo` again.
11. **Behavioral proof — reminder.** Submit `help me understand` (prose, no
    interceptor). Assert exactly one system reminder is queued, and that it
    drains into the trailing user `<system-reminder>` message of the same
    request.
12. **Behavioral proof — suppression.** Submit through the interceptor's
    "Send as message" branch. Assert NO reminder is queued for that turn.
13. **Behavioral proof — config.** With `announceSlashCommandHints: false`,
    assert no reminder is queued.
14. **Behavioral proof — false positives.** Assert `clear the cache` and
    `help me understand` are NOT intercepted, and `checkpoint` alone IS
    intercepted.
15. The project memory files are committed with the change (project memory,
    insights).

## 8. Risks and notes

- The `subcommands` field duplicates the handler's branch set. This is a known
  smell. ADR 335 tracks the fix. Do not fix it in this plan.
- The reminder fires on genuine prose that starts with a command word
  (`help me`, `context matters`). The config key is the release valve. The
  interceptor's "Send as message" choice suppresses the reminder for that turn.
- The interceptor is TUI-only and idle-only. This is deliberate. The reminder
  covers the other hosts and the busy path.

## 9. Completion summary (2026-12-24)

Status: DONE. All steps S0-S12 executed. All 15 validation criteria pass.

S0-S6: `DroneSlashCommand.subcommands` and `session.announceSlashCommandHints`
added to drone-core. New `runtime/slash-command-detection.ts` (pure gate +
reminder helpers) and `tui/choice-nav.ts` (pure `moveSelection`). New
presentational `ChoicePicker` extracted; `ElicitationPrompt` reuses it (its
visible text is unchanged, including the `(default)` suffix). New
`useSlashIntercept` hook and `SlashCommandInterceptPrompt` component. The App
intercepts a subcommand-shaped bare line on the idle path, before the send.

S7: `sendUserMessage` gained the optional 4th `options` argument; the reminder
gate sits right after `expandAndAppend`. The workflow `conversation` type in
drone-core (plugin-system.ts) also gained the argument, so the macros synthetic
sender and the ephemeral-conversation sender type-check. Macro chat steps and
`ctx.agent` pass `skipCommandHint: true`.

S8: `subcommands` declared on 12 commands (built-ins `/tool` `/debug` plus 10
plugin commands). The plan said 13; the table lists 12 distinct commands and
the swarm plugin registers `/swarm-session` and `/swarm-memory` from two
functions. Dynamic macro commands were correctly left alone.

S9: `docs/agents/slash-commands.md` gained the "Missed-slash handling (ADR 335)"
section. S11: the ADR index already carried the 335 row (written in the planning
session).

S10: five new test files. 48 tests. `slash-command-detection.test.ts` covers
every vector-table row; `choice-nav.test.ts` the nav helper;
`slash-intercept.test.tsx` the TUI picker (open, Enter-inert, up/down snap,
number commit, Esc restore, prose pass-through, suppression);
`conversation-service-slash-hint.test.ts` the reminder (queued, drained into the
trailing `<system-reminder>`, suppressed, config-off, absent for prose);
`subcommands-declaration.test.ts` asserts each command's declared list. The TUI
harness gained a `slashCommands` override.

Verification: LSP clean; `pnpm run lint` clean; `pnpm -r run build` clean;
`pnpm run typecheck` clean; `npx tsc -p tsconfig.test.json` clean;
`pnpm run test` 5491 passed / 0 failed. Behavioral revert-proofs: neutering
`matchSubcommandShapedLine` fails 13 tests; neutering the reminder gate fails 2.
Both files were restored and re-verified.

Assumption corrected: the reminder queue is drained during the request build, so
a test cannot assert on `drainAll()` after `sendUserMessage` — it must record
queue CALLS. Noted as an insight.