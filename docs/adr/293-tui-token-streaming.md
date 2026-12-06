---
tags: [decision, drone-agent, drone-core, tui, streaming, llm, adr-293]
related:
  [
    290-abortable-llm-calls-and-turn-backstop.md,
    288-per-call-tool-result-events-and-call-id.md,
    160-unified-llm-error-retry-semantics.md,
  ]
---

# ADR 293: TUI token streaming for reasoning and response text

**Status**: Implemented (branch `feat/tui-text-streaming`, 2026-12-06)

## Context

The TUI showed LLM reasoning text and assistant text in one block. The block
appeared only after the full response arrived. The user waited with no output
during a long response.

No streaming existed. `DroneLlmProvider.chat(input) => Promise<DroneChatResponse>`
(`drone-core/src/provider-types.ts`). The openai / openrouter / anthropic / echo
drivers used global `fetch`, then `response.text()`, then `JSON.parse`. The ollama
driver called the SDK with `stream: true`, but `accumulateOllamaStream` drained
the stream and threw the deltas away.

ADR [290](290-abortable-llm-calls-and-turn-backstop.md) deferred this exact item.
It moved the ollama driver to `stream: true` to honour an `AbortSignal`. It did
not deliver the chunks to the TUI.

## Decision

### D1 — Stream both channels, for all four protocol drivers

Stream reasoning text and response text, for openai, openrouter, anthropic, and
ollama. Do **not** stream tool-call arguments.

### D2 — Two additive event kinds

`DroneConversationEvent` (`drone-core/src/session-types.ts`) gains:

```ts
| { kind: 'reasoningDelta'; content: string }
| { kind: 'assistantMessageDelta'; content: string }
| { kind: 'streamReset' }
```

Each delta carries the **increment** only. The whole-payload `reasoning` /
`assistantMessage` events and the `*Complete` markers are unchanged. The
whole-payload event is the commit point and the single source of truth for the
scrollback.

### D3 — The `llm.streaming` config key

`DroneLlmConfig` gains `streaming?: boolean`, default `true`. When `false`, the
drivers buffer and the service emits no delta events. The behaviour is then
byte-identical to before.

### D4 — The `streamReset` contract

The service emits `streamReset` when provisional output must be discarded. The
TUI removes the in-flight reasoning and assistant tail items. The reset is
**silent** (no notice line).

### D5 — The producer seam

`DroneChatRequest` gains:

```ts
onDelta?: (delta: DroneStreamDelta) => void;
export type DroneStreamDelta =
  | { channel: 'reasoning'; text: string }
  | { channel: 'content'; text: string };
```

One callback with a `channel` field. This mirrors the tool `onProgress` pattern.
`onDelta` is best-effort. A driver that does not stream never calls it.

### D6 — TUI-only scope

The console handler, the NDJSON handlers, and the plugin hooks ignore the new
kinds. The new kinds are **not** added to the NDJSON `OutputEvent` union. A
remote-consumer change is a separate task.

### D7 — Coalescing

Coalesce in the TUI. Buffer deltas in a ref. Flush to `updateItem` on a fixed
**60 ms** window. Flush immediately on the terminal event. Do not batch on the
wire.

### D8 — Cancel and mid-flight death

On cancel or abort, emit `streamReset`. Remove the in-flight tail items. Do not
keep the partial text. On a mid-flight stream death, emit `streamReset` (only if
deltas were emitted since the last reset), then let the existing error and retry
policy run unchanged.

### D9 — Per chat call, per iteration

Each iteration streams into the same tail item, commits on `*Complete`, then
resets the refs. The next iteration starts a fresh tail item. Tool-call-round
text commits before the tool batch runs. `streamReset` affects only the current
iteration's item.

### D10 — `usage` moves to the final chunk

With `stream: true`, OpenAI and OpenRouter send `usage` only if the request sets
`stream_options: { include_usage: true }`. The `usage` object then arrives in a
final chunk with an empty `choices` array. Ollama attaches the counts to its last
chunk. The accumulators read that chunk. Without this, the beancounter ledger
becomes empty.

### Implementation notes

- `drone-agent/src/shared/sse.ts` — a small shared SSE parser
  (`parseSseStream`, `findBoundary`, `parseSseBlock`). It handles `\n\n` and
  `\r\n\r\n` splits, joins multi-line `data:` fields, and ignores comments and
  `id:` lines.
- The openai/openrouter accumulator lives in
  `drone-agent/src/shared/openai-compatible.ts` (`accumulateOpenAiStream`). It
  reads `delta.reasoning` **and** `delta.reasoning_content`, because OpenRouter
  uses both across model families. The openrouter plugin reuses
  `createOpenAiProvider`, so it streams for free.
- The anthropic accumulator (`accumulateAnthropicStream`) reads the SSE `event:`
  field: `text_delta` → content, `thinking_delta` → reasoning,
  `input_json_delta` → accumulated per block (not emitted). Input tokens arrive
  on `message_start`; output tokens on `message_delta`.
- The ollama accumulator (`accumulateOllamaStream`) gains an optional `onDelta`
  argument.
- The echo driver emits content deltas in 8-character pieces. This gives a real
  end-to-end streaming test with no network.
- The TUI switch moved out of `app.tsx` into
  `drone-agent/src/tui/hooks/useConversationEventBridge.tsx`. This brings
  `app.tsx` below the 1000-line split rule and gives the coalescer a home.
  `useTailRegion` gains `removeItem`.
- The conversation service declares a loop-scoped `deltasEmitted` flag. It emits
  `streamReset` at the loop top, before each retry, at the soft-cancel check, and
  on the abort catch. It resets the flag at each commit point.

## Consequences

- The TUI shows reasoning and response text while the model works. It no longer
  waits for the full response.
- **Beancounter accounting nuance (documented, not fixed).** OpenRouter does not
  report a streamed response as `cached`. Anthropic counting differs slightly on
  a stream. This ADR records the difference; no code changes it.
- Prompt caching still works. Streaming does not break prompt-cache reads. Cache
  writes and reads still work.
- A wrong `usage` accumulator would silently empty the beancounter ledger. Tests
  cover the final-chunk `usage` parse.
- The TUI re-renders the whole `App` on each `updateItem`. The 60 ms window bounds
  the render count. A future task can add a `Markdown` lexer cache if the cost is
  still high. No memoization exists today; `AssistantMessageBlock` re-runs
  `marked.lexer` on every render.

## Related

This ADR completes the item ADR [290](290-abortable-llm-calls-and-turn-backstop.md)
deferred. ADR 290 moved the ollama driver to `stream: true`; this ADR delivers the
chunks to the TUI.

- [290-abortable-llm-calls-and-turn-backstop](290-abortable-llm-calls-and-turn-backstop.md) — the deferred streaming item
- [288-per-call-tool-result-events-and-call-id](288-per-call-tool-result-events-and-call-id.md) — the per-call event and `callId` pattern the delta kinds extend
- [160-unified-llm-error-retry-semantics](160-unified-llm-error-retry-semantics.md) — the retry policy that a mid-flight stream death falls back to
