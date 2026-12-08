---
key: plan-coordinator-chat-feed-streaming-deltas
tags:
  - plan
  - coordinator-ui
  - coordinator
  - streaming
  - chat-feed
  - pagination
  - swarm-plugin
  - adr-293
created: 2026-12-08T23:28:26.715Z
updated: 2026-12-08T23:35:35.575Z
---

# Plan: Stop streaming deltas from breaking the coordinator chat feed

Status: READY FOR EXECUTION (2026-12-08). Branch: `rc/beta-1`.

## 1. Summary

The coordinator web UI shows a session in the "chat" view. The page loads its history in pages
("keyset pagination"), and shows a "Load earlier" button. After ADR 293 added token streaming, one
reasoning block uses hundreds or thousands of events. The pages hold almost no display content.
The pagination no longer works.

This plan stops the streaming delta events at the source, and filters them out of the chat feed on
the coordinator. The plan does not delete data that already exists.

### 1.1 What the feature is

- Stop the agent from storing and sending the transient streaming events.
- Stop the coordinator chat feed from counting these events in a page.

### 1.2 Why we implement it

- Streaming deltas are transient. The TUI uses them to show text while the model works. The TUI
  discards them when the block is complete. Nothing needs them after that.
- The agent stored every delta as a `swarm_events` row. This is thousands of rows per turn. This is
  storage bloat and wire bloat.
- The chat feed paginates over raw rows. Deltas take page slots. The page count (`hasMore`) and the
  cursor (`oldestCursor`) become wrong. The feed is starved of real content.

## 2. Root cause (verified against the code)

ADR 293 (`docs/adr/293-tui-token-streaming.md`) added three conversation event kinds
(`drone-core/src/session-types.ts:275-279`):

```ts
| { kind: 'reasoningDelta'; content: string }
| { kind: 'assistantMessageDelta'; content: string }
| { kind: 'streamReset' }
```

The conversation service emits them per provider chunk
(`drone-agent/src/runtime/conversation-service.ts:1156-1163`), when `config.llm.streaming` is true
(the default is true).

`emit()` calls the engine hook `runConversationEventHooks` for every event
(`conversation-service.ts:678-690`). The swarm plugin listens on that hook
(`drone-agent/src/plugins/swarm/hooks.ts:341-361`). The hook buffers **every** event into
`ctx.eventBuffer`. `onAfterToolCall` flushes the buffer to `POST /sync/events/push`. So every delta
becomes a persisted `swarm_events` row.

The coordinator chat feed reads these rows:

- Route: `GET /api/sessions/:id/chat` (`drone-coordinator/src/routes/swarm.ts:250-290`).
- DB: `getChatFeedEvents` (`drone-coordinator/src/db/swarm-sessions.ts:453-482`). It takes a keyset
  page (`LIMIT limit+1`), newest first.
- The route then converts each row with `toChatFeedItem` and drops noise
  (`drone-coordinator/src/chat-feed.ts:146`, `NOISE_EVENT_KINDS`).

Defect: the noise filter runs **after** the page is fetched. The delta kinds are not in
`NOISE_EVENT_KINDS`. So the deltas use the page budget. `hasMore` and `oldestCursor` are computed
over rows that never render.

The live WebSocket path has the same defect. `POST /sync/events/push` calls `publishMutationEvent`
with a chat-feed item (`routes/swarm.ts:212-224`). The UI appends the item to `liveChatItems`. The
UI has no render case for the delta kinds. So the UI drops them.

## 3. Decisions (locked with the user)

- **D1 — Fix both layers.** The agent stops storing and sending deltas. This is the root defect.
  The coordinator also filters deltas from the chat feed. The read filter makes the page math
  correct, and hides the rows that already exist.
- **D2 — Leave the old rows in place. Filter on read.** No migration. No delete. The raw `/events`
  and `/log` endpoints keep the old rows. These endpoints are the audit surface.
- **D3 — Discard deltas at the source. Preserve them nowhere.** ADR 293 D6 already limits streaming
  to the TUI. No consumer reads stored deltas.

### 3.1 Scope limits (agreed)

- The shared kind set holds **only** the three stream kinds. Do not move `NOISE_EVENT_KINDS` or
  `KEPT_EVENT_KINDS` into shared constants.
- Filter **only** `getChatFeedEvents`. Do not change `getSwarmEvents`, `/log`, `/process`, or
  `/processed`.

### 3.2 Architecture rule

One rule must be true for the agent and the coordinator: "these three kinds are transient". Put this
rule in **one** place: an exported constant in `drone-core`. Both packages import it. Do not write
the list twice. (See the project principle: one shared pure function for a shared rule.)

## 4. Steps

Each step names the agent type. Steps 1 to 3 are dependent in order. Steps 4 to 6 are dependent on
step 1. Step 7 (validation) is last.

### Step 1 — [coder] Add the shared transient-stream kind set to drone-core

File: `drone-core/src/session-types.ts`

Add a constant near the top (after `SESSION_STATUSES`, before `DroneLogger`). Use a `Set` for fast
lookup, and also export a type union.

```ts
/**
 * Conversation event kinds that carry transient streaming output.
 * The TUI renders them while the model works and discards them on the
 * whole-payload event. They are never persisted or sent to the coordinator.
 */
export const STREAM_DELTA_KINDS = new Set<string>([
  'reasoningDelta',
  'assistantMessageDelta',
  'streamReset',
]);

/** Union of the transient streaming event kinds. */
export type StreamDeltaKind =
  | 'reasoningDelta'
  | 'assistantMessageDelta'
  | 'streamReset';

/** True when an event kind is a transient streaming delta. */
export function isStreamDeltaKind(kind: string): boolean {
  return STREAM_DELTA_KINDS.has(kind);
}
```

File: `drone-core/src/index.ts`

The barrel already re-exports from `./session-types.js` (value exports on line 140, type exports on
lines 120-138). Add the new value exports to the existing value export line, and the new type to the
type export block.

Value export line (change to):

```ts
export {
  SESSION_STATUSES,
  toDroneLlmUsage,
  STREAM_DELTA_KINDS,
  isStreamDeltaKind,
} from './session-types.js';
```

Type export block: add `StreamDeltaKind` to the list that ends with `ToolRenderState,`.

Build drone-core after this change:

```
pnpm -r run build
```

Note: `drone-coordinator` and `drone-agent` resolve drone-core from its built `dist/`. Build
drone-core first, or the next steps will fail.

### Step 2 — [coder] Stop the swarm plugin from buffering stream deltas

File: `drone-agent/src/plugins/swarm/hooks.ts`

Add `isStreamDeltaKind` to the drone-core import at the top of the file.

Change the `onConversationEvent` hook (starts at line 341). Add an early return before the buffer
push:

```ts
registration.hooks.onConversationEvent(async event => {
  // Streaming deltas are transient: the TUI renders them live and discards
  // them on the whole-payload event. Persisting one row per token bloats the
  // coordinator event store and starves the chat feed's pagination.
  if (isStreamDeltaKind(event.kind)) return;

  const now = Date.now();
  // Get the active persona from the persona capability
  const personaCap =
    ctx.registration.request<DronePersonaCapability>('persona');
  const activePersona = personaCap?.getActivePersona();

  const evt = {
    id: generateUuid(),
    sessionId: ctx.sessionId,
    correlationId: ctx.currentCorrelationId ?? undefined,
    type: event.kind,
    payload: JSON.stringify(event),
    metadata: JSON.stringify({
      kind: event.kind,
      ...('name' in event ? { name: event.name } : {}),
      activePersona: activePersona?.id ?? null,
    }),
    createdAt: now,
  };
  ctx.eventBuffer.push(evt);
});
```

Type note: `event.kind` is a string literal. `isStreamDeltaKind` takes `string`. No cast is needed.
But after the guard, TypeScript still knows `event.kind` is the full union. The `'name' in event`
check stays valid.

Do **not** change the engine dispatch (`plugin-engine.ts`). The TUI streams from the same hook
(`engine.onConversationEvent`). A filter at dispatch would stop TUI streaming.

### Step 3 — [coder] Filter stream deltas out of the chat-feed query

File: `drone-coordinator/src/db/swarm-sessions.ts`

`getChatFeedEvents` must not count or return the delta kinds. Add the exclusion to the SQL `WHERE`.
Use a `NOT IN` clause with the three bind parameters.

Import the shared list at the top of the file:

```ts
import { STREAM_DELTA_KINDS } from 'drone-core';
```

Change `getChatFeedEvents` (line 453). Build the `NOT IN` clause from the shared set:

```ts
export function getChatFeedEvents(
  sessionId: string,
  limit: number,
  beforeCursor?: string
): ChatFeedPage {
  const deltaKinds = [...STREAM_DELTA_KINDS];
  const placeholders = deltaKinds.map(() => '?').join(', ');
  let where = `WHERE sessionId = ? AND type NOT IN (${placeholders})`;
  const params: unknown[] = [sessionId, ...deltaKinds];
  if (beforeCursor) {
    const sep = beforeCursor.indexOf(':');
    const createdAt = Number(beforeCursor.slice(0, sep));
    const id = beforeCursor.slice(sep + 1);
    where += ' AND (createdAt < ? OR (createdAt = ? AND id < ?))';
    params.push(createdAt, createdAt, id);
  }
  const stmt = getDatabase().prepare(
    `SELECT * FROM swarm_events ${where} ORDER BY createdAt DESC, id DESC LIMIT ?`
  );
  const rows = stmt.all(...params, limit + 1) as SwarmEvent[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const oldest = page[0];
  return {
    events: page,
    oldestCursor: oldest ? `${oldest.createdAt}:${oldest.id}` : null,
    hasMore,
  };
}
```

Why SQL, not the route: the `LIMIT` must count displayable rows only. If the filter is only in the
route, `hasMore` stays wrong and pages stay short.

### Step 4 — [coder] Add the delta kinds to the noise set as a backstop

File: `drone-coordinator/src/chat-feed.ts`

The chat feed also serves the live WebSocket push path and any future caller. Add the delta kinds to
the noise set, so any delta row that reaches `toChatFeedItem` is dropped.

Import the shared helper at the top:

```ts
import { isStreamDeltaKind } from 'drone-core';
```

Change `isNoiseEvent` (line 36) to also drop stream deltas:

```ts
export function isNoiseEvent(type: string): boolean {
  return NOISE_EVENT_KINDS.has(type) || isStreamDeltaKind(type);
}
```

Do not add the delta kinds to the literal `NOISE_EVENT_KINDS` array. Keep one source of truth (the
shared set). This change also makes the live WS push path correct for deltas, and it is the
belt-and-suspenders filter for any path that does not use `getChatFeedEvents`.

### Step 5 — [coder] Tests for the agent-side filter (drone-agent)

File: `drone-agent/test/swarm/hook-stream-deltas.test.ts` (new)

Use the existing harness pattern from `drone-agent/test/swarm/recycle.test.ts`. Build a registration
with a captured `onConversationEvent` callback, then call `registerHooks` and fire events.

Test cases:

1. A `reasoningDelta` event does **not** enter `ctx.eventBuffer`. (Assert `ctx.eventBuffer` is
   empty.)
2. An `assistantMessageDelta` event does **not** enter `ctx.eventBuffer`.
3. A `streamReset` event does **not** enter `ctx.eventBuffer`.
4. A `reasoning` event (whole payload) **does** enter `ctx.eventBuffer`. (Discriminating control —
   proves the filter is narrow.)
5. A `userMessage` event **does** enter `ctx.eventBuffer`.

Sample:

```ts
import { describe, expect, it } from 'vitest';
import { createSwarmContext } from '../../src/plugins/swarm/context.js';
import { registerHooks } from '../../src/plugins/swarm/hooks.js';
import type { DroneConversationEvent, DronePluginRegistration } from 'drone-core';

// Reuse the makeRegistration() shape from recycle.test.ts, but capture the
// onConversationEvent callback:
function captureOnConversationEvent(reg: DronePluginRegistration) {
  let cb: ((e: DroneConversationEvent) => Promise<void>) | undefined;
  reg.hooks.onConversationEvent = handler => {
    cb = handler as (e: DroneConversationEvent) => Promise<void>;
  };
  return () => cb;
}
```

Each test: create the context, call `registerHooks(ctx, undefined, null)`, get the callback, fire
the event, `await`, then assert on `ctx.eventBuffer`.

### Step 6 — [coder] Tests for the coordinator chat-feed filter (drone-coordinator)

File: `drone-coordinator/test/routes/chat.test.ts` (extend the existing file)

The harness is already there (`registerSession`, `pushEvents`, `evt`). Add tests:

1. **Deltas are excluded and do not consume page slots.** Push a mix: 3 `reasoningDelta` rows, 1
   `assistantMessage` row, 3 more `reasoningDelta` rows, 1 `userMessage` row (all in order). Request
   `?limit=2`. Assert the items are the two display rows (`assistantMessage`, `userMessage`), NOT the
   deltas. Assert `hasMore` is false.
2. **Pagination stays correct with many deltas.** Push, e.g., 50 `assistantMessageDelta` rows and 3
   `assistantMessage` rows. Request `?limit=2`. Assert the first page returns the newest 2 display
   rows, `hasMore` is true, and the cursor points at a display row (not a delta). Request the next
   page with `before`. Assert the last display row returns and `hasMore` is false.
3. **`streamReset` and `reasoningDelta` are excluded too.** Push one of each plus one
   `assistantMessage`. Assert only the `assistantMessage` returns.

Also add a unit test in `drone-coordinator/test/` for `isNoiseEvent` if a `chat-feed` unit test file
exists; if not, the route tests above cover it. (Check with a search first; do not create a new file
if one exists.)

Discriminating evidence: test 1 and 2 must FAIL if the change is reverted. Test 2 proves the page
math, not only the filter.

### Step 7 — [reviewer, then tester] Validate against the criteria

Run the validation in section 5. Do not mark the work complete until all checks pass.

## 5. Validation criteria

All checks must pass. The last step of the plan is this section.

### 5.1 Language and layout

- All new and changed code uses ASD-STE100 Simplified Technical English in names and docs.
- No file grows past 1000 lines. `drone-coordinator/src/routes/swarm.ts` is 677 lines. Watch it.
- No dead code. No unused imports. (Check the new `drone-core` imports are used in both packages.)

### 5.2 Language server

- LSP diagnostics are clean for the whole workspace. No errors. No warnings.
- Confirm with `lsp.get_diagnostics` after every file change. A tool can report success and write
  nothing. Search the file for the new text after each edit.

### 5.3 Build and lint

- `pnpm -r run build` passes with zero errors. (Build drone-core first; see step 1.)
- `pnpm run lint` passes with zero errors. (Prettier runs after eslint. Re-read files before the
  next edit.)

### 5.4 Tests

- `pnpm run test` passes (the fast suite).
- The new agent-side tests (step 5) pass.
- The new coordinator tests (step 6) pass.
- Prove the tests bite: revert the step 2 change and confirm step 5 test 1 fails. Revert the step 3
  change and confirm step 6 test 2 fails. Restore both.

### 5.5 Behavior checks (manual, where possible)

- Start a session with streaming on. Send a prompt that causes a long reasoning block.
- Check the coordinator DB: no `reasoningDelta`, `assistantMessageDelta`, or `streamReset` rows for
  the new session. (Query `swarm_events` by `sessionId` and `type`.)
- Check the chat view: the "Load earlier" button appears only when real content exists older than
  the page. No near-empty pages.
- Check the TUI: streaming text still shows while the model works. (This confirms the agent filter
  did not touch the TUI path.)

## 6. Dependent files (change list)

| File | Change |
|---|---|
| `drone-core/src/session-types.ts` | Add `STREAM_DELTA_KINDS`, `StreamDeltaKind`, `isStreamDeltaKind` |
| `drone-core/src/index.ts` | Re-export the new value and type |
| `drone-agent/src/plugins/swarm/hooks.ts` | Skip deltas in `onConversationEvent` |
| `drone-coordinator/src/db/swarm-sessions.ts` | Exclude deltas in `getChatFeedEvents` SQL |
| `drone-coordinator/src/chat-feed.ts` | Add deltas to `isNoiseEvent` |
| `drone-agent/test/swarm/hook-stream-deltas.test.ts` | New agent-side tests |
| `drone-coordinator/test/routes/chat.test.ts` | New coordinator tests |

## 7. Risks and notes

- **Build order.** Build `drone-core` before the dependent packages. They resolve it from `dist/`.
- **Live WS path.** Step 4 also fixes the live push path for deltas. Without it, the UI appends
  delta items to `liveChatItems` that never render.
- **Old rows stay.** The read filter hides old delta rows. Raw `/events` and `/log` still show them.
  This is intended (D2).
- **No engine change.** Do not filter at `dispatchConversationEvent`. It would stop TUI streaming.
- **`swarm_events_fts`.** No change. The delta rows are in the FTS index. This plan does not change
  search.

## 8. Related

- ADR 293 — `docs/adr/293-tui-token-streaming.md` (the streaming feature).
- `drone-coordinator/src/transcript.ts` — `KEPT_EVENT_KINDS` already drops deltas for `/transcript`.
- Plan `plan-coordinator-ui-chat-view` (the chat-feed feature this bug affects) if it still exists.

## 9. Execution summary (2026-12-08, branch `rc/beta-1`)

Status: DONE. All steps executed. All validation criteria pass. Commit `f4e8f880`.

### Changes landed

| File | Change |
|---|---|
| `drone-core/src/session-types.ts` | Added `STREAM_DELTA_KINDS` (`Set<string>`), `StreamDeltaKind`, `isStreamDeltaKind`. |
| `drone-core/src/index.ts` | Re-exported the new value and type. |
| `drone-agent/src/plugins/swarm/hooks.ts` | `onConversationEvent` returns early on `isStreamDeltaKind(event.kind)`; deltas never enter `ctx.eventBuffer`. |
| `drone-coordinator/src/db/swarm-sessions.ts` | `getChatFeedEvents` adds `AND type NOT IN (?, ?, ?)` built from `STREAM_DELTA_KINDS`, so LIMIT/hasMore/cursor count only displayable rows. |
| `drone-coordinator/src/chat-feed.ts` | `isNoiseEvent` also drops stream deltas (belt-and-suspenders for the live WS path). |
| `drone-agent/test/swarm/hook-stream-deltas.test.ts` | New: 5 cases (3 delta negatives + `reasoning`/`userMessage` positive controls). |
| `drone-coordinator/test/routes/chat.test.ts` | Extended: 3 cases (deltas excluded + page slots; pagination with 50 deltas; streamReset/reasoningDelta excluded). |

### Validation evidence

- LSP: clean, no errors/warnings.
- `pnpm -r run build`: pass.
- `pnpm run lint`: pass.
- `pnpm run test`: 4993 passed, 19 skipped.
- Bite proof: reverting the agent guard fails the 3 delta tests (2 controls still pass). Reverting the SQL exclusion fails coordinator tests 1 and 2 (test 3 still passes because the route's `isNoiseEvent` backstop drops deltas). Both files restored byte-exact from `/tmp` backups.

### Notes and gaps

- No gaps found in the plan. The plan's code sketches matched the tree exactly.
- The plan named a `chat-feed` unit test file for step 6; none exists, so (as the plan allowed) the route tests cover `isNoiseEvent`.
- Manual behavior checks (5.5) were not run: they need a live beacon/coordinator and a streaming session. The route-level tests reproduce the pagination math deterministically.
