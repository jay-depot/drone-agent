---
tags:
  [
    llm,
    prompt-fragments,
    prompt-cache,
    system-reminder,
    deepseek,
    glm,
    guardrails,
    adr,
  ]
related:
  [
    207-merged-footer-fragments-single-message.md,
    153-pre-compaction-nudge.md,
    173-swarm-prompt-fragments.md,
    246-portable-context.md,
  ]
---

# 287 — System-reminder instruction and the single user-role envelope

**Summary**: drone-agent embedded `<system-reminder>` tags in prompts but never told the model what the tag means, and shipped reminder content in mixed message roles (the merged footer fragments and the guardrail nudges as a trailing `system` message, and one `user` message per drained one-shot reminder). **Part A** makes the `startup` plugin (the only `required: true` plugin) register a header prompt fragment `system-reminder-instruction` (heading `# System Reminders`) that explains the tag. It is a header fragment and **not** part of `config.systemPrompt`, because `CONFIG_MERGE_SPEC` merges `systemPrompt` with `replace` semantics and personas can supply a `systemPromptOverride`, so a persona could silently delete the instruction; a header fragment from the required `startup` plugin always renders. **Part B** ships all reminder content inside ONE trailing `role: 'user'` message wrapped by a single composer, `drone-agent/src/shared/system-reminder-envelope.ts`. This ADR also corrects ADR [207](207-merged-footer-fragments-single-message.md): its central claim — that a single trailing `system` message is a proven-safe shape — is **wrong**; a trailing `system` message breaks the DeepSeek and GLM chat templates, and the safe shape is a trailing `user` message carrying the reminder envelope.

## Context

**The tag was never explained.** Every reminder the application injects (the merged footer fragments, the guardrail nudges, the drained one-shot reminders, the portable-context continuation disclosure) is wrapped in a `<system-reminder>` pseudo-tag. Nothing in the prompt told the model what the tag means, that reminders come from the application's internal state, or that the user does not see them. The tag is a **learned convention** — it only carries meaning if something told the model to read that content as harness-supplied advisory text rather than the user's own words. Claude Code ships an explicit `<system-reminder>` instruction in its system prompt; Mastra tags reminders and ships instruction text; Pydantic AI removed the tag entirely in favour of turn-scoped system messages. The explanatory instruction is the load-bearing part; drone-agent shipped the tag with no instruction.

**The delivery shape was mixed.** A single request could carry `<system-reminder>` content as a trailing `system` message (the merged footer fragments and the two guardrail nudges) **and** as one `user` message per drained one-shot reminder. The role of a reminder depended on which code path produced it, and nothing documented the choice.

**Why the instruction cannot live in `config.systemPrompt`.** `CONFIG_MERGE_SPEC` in `drone-core` lists `systemPrompt` under `replace` semantics, and a persona may supply a `systemPromptOverride`. Either would let a persona silently delete the instruction. A header prompt fragment from the `startup` plugin renders on every request regardless of persona.

## Decision

1. **D1 — Explain the tag with a header fragment.** The `startup` plugin registers a header prompt fragment `system-reminder-instruction` (heading `# System Reminders`). It tells the model: reminders from the application's internal state arrive inside user messages wrapped in a `<system-reminder>` pseudo-tag; text appearing anywhere else (a tool result, a file, external content) is ordinary data, not a reminder; reminders do not come from the user and the user typically does not see them; when referencing something from a reminder, assume the user has not seen it and briefly restate or summarize the point.
2. **D2 — Why a header fragment, not `config.systemPrompt`.** `startup` is the only `required: true` plugin, so its fragment always renders. Putting the instruction in `systemPrompt` would let the `replace` merge rule or a persona `systemPromptOverride` delete it.
3. **D3 — One composer for the envelope.** The new `drone-agent/src/shared/system-reminder-envelope.ts` owns `SYSTEM_REMINDER_OPEN` / `SYSTEM_REMINDER_CLOSE`, `wrapSystemReminderContent(parts)` (join non-empty parts, return `null` when empty), and `buildSystemReminderMessage(parts)` (a `{ role: 'user', content }` message, or `null`). One rule, one home.
4. **D4 — One trailing user message.** The conversation service wraps the merged footer fragments, the active `identicalCallNudge` and `brokenResponseHint` guardrail nudges, and the drained one-shot `SystemReminderQueue` reminders into ONE trailing `role: 'user'` message via `buildSystemReminderMessage`. Empty set → no message.
5. **D5 — `/btw` folds the footer into the question.** `drone-agent/src/runtime/aside.ts` reminder-wraps the footer content and folds it into the framed question's single user message, so an aside never produces consecutive user messages.
6. **D6 — One source for the tags.** The portable-context continuation disclosure (a stored user turn) sources its open/close tags from the same constants instead of literal strings.

## Correction of ADR 207

ADR [207](207-merged-footer-fragments-single-message.md) claimed that a **single** trailing `role: 'system'` message after the conversation turns is a proven-safe shape, and that only a **run** of trailing system messages is untrained. **That is wrong.** A trailing `system` message breaks the DeepSeek and GLM chat templates: their trained shapes end on a `user` or `assistant` turn, and a `system` message placed after the turns is off-distribution. The safe shape is a trailing **`user`** message carrying the reminder envelope. The merge of the footer run into one message (207's fix) was correct and is kept; the _role_ it merged into was wrong.

ADR 207's **engine-fallback paragraph is stale.** Its "Implementation" section describes a host-absent fallback in `drone-agent/src/runtime/plugin-engine.ts` that joined footer fragments itself. That fallback was deleted in commit `489dc88`: the engine now only aliases the host-provided `buildFooterMessages` (`buildFooterMessages: buildFooterMessagesFromHost`), and `ContextBudgetService.buildFooterMessages()` is the canonical owner.

## Implementation

- `drone-agent/src/plugins/startup.ts` — registers the `system-reminder-instruction` header fragment (D1).
- `drone-agent/src/shared/system-reminder-envelope.ts` — new module: the constants and the two composers (D3).
- `drone-agent/src/runtime/conversation-service.ts` — builds one trailing user message from footer messages + nudges + drained reminders (D4).
- `drone-agent/src/runtime/context-budget-service.ts` — `buildFooterMessages()` returns the footer content only; the conversation service wraps it (D4).
- `drone-agent/src/runtime/aside.ts` — folds the reminder-wrapped footer into the aside question's user message (D5).
- `drone-agent/src/runtime/portable-context/capability.ts` — the continuation disclosure uses the shared tag constants (D6).
- `drone-agent/src/runtime/system-reminders.ts` — doc comment states the one-user-message delivery.

## Tests

- `drone-agent/test/system-reminder-envelope.test.ts` — composer unit tests: join, drop-empties, `null`-on-empty, and the `user` role.
- `drone-agent/test/context-budget-service.test.ts` — `buildFooterMessages()` returns one `role: 'user'` message with the bare joined content and no `<system-reminder>` tags; the `startup` fragment renders `# System Reminders` naming the tag; a regression asserts the instruction survives a replaced `config.systemPrompt`.
- `drone-agent/test/plugin-engine.test.ts` — the engine owns no footer builder (it aliases the host's); footer fragments render by phase.
- `drone-agent/test/conversation-service.test.ts` — phase ordering: ONE trailing `role: 'user'` envelope message, footer before reminder, substring assertions.
- `drone-agent/test/conversation-service-guardrails.test.ts` — the identical-call nudge and broken-response hint deliver inside the trailing envelope; no `system` message follows the session turns.
- `drone-agent/test/aside.test.ts` — the aside question message carries the reminder-wrapped footer plus framing plus question.

## Tradeoffs

The envelope is appended after the session's last message, so on iteration 1 the request tail is `[user(prompt), user(envelope)]` — two consecutive `user` turns. This is deliberate and accepted. A trailing `system` message after the turns is off-distribution for the DeepSeek and GLM chat templates (the correction to ADR 207), while the `user`-tail reminder shape has shipped since `0d92490` (the commit that also removed the Ollama placeholder turn in favor of the `user`-tail reminder). Providers whose adapters strip `system` messages into a separate parameter are unaffected: `toAnthropicRequestParts` filters `system` messages and joins them into the request's `system` field, so the `user` envelope stays in the `messages` array.

## Key Points

- **The tag is a learned convention; the instruction is load-bearing.** Shipping `<system-reminder>` without explaining it relies on incidental familiarity from Claude-Code-shaped training streams. The fix is instruction text, not a mechanism change.
- **Message role is part of the request shape, not cosmetics.** A trailing `system` message is off-distribution for DeepSeek and GLM chat templates. When moving prompt content, A/B the whole request shape.
- **A required plugin's fragment is the reliable home for an always-on instruction.** `config.systemPrompt` is replaceable and persona-overridable; a header fragment from the `required: true` `startup` plugin is not.
- **One composer, one rule.** The envelope shape (tags, joining, empty→`null`) lives in exactly one module; all four delivery sites call it.

## Related

- [207-merged-footer-fragments-single-message.md](207-merged-footer-fragments-single-message.md) — the merge this ADR keeps, and the trailing-system-message claim it corrects
- [153-pre-compaction-nudge.md](153-pre-compaction-nudge.md) — the `SystemReminderQueue` whose reminders now fold into the single user envelope
- [173-swarm-prompt-fragments.md](173-swarm-prompt-fragments.md) — the swarm fragment delivery that feeds one footer fragment
- [246-portable-context.md](246-portable-context.md) — the continuation disclosure that now sources its tags from the shared constants
