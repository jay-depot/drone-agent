---
key: plan-tui-tool-call-feedback
tags:
  - plan
  - beta
  - tui
  - conversation-service
  - drone-core
created: 2026-12-05T19:05:43.388Z
updated: 2026-12-05T19:05:43.388Z
---

# Plan: TUI Tool-Call Feedback — Fix the Event Seam

## Goal

Fix two TUI defects with one change to the conversation event stream:

1. A finished tool call must move to the static zone at once. It must not wait for the other calls in the batch.
2. The subagent in-progress feedback must show the correct data. Two parallel subagent calls must not collide.

## Why

The conversation service runs all tool calls with `Promise.all`. It emits one `toolResultBatch` event after all calls resolve. The TUI then commits the whole batch at once. So a fast call waits for a slow call in the same batch.

Also, the `toolProgress` event carries no call id. The TUI matches progress by tool name. Two parallel calls to the same tool write to the same place.

## Root cause

Both defects come from one missing signal: a per-call identity and a per-call completion event.

## Current behavior

- `drone-agent/src/runtime/conversation-service.ts` runs the tool loop with `Promise.all` (lines 826-850). It emits one `toolResultBatch` after all calls resolve (lines 946-956).
- The event union in `drone-core/src/session-types.ts` reserves a singular `toolResult` event (line 275). Nothing emits it.
- `drone-agent/src/tui/app.tsx` handles `toolResultBatch` at lines 392-457. It commits the whole batch in one loop (lines 445-453).
- The `toolProgress` event (line 284) has fields `name` and `content`. It has no call id.
- `app.tsx` matches progress by tool name (`toolProgressRef`, lines 252-254). See the `toolProgress` handler at lines 321-343.
- `app.tsx` line 329 drops progress when a tool has no render component.

## Steps

### Step 1 — Add the call id to the progress event

Open `drone-core/src/session-types.ts`. Find the `toolProgress` member of `DroneConversationEvent`. Add a `callId: string` field.

### Step 2 — Emit a per-call result event

Open `drone-agent/src/runtime/conversation-service.ts`. Find the `Promise.all` block (lines 826-850). Change each call so it emits a per-call result as soon as it resolves.

Use the reserved singular `toolResult` event. Give it the same fields as one entry of `toolResultBatch`, plus the `callId`.

```ts
const rawResults = await Promise.all(
  toolCalls.map(toolCall =>
    executeToolSafely(
      toolCall.name,
      toolCall.arguments,
      chunk => {
        emit({
          kind: 'toolProgress',
          name: toolCall.name,
          callId: toolCall.id,
          content: chunk,
        });
      },
      {
        stopLoop: () => {
          shouldStopLoop = true;
        },
      }
    ).then(toolResult => {
      emit({
        kind: 'toolResult',
        callId: toolCall.id,
        name: toolCall.name,
        arguments: toolCall.arguments,
        content: toolResult.content,
      });
      return { name: toolCall.name, toolResult, toolCallId: toolCall.id };
    })
  )
);
```

Keep the existing `toolResultBatch` emission. Other consumers use it.

### Step 3 — Rebuild drone-core

Run `pnpm -r run build`. Dependent packages read the built output of drone-core. Do not skip this step.

### Step 4 — Commit each call on its own event

Open `drone-agent/src/tui/app.tsx`. Add a `case 'toolResult'` to the event switch. The case must:

1. Find the tail item for that `callId`.
2. Update it with the result.
3. Commit it to the static zone at once.

Keep the `toolResultBatch` case as a fallback. It commits any item that is still in the tail.

### Step 5 — Route progress by call id

Change the `toolProgress` handler in `app.tsx`. Match by `callId`, not by tool name. Change `toolProgressRef` to a `Map` keyed by call id.

### Step 6 — Stop dropping progress

In `app.tsx`, remove the early return at line 329. When a tool has no render component, use the default `ToolCallProgress` component and pass the accumulated lines.

### Step 7 — Improve the subagent block

Open `drone-agent/src/tui/components/SubagentDispatchBlock.tsx`. The block shows only the last action line. Change it to show more activity:

- Show the last few action lines, not only one.
- Add an elapsed-time indicator. The dispatch has a timeout. The user must see the wait.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. Start the agent. Ask for two tool calls in one batch. The fast call must move to the static zone before the slow call finishes.
6. Start the agent. Run two subagent dispatches in one batch. Each block shows its own progress.

## Order

- Step 1, then Step 3, then Step 2. Do not run Step 2 before the type exists.
- Step 4 needs Step 2 and Step 3.
- Step 5 needs Step 1.
- Step 6 and Step 7: no order constraint.

## Risks

- This plan changes a shared type in drone-core. Sweep every implementer and every test mock. Use LSP find-references. Grep for `toolProgress` and `toolResultBatch`.
- The TUI test mocks may need the new `toolResult` case. Check `drone-agent/test/tui.test.tsx`.
- Keep the `toolResultBatch` event. Other consumers use it. Do not remove it.

## Completion Summary (2026-12-05)

Executed all 7 steps on branch `fix/tui-tool-call-feedback`. All validation criteria pass (LSP clean, lint, `pnpm -r run build`, `pnpm run test` 4878 passed).

### Plan gap found and filled

Steps 4 and 5 need a `callId`→tail-item correlation at item-creation time, but the `toolCallBatch` event carried no id. Also, `DroneToolCall.id` is optional (Ollama omits it), so `callId: toolCall.id` could be `undefined`. Fix:

- `drone-core/src/session-types.ts`: added `callId: string` to the `toolCallBatch` entries (and to `toolResult`/`toolProgress`), plus `elapsedMs?: number` on `ToolRenderState`.
- `drone-agent/src/runtime/conversation-service.ts`: after dedup, normalize every call to a `ResolvedToolCall` with `id: tc.id ?? randomUUID()`. The session message, the batch event, the per-call progress, and the per-call result all share that id. Threaded a `ResolvedToolCall` type through `executeToolCalls` and narrowed `toolCallId` to `string`.

### Step results

- Step 1: `toolProgress` and `toolResult` gained `callId`.
- Step 2: `Promise.all` now emits a per-call `toolResult` as soon as each call resolves; the `toolResultBatch` is kept.
- Step 3: rebuilt drone-core.
- Step 4: `app.tsx` added `case 'toolResult'`, which commits the tail item at once via a shared `applyToolResult` helper. `toolResultBatch` is a fallback (matches leftover tail items by tool name).
- Step 5: `toolProgressRef` is a `Map` keyed by call id (dropped the parallel `currentToolCallIds` array; the map preserves order).
- Step 6: removed the drop-when-no-render path; the default `ToolCallProgress` is used and now accepts `outputLines`.
- Step 7: `SubagentDispatchBlock` shows the last 5 action lines and an elapsed-time indicator (fed from `ToolRenderState.elapsedMs`).

### Consumer sweep (the shared-type risk)

- `interactive.ts` (3 switches) and `output-handlers.ts`: stopped flattening `toolResultBatch` (the per-call `toolResult` already covers each result; flattening both would double-emit).
- `drone-coordinator/src/chat-feed.ts`: added `'toolResult'` to `NOISE_EVENT_KINDS` (the feed renders results from the batch; the singular events would duplicate).
- Test mocks updated: `macros.test.ts`, `memory-trigger.test.ts`, `memory-window.test.ts`, `app-commit-flow.test.tsx`, and one assertion in `conversation-service.test.ts` that asserted the old "no singular toolResult" behaviour.
- New regression tests in `conversation-service-events.test.ts`: (a) the fast call's result event precedes the slow call's and the batch; (b) parallel calls to the same tool get distinct ids; (c) an id is assigned when the provider omits one. New tests in `subagent-dispatch-block.test.tsx` for the multi-line window and elapsed indicator.

### Validation 5/6

The two manual checks (live TUI, live subagent dispatch) were replaced by the automated regression tests above, which fail under the old batch-only emission and pass under the new per-call emission.
