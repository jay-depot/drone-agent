---
tags:
  [
    decision,
    slash-command,
    tui,
    input,
    prompt-fragment,
    system-reminder,
    config,
    adr,
  ]
related:
  [
    decisions/015-unified-slash-commands.md,
    decisions/040-message-queue-cancel.md,
    decisions/247-checkpoint-plugin.md,
    decisions/287-system-reminder-instruction-and-user-role-envelope.md,
    concepts/reference-expansion.md,
    modules/drone-agent.md,
    modules/drone-agent-tui.md,
  ]
---

# 335: Bare-command interception and missed-slash reminders

**Status**: Accepted (design) — 2026-12-24 · **Plan**: project-memory
`plan-bare-command-interception-and-slash-hints` · **ADR number**: 335 (next
after 334)

**Summary**: A user can forget the leading `/` and type `checkpoint create foo`.
The line has no slash, so the agent sends it to the model as prose.
`checkpoint` is a slash command, not a tool. The model then hunts for a tool
with that name for several turns, and it pollutes the session. Two mechanisms
fix this. (1) A TUI **interceptor**: a bare line that is _subcommand-shaped_
opens a confirm picker instead of being sent. (2) A wide, reactive, **one-shot
system reminder**: when a user turn looks like a forgotten slash command, the
tool queues one advisory reminder for that same request.

## Context

`drone-agent` has two input channels. A line with a leading `/` goes to the
command registry (`resolveSlashCommand`, `plugin-engine.ts`). Any other line
goes to the model as prose. The boundary is a raw `startsWith('/')` test in
three hosts (TUI `app.tsx`, readline `interactive.ts`, and the remote path
`conversation-service.ts`).

An unmatched slash line is safe. It prints `Unknown command: … Type /help for
available commands.` and never reaches the model (ADR
[015](015-unified-slash-commands.md)). A bare command name is not safe: it
reaches the model as prose.

Complicating facts, all verified in the code:

- `resolveSlashCommand` matches by the **command token only**, not the
  arguments. `/help me understand` resolves to `/help`. So "does the line start
  with a slash command" does not separate a command from prose.
- No command-suggestion ("did you mean") logic exists. Only prefix Tab
  completion exists, and it needs a leading `/` to open
  (`tui/completion.ts`).
- About 27 commands are registered. Several are common English sentence
  starters: `help`, `clear`, `context`, `model`, `debug`, `exec`, `tool`,
  `focus`, `exit`, `quit`. So a bare first-token match is ambiguous by itself.

## Decision

### D1 — Two mechanisms, two gates

The design uses two mechanisms with **different** precision.

| Mechanism                    | Gate                                       | Hosts                       | Effect                                 |
| ---------------------------- | ------------------------------------------ | --------------------------- | -------------------------------------- |
| Interceptor (confirm picker) | **Precise**: subcommand-shaped             | TUI, idle only              | Blocks the send until the user decides |
| Advisory reminder (one-shot) | **Broad**: any command name as first token | All hosts (the send funnel) | Advises the model; never blocks        |

The interceptor must be precise, because it blocks. The reminder may be broad,
because it only advises. A false reminder costs one "should I check with the
user first?" turn, which is acceptable.

### D2 — Interceptor gate: subcommand-shaped bare lines

The interceptor fires only when **all** of these are true:

1. The line has no leading `/`.
2. The first whitespace token equals a registered command name (without the
   slash).
3. That command declares literal subcommands (a new `subcommands?` field), and
   **either** the line is the bare name alone, **or** the second token is one of
   the declared subcommands.

Consequences:

- `checkpoint create foo` intercepts (`create` is a declared subcommand).
- `checkpoint` alone intercepts (the command declares subcommands).
- `clear the cache` passes as prose (`/clear` declares no subcommands).
- `help me understand` passes as prose (`/help` declares no subcommands).
- `todo frobnicate` passes as prose (`frobnicate` is not declared).

Known limit: commands that take a **freeform** first argument (`/model <id>`,
`/exec <cmd>`, `/steer <msg>`, `/btw <q>`) are not intercepted in v1. The
advisory reminder (D5) covers them.

### D3 — Interceptor behavior: a confirm with no default

On a match, the interceptor shows a confirm picker. It does **not** auto-run,
and it does not send.

Three choices, in order: `Run /checkpoint create foo`, `Send as message`,
`Cancel`.

The picker has **no default selection**. Enter is inert until the user picks.
`↑` with nothing selected selects the first item. `↓` with nothing selected
selects the last item. After a selection, the arrows wrap normally. The number
keys `1`-`9` jump to an item and commit it. This rule means a stray Enter can
never run a destructive subcommand such as `/checkpoint restore`.

`Esc` cancels and **restores the text to the input line**, with the caret at
the end, so the user can prepend the `/` and press Enter. The message is never
lost.

The "Send as message" choice sends the text as prose. It also suppresses the
advisory reminder for that turn (D5), because the user has already decided.

### D4 — UI shape: one shared picker primitive

A new presentational component `ChoicePicker` renders a numbered list. Its
`selectedIndex` is `number | null`; `null` means no item is highlighted.

`ElicitationPrompt` (the workflow question UI) reuses `ChoicePicker`. Its own
`pickerIndex` stays a non-null `number`, so its invariant — "the default and
the initial highlight must agree" (`useElicitation.ts`) — is not touched.

The interceptor has its own small hook and component, a sibling of
`CompletionMenu`. The interceptor is **not** a question. It does not call
`engine.setElicitation` and does not use `useElicitation`.

A pure helper `moveSelection(current: number | null, dir, count)` holds the
navigation rule, so it is unit-testable without React.

### D5 — Advisory reminder: one-shot, wide, reactive

No static command list is added to the prompt. Instead, at the text-append
funnel in the conversation service, when a user turn's first token matches a
registered command name, the service queues **one** system reminder on the
existing one-shot queue (`engine.queueSystemReminder`).

Properties:

- The reminder drains once into the trailing `<system-reminder>` envelope of
  the **same** request as the user message (ADR
  [287](287-system-reminder-instruction-and-user-role-envelope.md)). So the
  model sees the stray line and the hint together, and it recovers on the first
  turn.
- It never enters session history. It is non-persisted.
- It is reactive: zero cost when no turn looks like a command.

### D6 — Suppression of the reminder

The reminder gate defaults to **on**. Synthetic turns and adjudicated turns
suppress it:

- If the interceptor fired and the user chose "Send as message", the send
  carries `skipCommandHint: true`.
- Synthetic senders carry `skipCommandHint: true`: macro chat-prompt steps,
  `ctx.agent` prompts, and workflow kick messages.

The send path gains an optional 4th argument:
`sendUserMessage(prompt, onEvent?, images?, options?: { skipCommandHint?: boolean })`.

### D7 — Config: one toggle, reminder only

A new config key `config.session.announceSlashCommandHints` (default `true`)
gates the advisory reminder. It mirrors
`config.session.announceToolRemovals`. The interceptor has **no** toggle: it is
a safety affordance that never loses the message.

### D8 — Scope: TUI, idle only

The interceptor runs in the TUI, when the LLM is idle. When the LLM is busy, a
bare command queues as ordinary text, and the reminder covers it. The readline
host and the remote/gateway path keep today's behavior. The wide reminder
covers them.

## Alternatives considered

- **Auto-run a bare command name.** Rejected. A bare word is ambiguous
  (`clear the cache`, `help me`). Auto-run would fire destructive commands by
  accident.
- **Intercept any first-token match (no subcommand requirement).** Rejected.
  It intercepts genuine prose and needs a default. The subcommand gate removes
  the destructive built-ins from the picker entirely.
- **A default selection of "run as command".** Rejected. A stray Enter would
  run `/checkpoint restore`. The no-default rule is safer and costs one arrow
  key.
- **A static command list in a prompt fragment.** Rejected. It spends context
  every round. The one-shot reminder is cheaper and better targeted.
- **Reuse `ElicitationPrompt` directly.** Deferred. It needs a nullable
  `pickerIndex` in the shared `useElicitation` hook, which changes the
  elicitation contract and the readline host. See Future work.
- **Fuzzy matching for a mistyped name (`chekpoint`).** Deferred. The reported
  case has a correct name and a missing slash. See Future work.

## Consequences

- `DroneSlashCommand` gains an optional `subcommands?: string[]` field. About
  13 commands declare it. The handler bodies and the `busyBehavior` predicates
  are **unchanged** in v1. So the subcommand set is now written in up to three
  places per command. This is a known duplication. See Future work.
- `drone-agent/src/runtime/slash-command-detection.ts` (new) holds the pure
  detection helpers. Both the interceptor and the reminder use them.
- `docs/agents/slash-commands.md` describes the interceptor and the reminder.
- The reminder respects the existing one-shot queue limit
  (`MAX_SYSTEM_REMINDERS = 8`). It queues at most one entry per user turn.

## Future work (0.2.x)

- **The `subcommands` field becomes the single source.** Make the handler
  dispatch and the `busyBehavior` predicate read from the field, so the rule is
  written once.
- **A nullable selection in the elicitation contract.** Add
  `noDefaultSelection` to `DroneElicitationQuestion`, and make `pickerIndex`
  nullable in `useElicitation`. Then `ElicitationPrompt` renders the interceptor
  case directly and the separate interceptor component is deleted.
- **Readline host conformance.** `interactive.ts` bypasses
  `classifySlashCommand` (ADR [215] conformance gap). Fix it in the same lane.
- **Fuzzy typo matching.** Reuse `shared/patch-applier/levenshtein.ts` to
  suggest a command for a near-miss name.
- **A remote/gateway hint.** The remote path cannot show a confirm. Consider a
  logged notice, or a hint in the coordinator web chat box.
