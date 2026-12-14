---
key: plan-system-prompt-text-tweaks
tags:
  - plan
  - prompt-fragments
  - notepad
  - drone-gateway
  - observer
  - beta
created: 2026-12-14T21:01:36.786Z
updated: 2026-12-14T21:17:00.000Z
---

# Plan: System-Prompt Text Tweaks (Notepad ownership + Observer room-chatter guidance)

Status: COMPLETE (2026-12-14). Branch `rc/beta-1`. Two text-only prompt changes. No behavior/type/interface change. See "Completion Summary" at the bottom.

## Summary

1. Notepad: fragment + `notepad__manage` description must say the notepad belongs to the agent and the agent may clear/remove irrelevant info.
2. Gateway: `OBSERVER_INSTRUCTION` must tell a silent observer to let unaddressed room chatter pass, not to carry out an unassigned task, and to spend the turn on its persona-brief task instead.

## Non-goals

- Do not touch `notepad-current` footer, `ROOM_INSTRUCTION`, `MENTION_INSTRUCTION`, `WAKE_INSTRUCTION`.
- Do not change `composeSystemReminder` selection logic.
- Leave historical ADRs 126 and 250 as records.

## Step 1 — notepad static fragment

File: `drone-agent/src/plugins/notepad.ts` (~line 47, `notepad-static` render).
New value:

```
# Session Notepad

This notepad belongs to you. Use the `notepad__*` tools to maintain compact working memory for the current session. It is useful for temporary constraints, intermediate facts, and open tasks that should remain visible while working through a complex problem. You may clear or remove information that is no longer relevant.
```

Must still contain `working memory` and `notepad__` (existing test asserts both).

## Step 2 — notepad tool description

File: same file, `manage` tool description. New value:

```ts
      description:
        'This notepad belongs to you; you may clear or remove information that is no longer relevant. ' +
        'Manage the session notepad. Use action="set" to replace contents, ' +
        'action="append" to add text, action="edit" to apply a unified diff ' +
        'to the current contents, action="clear" to empty it. ' +
        'The notepad is included in the system prompt and persists for the session.',
```

"belongs to you" + "no longer relevant" must appear in both fragment and description.

## Step 3 — gateway OBSERVER_INSTRUCTION

File: `drone-gateway/src/chat-format.ts` (~line 20). Replace whole constant:

```ts
export const OBSERVER_INSTRUCTION =
  'You are observing this conversation as a silent notetaker. Other people are talking to\n' +
  'each other, and most of what they say is not addressed to you. Do NOT reply in chat.\n' +
  'When a message is not directed at you, you do not need to act on it — let it pass. Use\n' +
  'your tools to record anything genuinely worth remembering (notes, memories, wiki pages,\n' +
  'todos); anything you would say is for your own records only. Specifically, unless a task\n' +
  'or instruction is specifically assigned to you, do not carry it out, though making a note\n' +
  'that it was requested is fine. In any case, use this opportunity to focus on any core task\n' +
  'in your persona brief (if available), instead.';
```

## Step 4 — gateway test

File: `drone-gateway/test/chat-format.test.ts`. Add describe block using a whitespace-normalized copy:

```ts
describe('OBSERVER_INSTRUCTION', () => {
  const normalized = OBSERVER_INSTRUCTION.replace(/\s+/g, ' ');
  it('tells the observer that most chatter is not addressed to it', () => {
    expect(normalized).toContain(
      'most of what they say is not addressed to you'
    );
    expect(normalized).toContain('let it pass');
  });
  it('tells the observer not to carry out an unassigned task', () => {
    expect(normalized).toContain(
      'unless a task or instruction is specifically assigned to you, do not carry it out'
    );
    expect(normalized).toContain('making a note that it was requested is fine');
  });
  it('tells the observer to focus on its persona-brief task instead', () => {
    expect(normalized).toContain(
      'focus on any core task in your persona brief (if available)'
    );
  });
});
```

(`composeSystemReminder` tests compare against the constant, so they keep passing.)

## Step 5 — notepad test

File: `drone-agent/test/notepad.test.ts`. Widen the mock tool type in `createMockRegistration`:

```ts
  const tools: DroneToolDefinition[] = [];
  // ...
    registerTool: (tool: DroneToolDefinition) => {
      tools.push(tool);
    },
```

Add test in `describe('notepad manage tool', ...)`:

```ts
it('states that the notepad belongs to the agent and may be pruned', async () => {
  const { manageTool, staticFragment } = await setup();
  const rendered = (await staticFragment!.render()) as string;
  expect(rendered).toContain('belongs to you');
  expect(rendered).toContain('no longer relevant');
  expect(manageTool.description).toContain('belongs to you');
  expect(manageTool.description).toContain('no longer relevant');
});
```

## Step 6 — docs

- `drone-gateway/CONTEXT.md`: update **Observation Instruction** entry (~line 72) with new guidance.
- Wiki `concepts/notepad.md`: update Prompt Fragment paragraph; correct outdated tool table to `notepad__manage` with `action` set|append|edit|clear (ADR 071).
- New `docs/adr/322-prompt-text-tweaks-notepad-and-observer.md` (Status: Implemented (2026-12-14), Branch `rc/beta-1`), with both new texts + files-changed list.
- `docs/adr/index.md`: add ADR 322 row.
- Wiki stub `decisions/322-prompt-text-tweaks-notepad-and-observer.md` pointing at `docs/adr/322-...md` (shape like `decisions/250-gateway-surface-modes.md`).

## Step 7 — VCS

Named branch `rc/beta-1` (not main): commit all changes including memory/insight/wiki. Run `pnpm run lint` before commit; re-read files after lint.

## Dependency order

Steps 1-3 independent. Step 4←3. Step 5←1,2. Step 6 independent. Step 7 last.

## Validation criteria (final gate)

1. LSP clean on the 4 touched files. BASELINE (pre-existing, unrelated, must be unchanged): 5x `DroneSwarmCapability.sendWsFrame` missing in `drone-agent/test/...` mocks + `drone-beacon/test/extension-proxy.test.ts` `.status` on Promise.
2. `pnpm -r run build` + `pnpm run typecheck` pass.
3. `pnpm run lint` passes.
4. `pnpm run test` passes; new tests pass.
5. Discriminating: revert Step 1, 2, 3 individually → matching new test fails.
6. Search source for new text present + old text gone.

## Coder notes

- Read before edit; re-read after lint (prettier reformats).
- Verify each write actually landed (search for new + old text after each edit).
- No fixed-tick waits in tests.

## Completion Summary (2026-12-14, branch `rc/beta-1`)

Status: COMPLETE. All 6 validation criteria pass. Two text-only prompt changes shipped; no behavior/type/interface change.

### What changed

- `drone-agent/src/plugins/notepad.ts`:
  - `notepad-static` header fragment now reads: "# Session Notepad\n\nThis notepad belongs to you. Use the `notepad__*` tools to maintain compact working memory for the current session. It is useful for temporary constraints, intermediate facts, and open tasks that should remain visible while working through a complex problem. You may clear or remove information that is no longer relevant."
  - `notepad__manage` tool description prepends "This notepad belongs to you; you may clear or remove information that is no longer relevant. ".
  - `notepad-current` footer: unchanged.
- `drone-gateway/src/chat-format.ts`: `OBSERVER_INSTRUCTION` replaced with the agreed full text (adds "most of what they say is not addressed to you", "let it pass", "unless a task or instruction is specifically assigned to you, do not carry it out, though making a note that it was requested is fine", and the persona-brief clause). `composeSystemReminder` selection unchanged; `ROOM_INSTRUCTION`/`MENTION_INSTRUCTION` untouched.
- Tests: new `describe('OBSERVER_INSTRUCTION')` block in `drone-gateway/test/chat-format.test.ts` (3 cases, whitespace-normalized); new test in `drone-agent/test/notepad.test.ts` asserting both fragment and tool description carry the ownership + pruning language, plus the mock's tool type widened to `DroneToolDefinition[]` so `description` is readable.
- Docs: `drone-gateway/CONTEXT.md` **Observation Instruction** updated; wiki `concepts/notepad.md` updated (and its stale 3-tool table corrected to the single `notepad__manage` tool, per ADR 071); new `docs/adr/322-prompt-text-tweaks-notepad-and-observer.md` + `docs/adr/index.md` row + wiki stub `decisions/322-...md`.

### Verification results

1. LSP on the 4 touched files: clean. The 7 pre-existing baseline errors (5x `DroneSwarmCapability.sendWsFrame` in `drone-agent/test/...` mocks; 2x `drone-beacon/test/extension-proxy.test.ts` `.status`) are unchanged — proven by reverting the working tree and re-running.
2. `pnpm -r run build` exit 0. `pnpm run typecheck` returns the SAME 7 baseline errors on a reverted HEAD tree — pre-existing, unrelated; out of scope.
3. `pnpm run lint` exit 0.
4. `pnpm run test`: 5235 passed / 10 failed. The 10 failures (`injection-handlers.test.ts` 8, `extension-proxy.test.ts` 2) reproduce identically on reverted HEAD — baseline, not this change. Focused files: 37/37 pass (chat-format 25, notepad 12).
5. Discriminating: reverting Step 1 (fragment) -> notepad test fails; Step 2 (description) -> notepad test fails; Step 3 (`OBSERVER_INSTRUCTION`) -> chat-format test fails. Confirmed.
6. Search: new text present (`belongs to you` x2, `no longer relevant` x2, `let it pass`, `persona brief (if available)`); all old text gone (0 hits).

### Session notes / gotchas

- `pnpm run lint` is `eslint --fix` then `prettier --write .` — it reformats the WHOLE repo. HEAD has 7 pre-existing unformatted files (`drone-beacon/src/ws-server.ts`, `drone-coordinator/src/beacon-ws.ts`, `drone-gateway/src/engine.ts`, `drone-gateway/src/types.ts`, `drone-gateway/test/matrix-adapter.test.ts`, `drone-gateway/test/schedule-service.test.ts`, `drone-swarm-common/src/extension-server.ts`). Lint reformatted them; they were reverted to keep this commit focused. A future lint run will re-dirty them until they are committed formatted.
- Do NOT use `git stash push -- <pathspec>` here: HOST.md documents that a non-matching pathspec fails silently and a chained pop grabs the wrong stash. Baseline comparisons were done with file backups (cp to /tmp) + `git show HEAD:<file>`.
- The `SendMessageOptions.systemReminder` docstring on `chat-format.ts` still says "the model is told not to reply rather than told it may decline" — accurate for the observer case, left as-is.
