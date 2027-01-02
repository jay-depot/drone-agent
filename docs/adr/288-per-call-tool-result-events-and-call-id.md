---
tags:
  [
    tui,
    conversation-service,
    drone-core,
    tool-calls,
    event-stream,
    guardrails,
    adr,
  ]
related:
  [
    046-tui-tail-region-refactor.md,
    055-tui-tail-scrollback-formatting-preservation.md,
    080-subagent-dispatch-pretty-output.md,
    104-subagent-activity-timeout-and-error-detection.md,
    166-parallel-duplicate-tool-call-dedup.md,
  ]
---

# 288 — Per-call tool-result events and a guaranteed tool-call id

**Summary**: The conversation service ran every tool call in a batch with `Promise.all` and emitted one `toolResultBatch` after all of them resolved, so the TUI committed the whole batch at once and a fast call waited for a slow sibling. The `toolProgress` event carried no call identity, so the TUI matched progress by tool name and two parallel calls to the same tool wrote to the same tail item. **D1** the service now emits a per-call `toolResult` event as soon as each call resolves, carrying a `callId`. **D2** the `toolProgress` and `toolCallBatch` events gained `callId`; `toolResultBatch` is kept unchanged as a fallback and for the consumers that only observe batches. **D3** the call id is guaranteed non-empty: providers may omit it (e.g. Ollama), so the service normalizes every call to `id: tc.id ?? randomUUID()` after dedup and threads a `ResolvedToolCall` type through the execution pipeline. **D4** the TUI commits a finished call to the static zone on its own `toolResult` event, keyed by `callId`; `toolResultBatch` becomes a fallback that matches any tail item still present by tool name. **D5** consumers that flatten **both** the batch and the singular events (the NDJSON/plain hosts) stop flattening the batch, and the coordinator chat feed treats the singular `toolResult` as noise — otherwise every result would double-emit.

## Context

**A finished call waited for its batch.** `executeToolCalls` ran `toolCalls.map(executeToolSafely)` under `Promise.all` and emitted a single `toolResultBatch` when the whole batch settled ([[046-tui-tail-region-refactor]] introduced the parallel execution and the batch events). The TUI committed every item in that batch in one loop. A fast call therefore stayed live in the tail region until the slowest sibling in the same batch finished.

**Progress had no identity.** The `toolProgress` event carried `name` and `content` only. The TUI kept a `Map` keyed by tool name (`toolProgressRef`), so two parallel calls to the same tool (e.g. two `subagent__dispatch` calls, or two `file__read`s) shared one entry: their streaming output interleaved, and the first result to arrive cleared the shared entry.

**The reserved singular event was never emitted.** `DroneConversationEvent` reserved a singular `toolResult` member, but nothing emitted it — the batch was the only delivery.

**The id was not always present.** `DroneToolCall.id` is optional. The OpenAI-compatible and Anthropic adapters set it, but the Ollama driver maps a missing `id` to `undefined`. Any per-call correlation keyed on the raw id would break for those providers.

## Decision

1. **D1 — Emit a per-call result as soon as the call resolves.** Inside the `Promise.all`, each `executeToolSafely(...).then(toolResult => …)` emits `{ kind: 'toolResult', callId, name, arguments, content }` before returning its buffered result. A fast call's result is delivered the moment it settles, independent of its siblings. The existing `toolResultBatch` emission stays, unchanged, after the batch settles.

2. **D2 — A call id on the progress and batch events.** `toolProgress` gains `callId: string`; each `toolCallBatch` entry gains `callId: string`. The batch entries still carry `name` and `arguments`.

3. **D3 — Normalize the call id at the source.** Immediately after the parallel-duplicate dedup ([[166-parallel-duplicate-tool-call-dedup]]), the service maps every call to `{ ...tc, id: tc.id ?? randomUUID() }`, producing a `ResolvedToolCall[]` (`DroneToolCall & { id: string }`). The stored assistant turn, the `toolCallBatch` entry, the `toolProgress` event, the per-call `toolResult` event, and the appended tool result all carry this one id, so every consumer correlates on the same value and it is never `undefined`. `executeToolCalls` takes `ResolvedToolCall[]` and its buffered-result `toolCallId` is narrowed to `string`.

4. **D4 — The TUI commits per call.** `app.tsx` adds a `case 'toolResult'` that finds the tail item for `callId`, updates it with the result, and commits it to `<Static>` at once, via a shared `applyToolResult` helper. `toolProgressRef` becomes a `Map` keyed by `callId` (storing the tail item id, the tool name, the accumulated lines, the arguments, and the start time); the parallel `currentToolCallIds` array is removed. The `toolResultBatch` case is kept as a fallback: it matches any tail item **still present** by tool name and commits it, covering a consumer that observes only the batch.

5. **D5 — No double-emit in the flattening consumers.** The NDJSON host (`runJsonListenMode`), the swarm listen host (`runSwarmListenMode`), and the plain-output handler flattened `toolResultBatch` into individual results. With the singular event now live, they would emit each result twice, so they stop flattening the batch (the `toolResult` case already covers every result). The coordinator's `chat-feed.ts` treats the singular `toolResult` as display noise (`NOISE_EVENT_KINDS`) because the feed renders results from the batch; the coordinator `transcript.ts` never kept the singular kind.

## Consequences

- A finished tool call moves to the static zone as soon as it resolves. Parallel calls to the same tool no longer collide — each has its own tail item, keyed by call id.
- The `toolResultBatch` event is still emitted. Consumers that only read batches (the coordinator transcript, the coordinator chat feed) are unaffected.
- `ToolRenderState` gained an optional `elapsedMs`, populated by the TUI from the call's start time; `SubagentDispatchBlock` shows an elapsed-time indicator and the last few activity lines instead of only the last one.
- The default `ToolCallProgress` now accepts `outputLines` and shows accumulated streaming output, so a tool without a custom render component no longer has its progress dropped.

## Tests

- `drone-agent/test/conversation-service-events.test.ts` — the fast call's `toolResult` precedes the slow call's and the batch; two parallel calls to the same tool carry two distinct ids; an id is assigned when the provider omits one.
- `drone-agent/test/conversation-service.test.ts` — a tool that throws still emits the per-call `toolResult` (plus the batch).
- `drone-agent/test/app-commit-flow.test.tsx` — the TUI commit flow drives a `toolCallBatch` with a `callId`.
- `drone-agent/test/subagent-dispatch-block.test.tsx` — the bounded action window and the elapsed-time indicator.

## Related

- [046-tui-tail-region-refactor.md](046-tui-tail-region-refactor.md) — introduced the parallel execution and the batch events this ADR refines
- [055-tui-tail-scrollback-formatting-preservation.md](055-tui-tail-scrollback-formatting-preservation.md) — the tail-to-scrollback commit this ADR now triggers per call
- [166-parallel-duplicate-tool-call-dedup.md](166-parallel-duplicate-tool-call-dedup.md) — the dedup step the id normalization follows
- [080-subagent-dispatch-pretty-output.md](080-subagent-dispatch-pretty-output.md) — the subagent render block this ADR extends
- [104-subagent-activity-timeout-and-error-detection.md](104-subagent-activity-timeout-and-error-detection.md) — the activity timeout the elapsed indicator surfaces
