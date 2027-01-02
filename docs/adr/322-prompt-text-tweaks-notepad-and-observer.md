---
tags:
  [decision, prompt-fragments, notepad, drone-gateway, observer, passive, adr]
related:
  [
    decisions/126-prompt-fragment-improvements.md,
    decisions/250-gateway-surface-modes.md,
    decisions/233-gateway-chat-tagging-batching-optout.md,
    modules/drone-agent-plugins.md,
  ]
---

# 322: Prompt-text tweaks — notepad ownership and observer room chatter

**Status**: Implemented (2026-12-14) · **Branch**: `rc/beta-1` · **Plan**: project-memory `plan-system-prompt-text-tweaks`

**Summary**: Two prompt-text changes. (1) The notepad fragment and the `notepad__manage` tool description now say the notepad belongs to the agent and that the agent may clear or remove information that is no longer relevant. (2) The gateway's `OBSERVER_INSTRUCTION` now tells a silent observer to let unaddressed room chatter pass, not to carry out an unassigned task, and to spend the turn on its persona-brief task instead. No behavior, type, or interface changes.

## Context

The notepad is the agent's own session scratchpad, but nothing in the prompt said so, and nothing said the agent was free to prune it. An agent that treats the notepad as append-only accumulates stale text that competes for attention with the live task.

The gateway `OBSERVER_INSTRUCTION` (`chat-format.ts`) is delivered to a silent observation round — an `observer` turn, and a `passive` conversation's ordinary catch-up ([250](250-gateway-surface-modes.md)). The old text told the observer not to reply in chat and to record what it hears. It did not say what to do about room chatter that is not addressed to the observer, so an observer agent could try to act on work that other people are doing.

## Decision

**D1 — The notepad fragment states ownership and grants pruning.** The `notepad-static` header fragment and the `notepad__manage` tool description both say the notepad belongs to the agent and that it may clear or remove information that is no longer relevant. Both use the same phrasing ("belongs to you", "no longer relevant") so there is one wording to reason about. The dynamic `notepad-current` footer fragment is unchanged.

New `notepad-static` text:

```
# Session Notepad

This notepad belongs to you. Use the `notepad__*` tools to maintain compact working memory for the current session. It is useful for temporary constraints, intermediate facts, and open tasks that should remain visible while working through a complex problem. You may clear or remove information that is no longer relevant.
```

**D2 — The observer instruction covers unaddressed chatter.** `OBSERVER_INSTRUCTION` gains three clauses: most chatter is not addressed to the observer and needs no action ("let it pass"); an unassigned task must not be carried out, though noting that it was requested is fine; and the observer should spend the turn on any core task in its persona brief. `composeSystemReminder` selection is unchanged — the constant still covers observer turns and a passive conversation's ordinary catch-up; `MENTION_INSTRUCTION` and `ROOM_INSTRUCTION` are untouched.

New `OBSERVER_INSTRUCTION` text:

```
You are observing this conversation as a silent notetaker. Other people are talking to
each other, and most of what they say is not addressed to you. Do NOT reply in chat.
When a message is not directed at you, you do not need to act on it — let it pass. Use
your tools to record anything genuinely worth remembering (notes, memories, wiki pages,
todos); anything you would say is for your own records only. Specifically, unless a task
or instruction is specifically assigned to you, do not carry it out, though making a note
that it was requested is fine. In any case, use this opportunity to focus on any core task
in your persona brief (if available), instead.
```

## Alternatives considered

- **A passive-only instruction separate from `OBSERVER_INSTRUCTION`.** Rejected: observer and a passive conversation's ordinary round are the same "silent watcher" situation, and one instruction keeps the two modes coherent.
- **Putting the pruning language only in the prompt fragment, not the tool description.** Rejected: the tool description is where the model looks immediately before it decides to `clear`, so the guidance belongs in both.

## Consequences

- The agent prunes its notepad with less hesitation, and an observer agent leaves other people's tasks alone while it works its own persona brief.
- Files changed: `drone-agent/src/plugins/notepad.ts` (fragment + tool description), `drone-gateway/src/chat-format.ts` (`OBSERVER_INSTRUCTION`), and their tests (`drone-agent/test/notepad.test.ts`, `drone-gateway/test/chat-format.test.ts`).
- Living docs updated: `drone-gateway/CONTEXT.md` (**Observation Instruction**), wiki `concepts/notepad.md`. Historical ADRs [126](126-prompt-fragment-improvements.md) and [250](250-gateway-surface-modes.md) are records and are unchanged.
