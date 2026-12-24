# Slash Commands

All slash commands (built-in and plugin-registered) are dispatched through the
engine's unified registry. Built-in commands (`/exit`, `/quit`, `/help`,
`/clear`, `/plugins`, `/tools`, `/systemprompt`, `/tool`, `/exec`) have lower
precedence than plugin commands, allowing plugins to override them.
Unrecognized slash commands display an error instead of being sent to the LLM.

## `/steer` and `/btw`

Two built-in commands round out the deferred-input story, both `busyBehavior:
true` so they run immediately even mid-turn:

- **`/steer <message>`** injects `<message>` as a user turn into the _currently
  in-flight_ round — the opt-in restoration of ADR 040's mid-round absorption
  that ADR 215 removed for plain text. It does not go through the queue: the
  message is held in a dedicated `steeringMessages` buffer and absorbed at the
  next tool-loop boundary (after the soft-cancel check), so the model sees it on
  its very next call. Absorbing a steer resets the degeneracy guards
  (empty/reasoning-only/identical-tool-call streaks) but _not_ the tool-call
  iteration count — a steer can break a loop, but cannot extend the depth safety
  limit. When no turn is in flight, `/steer <message>` degrades to a normal
  round (with the usual `onBeforePrompt`/`onAfterToolCall` hooks). A steer that
  never reaches a boundary (the round ends first, or is cancelled) is discarded
  with a `[steering: discarded late steering message: "..."]` notice; a
  successful mid-round injection logs `[steering: <message>]`.
- **`/btw <question>`** asks a **side question about the current context**: it
  re-assembles the current context (header system messages + session turns +
  footer system messages) plus the question, sends it to the LLM **with no
  tools**, displays the answer, and discards the copy. Session history is never
  touched. It surfaces as a single `aside` conversation event (`{ question,
answer }`) — rendered distinctly in the TUI and recorded in the coordinator's
  readable transcript as `[aside Q]`/`[aside A]` lines, but ignored by the
  round-window tracker and wakelock. It runs concurrently with an in-flight turn
  and inherits the active model + reasoning level.

Known caveat (fix later): because `--now` is stripped from the line before
dispatch, a `/steer` or `/btw` message that legitimately contains the standalone
token `--now` has it removed — the same footgun every rest-of-line command
shares.

## Slash commands while the LLM is working

A slash command typed while a turn is in flight is NEVER sent as plain text.
Every entry point (TUI input line, readline loop, remote steering via
`_runtime.submitUserMessage`) routes leading-`/` lines through the engine's
classifier and dispatches or defers them uniformly:

- **`busyBehavior`** — each `DroneSlashCommand` can declare how it behaves when
  the LLM is busy: `true` runs immediately (read-only, instant commands like
  `/help`, `/plugins`, `/context`, `/focus show`), `false`/unset queues the
  command until the current task finishes (mutating commands like `/focus set`,
  `/clear`), and a function receives the parsed `invocation` (`{ subcommand,
flags }`) for subcommand-aware decisions (e.g. `/todo show` immediate, `/todo
add` queued).
- **`--now` escape hatch** — appending `--now` to ANY command overrides queue →
  immediate (including destructive ones like `/clear --now` and `/exec --now`),
  so you can force a queued command to run mid-turn. `--now` is stripped from
  the line before dispatch and never leaks into the handler's args.
- **Queued commands** log a `(deferred — runs when the current task finishes)`
  notice, share one ordered queue with deferred steering text, and drain at the
  next loop boundary (or run as their own full round on normal completion).
  Queued entries are preserved across an Escape-cancel and flushed by `/clear`.

## Missed-slash handling (ADR 335)

A user can forget the leading `/` — for example, typing `checkpoint create foo`
instead of `/checkpoint create foo`. A bare line has no `/`, so the agent sends
it to the model as prose; the model then hunts for a `checkpoint` tool that does
not exist and pollutes the session. Two mechanisms cover this failure (ADR 335).

### TUI interceptor (precise, blocks)

The TUI intercepts a bare line in the idle state when the line is
**subcommand-shaped**:

1. the line has no leading `/`;
2. the first whitespace token is a registered command name; and
3. the line is the bare name alone, OR the second token is one of the command's
   declared `subcommands`.

The declaration is the optional `DroneSlashCommand.subcommands?: string[]`
field. Commands with no positional subcommands (`/help`, `/clear`, `/exec`,
`/exit`, and similar) omit it, so `clear the cache` and `help me understand`
pass through as prose.

When the gate fires, the TUI shows a confirm picker with three choices:
`Run /<line>`, `Send as message`, and `Cancel`. The picker has **no default
selection** — Enter does nothing until the user selects. `↑` from no selection
selects the first item; `↓` from no selection selects the last item; after a
selection, the keys wrap. The number keys `1`–`9` select and commit. `Esc`
cancels and **restores the text to the input line**, with the caret at the end,
so the user can prepend `/`. The interceptor never loses the message.

### Missed-slash reminder (broad, advises)

The reminder is a one-shot, broad, reactive advisory. The conversation service
queues it at the text-append funnel (the single chokepoint every host shares:
the TUI, readline, remote, JSON, and drain paths). The gate is the first
whitespace token of the turn alone: if that token is a registered command name,
the service queues ONE reminder via `engine.queueSystemReminder`. The gate does
not look at the second token — that is the broad property.

The reminder tells the model the message can be a slash command, names the
matched word, and lists the session's commands. The model then asks the user to
re-send with a leading `/` rather than looking for a tool of that name.

- **Config key** — `session.announceSlashCommandHints` (default `true`) gates
  the reminder. Set it to `false` to silence the reminder. The interceptor has
  no toggle — it is always on.
- **Suppression flag** — `sendUserMessage` takes an optional fourth argument
  `options?: { skipCommandHint?: boolean }`. The interceptor's `Send as message`
  branch and all synthetic senders (macro chat steps, workflow/ephemeral agent
  steps) pass `skipCommandHint: true`, so the user's own adjudication is not
  second-guessed and agent instructions do not trigger a spurious reminder.
