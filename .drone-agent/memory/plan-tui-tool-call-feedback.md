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
