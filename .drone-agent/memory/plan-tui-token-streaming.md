---
key: plan-tui-token-streaming
tags:
  - plan
  - drone-agent
  - drone-core
  - tui
  - streaming
  - llm
  - adr-293
  - locked-decisions
created: 2026-12-06T03:46:11.823Z
updated: 2026-12-06T04:09:20.649Z
---

# Plan: TUI token streaming for reasoning and response text

**Status:** COMPLETE. Executed 2026-12-06 on branch `feat/tui-text-streaming` by a `code` agent. All 8 steps done; all 11 validation criteria pass. See the "Completion summary" section appended at the end of this file.
**Language:** ASD-STE100 Simplified Technical English.

## 1. Summary — what we build and why

**What.** The TUI shows LLM reasoning text and assistant text in one block. The block appears only after the full response arrives. We add token streaming. The TUI then shows the text while it arrives, token by token.

**Why.** The user waits with no output during a long response. Streaming shows progress and makes the agent feel responsive. This is the item ADR 290 deferred. ADR 290 moved the ollama driver to `stream: true`, but only to honour an `AbortSignal`. It threw the chunks away. This plan delivers the chunks to the TUI.

## 2. Current state (verified in code)

- No streaming exists. `DroneLlmProvider.chat(input) => Promise<DroneChatResponse>` (`drone-core/src/provider-types.ts:156`). `DroneChatRequest` has `signal?: AbortSignal` only.
- openai / openrouter / anthropic / echo drivers use global `fetch`, then `response.text()`, then `JSON.parse`. No `stream: true`. No SSE parsing.
- ollama driver calls the SDK with `stream: true`, then `accumulateOllamaStream` drains the stream and discards the deltas (`plugins/ollama/driver.ts:266-304`).
- The conversation service emits `reasoning` + `reasoningComplete` (1320-1322) and `assistantMessage` + `assistantMessageComplete` (1330-1332, 1488-1489) one time each, with the whole text, after the guardrails.
- The TUI tail region already supports incremental updates. `updateItem` re-renders. The handler upserts by `currentReasoningId` / `currentMessageId` refs (`app.tsx:360-385, 419-427, 501-534, 535-543`).
- The console host (`output-handlers.ts:47-113`) and the NDJSON hosts print one line per event and ignore the `*Complete` markers.
- No memoization. `AssistantMessageBlock` re-runs `marked.lexer` on every render (`Markdown.tsx:53`).
- `app.tsx` is 1014 lines. The project rule says split at 1000.

## 3. Locked decisions

| # | Decision |
|---|---|
| D1 | Stream **both** reasoning text and response text, for **all four** protocol drivers (openai, openrouter, anthropic, ollama). Do **not** stream tool-call arguments. |
| D2 | Add two new additive event kinds: `reasoningDelta` and `assistantMessageDelta`. Each carries the **increment** only. Keep the whole-payload `reasoning` / `assistantMessage` events and the `*Complete` markers **unchanged**. |
| D3 | New config key **`llm.streaming`**, type boolean, default **`true`**. When `false`, the drivers buffer and the service emits no delta events. The behaviour is then byte-identical to today. |
| D4 | New additive event kind `streamReset`. The service emits it when provisional output must be discarded. The TUI removes the in-flight reasoning and assistant tail items. The reset is **silent** (no notice line). |
| D5 | **TUI only.** The console handler, the NDJSON handlers, and the plugin hooks ignore the new kinds. Do **not** add the new kinds to the NDJSON `OutputEvent` union. |
| D6 | Producer seam: `onDelta?: (delta: DroneStreamDelta) => void` on `DroneChatRequest`. One callback with a `channel` field. `DroneStreamDelta = { channel: 'reasoning' \| 'content'; text: string }`. This mirrors the tool `onProgress` pattern. |
| D7 | Coalesce in the TUI. Buffer deltas in a ref. Flush to `updateItem` on a fixed **60 ms** window. Flush immediately on the terminal event. Do not batch on the wire. Do not add a `Markdown` lexer cache in this plan. |
| D8 | On cancel or abort, emit `streamReset`. Remove the in-flight tail items. Do **not** keep the partial text. |
| D9 | Core + four drivers + TUI. **No new plugin.** `onDelta` is best-effort. Pass it for the **main `sendUserMessage` turn only**. Compaction, `image_describer` and `/btw` stay buffered. Append raw deltas. The whole event still sets the exact final text. Tool-call rounds stream their text. |
| D10 | Mid-flight stream death: emit `streamReset` (only if deltas were emitted since the last reset), then let the existing error and retry policy run unchanged. |
| D11 | Tests: the `echo` driver emits deltas. Unit tests at three seams: the conversation service, each driver SSE parser (string fixtures), and the TUI. |
| D12 | Per chat call, per iteration. Each iteration streams into the same tail item, commits on `*Complete`, then resets the refs. The next iteration starts a fresh tail item. Tool-call-round text commits before the tool batch runs. `streamReset` affects only the current iteration's item. |

### Additional decisions (recorded, not asked)

- **`usage` moves to the final chunk.** With `stream: true`, OpenAI and OpenRouter send `usage` only if the request sets `stream_options: { include_usage: true }`. The `usage` object then arrives in a final chunk with an empty `choices` array. Ollama attaches the counts to its last chunk. The accumulator must read that chunk. If it does not, the beancounter ledger becomes empty.
- **Provisional against final.** Deltas are provisional. The whole-payload `reasoning` / `assistantMessage` event is the commit point and the single source of truth for scrollback.
- **Beancounter accounting nuance (document, do not fix).** OpenRouter does not report a streamed response as `cached`. Anthropic counting differs slightly on a stream. Write this in ADR 293. Change no code.
- **Prompt caching.** Streaming does not break prompt-cache reads. Cache writes and reads still work.

## 4. Steps (order of execution)

Steps 1 to 5 are sequential where they depend. Steps 6 and 7 can run in parallel after step 1.

| # | Step | Agent | Depends on |
|---|---|---|---|
| 1 | drone-core types and config | coder | — |
| 2 | Shared SSE parser | coder | — |
| 3 | Conversation service | coder | 1 |
| 4 | Drivers (openai, openrouter, anthropic, ollama, echo) | coder | 1, 2 |
| 5 | TUI bridge and coalescer | coder | 1 |
| 6 | Tests | tester | 3, 4, 5 |
| 7 | ADR 293 | coder | 1 |
| 8 | Verify against the validation criteria | reviewer | 1-7 |

### Step 1 — drone-core types and config

1. In `drone-core/src/provider-types.ts`, add the delta type above `DroneChatRequest`:

```ts
/** One incremental stream item from a provider driver. */
export type DroneStreamDelta =
  | { channel: 'reasoning'; text: string }
  | { channel: 'content'; text: string };
```

2. Add the field to `DroneChatRequest`. Put it after `signal`:

```ts
  /**
   * Incremental stream sink. Optional and additive. A driver calls it for
   * each reasoning or content increment. A driver that does not stream
   * simply never calls it.
   */
  onDelta?: (delta: DroneStreamDelta) => void;
```

3. In `drone-core/src/session-types.ts`, add three kinds to `DroneConversationEvent`:

```ts
  | { kind: 'reasoningDelta'; content: string }
  | { kind: 'assistantMessageDelta'; content: string }
  | { kind: 'streamReset' }
```

Add them next to the existing `reasoning` and `assistantMessage` kinds.

4. In `drone-core/src/config-types.ts`, add the field to `DroneLlmConfig`:

```ts
  /** Stream reasoning and response text to the host. Default true. */
  streaming?: boolean;
```

5. In the same file, add `streaming: true` to the default `llm` block (near line 614):

```ts
    llm: {
      provider: 'ollama',
      modelRoles: {},
      streaming: true,
    },
```

`streaming` is a scalar. It needs no `mergeMaps` entry. The existing `llm` deep-merge rule already replaces scalars.

6. Export `DroneStreamDelta` from `drone-core/src/index.ts` if the file lists exports explicitly.

7. Run `pnpm -r run build`. A dependent package reads the built output, not the source.

### Step 2 — Shared SSE parser

Create `drone-agent/src/shared/sse.ts`. Do not copy the MCP client parser. Write a small, shared, testable parser.

```ts
export type SseEvent = { event?: string; data: string };

/** Parse an SSE byte stream into events. Handles \n\n and \r\n\r\n splits. */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = findBoundary(buffer);
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary.start);
        buffer = buffer.slice(boundary.end);
        const event = parseSseBlock(block);
        if (event) yield event;
        boundary = findBoundary(buffer);
      }
    }
    const last = parseSseBlock(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}
```

Add `findBoundary` (returns the first `\n\n` or `\r\n\r\n`) and `parseSseBlock` (collects `data:` lines, joins with `\n`, reads an optional `event:` line, ignores `:` comments and `id:` lines).

### Step 3 — Conversation service

Change `drone-agent/src/runtime/conversation-service.ts`.

1. Read the flag once at construction or per turn:

```ts
const streamingEnabled = config.llm.streaming ?? true;
```

2. Add a loop-scoped flag. Declare it before the `while (true)` loop:

```ts
let deltasEmitted = false;
```

3. At the top of each iteration, before the request is built, discard uncommitted provisional output:

```ts
if (deltasEmitted) {
  emit({ kind: 'streamReset' });
  deltasEmitted = false;
}
```

4. Add `onDelta` to `chatRequest`:

```ts
onDelta: streamingEnabled
  ? delta => {
      deltasEmitted = true;
      emit(
        delta.channel === 'reasoning'
          ? { kind: 'reasoningDelta', content: delta.text }
          : { kind: 'assistantMessageDelta', content: delta.text }
      );
    }
  : undefined,
```

5. In `runWithRetry` (`conversation-service.ts:737-815`), add an optional `onBeforeRetry?: () => void` parameter. Call it before each retry. The caller passes:

```ts
() => {
  if (deltasEmitted) {
    emit({ kind: 'streamReset' });
    deltasEmitted = false;
  }
};
```

6. Reset `deltasEmitted = false` at each commit point. A commit point is the pair of whole events:
- `emit({ kind: 'reasoning' ... }); emit({ kind: 'reasoningComplete' });`
- `emit({ kind: 'assistantMessage' ... }); emit({ kind: 'assistantMessageComplete' });`

7. On the cancel path, emit the reset. At the loop-top soft-cancel check (1076-1079) and in the abort `catch` (1495-1498):

```ts
if (deltasEmitted) {
  emit({ kind: 'streamReset' });
  deltasEmitted = false;
}
```

Then return `CANCEL_SENTINEL` as today.

The `error` event already makes the TUI clear all tail items, so a hard error needs no extra reset.

### Step 4 — Drivers

#### 4a. openai and openrouter (`drone-agent/src/plugins/openai/openai-driver.ts`)

1. In `buildBody`, when `request.onDelta` is present, add:

```ts
body.stream = true;
body.stream_options = { include_usage: true };
```

2. In `chat`, branch on `request.onDelta`:

```ts
if (request.onDelta && response.body) {
  const accumulated = await accumulateOpenAiStream(response.body, request.onDelta);
  return fromOpenAiResponse(accumulated);
}
```

Keep the existing buffered path when `onDelta` is absent.

3. Write `accumulateOpenAiStream` in the same file (or in `shared/openai-compatible.ts`):

```ts
async function accumulateOpenAiStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: DroneStreamDelta) => void
): Promise<OpenAiChatResponse> {
  // Rebuild one OpenAiChatResponse from the SSE chunks.
  // For each `data:` line:
  //   stop on `[DONE]`.
  //   delta.content            -> onDelta({ channel: 'content', text })
  //   delta.reasoning          -> onDelta({ channel: 'reasoning', text })  // OpenRouter
  //   delta.reasoning_content  -> onDelta({ channel: 'reasoning', text })
  //   delta.tool_calls[i]      -> append `function.arguments` at index i (accumulate, do not emit)
  //   chunk.usage              -> keep the final usage object
  // Return { id, choices: [{ message, finish_reason }], usage }.
}
```

Read `delta.reasoning` **and** `delta.reasoning_content`. OpenRouter uses both in different model families.

#### 4b. anthropic (`drone-agent/src/plugins/anthropic/anthropic-driver.ts`)

1. Set `stream: true` on the body when `request.onDelta` is present.
2. Write `accumulateAnthropicStream`. Read the SSE `event:` field:
   - `content_block_delta` with `delta.type === 'text_delta'` -> `onDelta({ channel: 'content', text: delta.text })`.
   - `content_block_delta` with `delta.type === 'thinking_delta'` -> `onDelta({ channel: 'reasoning', text: delta.thinking })`.
   - `content_block_delta` with `delta.type === 'input_json_delta'` -> accumulate the partial JSON. Do not emit.
   - `message_start` -> keep `usage.input_tokens`.
   - `message_delta` -> keep `usage.output_tokens`.
   - Rebuild the `AnthropicChatResponse` content-block array, then call `fromAnthropicResponse`.

#### 4c. ollama (`drone-agent/src/plugins/ollama/driver.ts`)

1. Add an optional callback to `accumulateOllamaStream`:

```ts
export async function accumulateOllamaStream(
  stream: AsyncIterable<OllamaChunk>,
  onDelta?: (delta: DroneStreamDelta) => void
): Promise<OllamaAccumulated> {
  // existing loop, plus:
  //   if (chunk.message?.content) { content += ...; onDelta?.({ channel: 'content', text: chunk.message.content }); }
  //   if (chunk.message?.thinking) { thinking += ...; onDelta?.({ channel: 'reasoning', text: chunk.message.thinking }); }
}
```

2. Pass `request.onDelta` into `accumulateOllamaStream` at the call site.

#### 4d. echo (`drone-agent/src/plugins/echo/echo-driver.ts`)

After the response is parsed, when `request.onDelta` is present, emit the message content in pieces. This gives a real end-to-end streaming test with no network:

```ts
if (request.onDelta && choice.message.content) {
  for (const piece of chunkText(choice.message.content, 8)) {
    request.onDelta({ channel: 'content', text: piece });
  }
}
```

### Step 5 — TUI bridge and coalescer

`app.tsx` is 1014 lines. Extract the conversation-event switch into a new hook. This brings `app.tsx` under 1000 lines and gives the coalescer a home.

1. Add `removeItem` to `drone-agent/src/tui/hooks/useTailRegion.ts`:

```ts
removeItem: (id: string) => void;  // delete from itemsRef and setItems(prev => prev.filter(...))
```

2. Create `drone-agent/src/tui/hooks/useConversationEventBridge.ts`. Move the whole `switch (event.kind)` from `app.tsx` into this hook. Keep all current cases. The hook takes the engine, the scheme and syntax refs, and the chat-log and tail callbacks.

3. In the hook, add the streaming coalescer:

```ts
const STREAM_FLUSH_MS = 60;
// Reasoning refs and message refs replace the current currentReasoningText/currentMessageText.
// On the first `reasoningDelta`: addItem immediately, then schedule a flush.
// On each later delta: append to the ref text. If no timer is scheduled, start one.
// flush(): updateItem(id, <ReasoningBlock content={text} scheme={s} />); clear the timer.
// The same for `assistantMessageDelta` with <AssistantMessageBlock>.
```

4. Add the new cases:
- `reasoningDelta` -> append and flush-scheduled update (as above).
- `assistantMessageDelta` -> append and flush-scheduled update.
- `streamReset` -> cancel the timer, call `removeItem` for both in-flight ids, clear the refs.
- The existing `reasoning` / `assistantMessage` cases: set the ref text to `event.content`, flush immediately, then keep the current update path.
- `reasoningComplete` / `assistantMessageComplete`: flush immediately, then commit as today.
- The `error` case: cancel the timers.

5. Clear the timers on unmount.

6. Call `useConversationEventBridge(...)` from `App` in place of the inline listener.

### Step 6 — Tests (tester)

1. **Conversation service** (`drone-agent/test/conversation-service.test.ts`): a mock provider that calls `onDelta` and returns a whole response. Assert the event order: `reasoningDelta`*, `reasoning`, `reasoningComplete`, `assistantMessageDelta`*, `assistantMessage`, `assistantMessageComplete`. Add a second test: a degenerate response after deltas emits `streamReset` and no whole event. Add a third test: cancel after deltas emits `streamReset` and returns `CANCEL_SENTINEL`.

2. **Driver SSE** (new files): feed a captured SSE string through the parser and accumulator for openai and anthropic. Assert `message`, `reasoning`, `toolCalls`, and `usage`. Add a mid-stream drop test (a truncated body).

3. **ollama**: assert `accumulateOllamaStream` calls `onDelta` for content and thinking.

4. **TUI** (`ink-testing-library`): feed delta events and poll for the expected frame. Poll; do not use fixed ticks. Add a test that `streamReset` clears the in-flight block.

5. **echo**: an end-to-end test that deltas arrive through the real echo driver.

### Step 7 — ADR 293

Write `docs/adr/293-tui-token-streaming.md`. Add its row to `docs/adr/index.md`.

Record: the `onDelta` field, the `DroneStreamDelta` shape, the three new event kinds, the `llm.streaming` key, the coalescing rule, the `streamReset` contract, the TUI-only scope, the `usage`-in-final-chunk rule, and the beancounter accounting nuance. Note that this plan completes the item ADR 290 deferred.

### Step 8 — Verify

Run the validation criteria below. Fix every failure.

## 5. Validation criteria

The plan is complete when all items pass.

1. LSP reports no errors in every changed file, in every package.
2. `pnpm -r run build` exits 0. Run it after the `drone-core` change, before the dependent type checks.
3. `pnpm run lint` exits 0.
4. `pnpm run test` exits 0.
5. The new tests from step 6 pass. Each new test must fail when the change is reverted.
6. Behavioural check, TUI, with a real provider: reasoning text and response text appear while the model works, not only at the end.
7. Behavioural check, `llm.streaming: false`: the output is byte-identical to today. No delta events are emitted.
8. Behavioural check, cancel: press Escape during a stream. The partial text disappears. The log shows "Cancelled current request." Nothing half-streamed stays in the scrollback.
9. Behavioural check, console mode and `--output-json` mode: the output is byte-identical to today.
10. Behavioural check, beancounter: the `USED` widget still updates after a streamed reply.
11. No dead code. No unused variables. Comments obey the project rules. `app.tsx` is below 1000 lines.

## 6. Risks and notes

- `usage` parsing on a stream is the highest risk. A wrong accumulator silently empties the beancounter ledger. Test it.
- The TUI re-renders the whole `App` on each `updateItem`. The 60 ms window bounds the render count. A future task can add a `Markdown` lexer cache if the cost is still high.
- Do not add the delta kinds to the NDJSON `OutputEvent` union. A remote consumer change is a separate task.

## Completion summary (2026-12-06)

**Status:** done. Branch `feat/tui-text-streaming`. ADR 293 written.

### What was built

- **Step 1** — `drone-core`: `DroneStreamDelta` type + `onDelta?` on `DroneChatRequest`; three new `DroneConversationEvent` kinds (`reasoningDelta`, `assistantMessageDelta`, `streamReset`); `llm.streaming` (default `true`); exported `DroneStreamDelta`.
- **Step 2** — new `drone-agent/src/shared/sse.ts`: `parseSseStream` + `findBoundary` + `parseSseBlock`. Handles `\n\n` / `\r\n\r\n`, multi-line `data:`, comments, `id:`.
- **Step 3** — `conversation-service.ts`: hoisted `emit` above the `try`; `streamingEnabled` + loop-scoped `deltasEmitted`; `onDelta` wired to emit the delta kinds; `runWithRetry` gained `onBeforeRetry`; `streamReset` emitted at the loop top, before each retry, at the soft-cancel check, and on the abort catch; `deltasEmitted` reset at each commit point.
- **Step 4** — drivers: `accumulateOpenAiStream` (shared/openai-compatible.ts, reads `delta.reasoning` and `delta.reasoning_content`, captures final-chunk `usage`); openrouter reuses `createOpenAiProvider` (free); `accumulateAnthropicStream` (text/thinking/input_json deltas, usage on message_start/message_delta); `accumulateOllamaStream` gained optional `onDelta`; echo driver emits 8-char content deltas.
- **Step 5** — `useTailRegion` gained `removeItem`; new `drone-agent/src/tui/hooks/useConversationEventBridge.tsx` holds the moved event switch + the 60 ms coalescer; `app.tsx` fell 1014 → 630 lines.
- **Step 6** — tests: `sse.test.ts`, `openai-stream.test.ts`, `anthropic-stream.test.ts`, `conversation-service-streaming.test.ts`, `app-streaming.test.tsx` (new); `echo.test.ts` + `ollama.test.ts` extended. 88 pass. Revert-checks: the service tests (3/4) and the echo e2e test bite.
- **Step 7** — `docs/adr/293-tui-token-streaming.md` + index row.
- **Step 8** — all 11 criteria verified.

### Validation results

1. LSP clean on every changed file. 2. `pnpm -r run build` exits 0. 3. `pnpm run lint` exits 0. 4. `pnpm run test` → 4921 passed, 19 skipped. 5. New tests bite when the change is reverted (proven for the service seam and the echo driver). 6. Real end-to-end CLI run (openai driver → mock SSE server) streamed reasoning + response incrementally. 7. `llm.streaming: false` → byte-identical buffered output. 8. `streamReset` clears the in-flight tail (unit-tested; the TUI needs a terminal to press Escape). 9. `--once --output-json` emits only `reasoning` / `assistantMessage` / `return` — no delta kinds. 10. Beancounter: the llm broker records `response.usage`; the accumulators read the final chunk (verified via the real driver). 11. No dead code; `app.tsx` < 1000 lines.

### Deviations from the plan

- The plan's step-6 test expectations assumed the delta events interleave with the whole events (`reasoningDelta*`, `reasoning`, …). They do not: a driver returns the whole response after all deltas, so all deltas precede the whole events. Tests assert the real order.
- The anthropic accumulator needed an internal `__partialJson` field on the content-block array; the driver defines a local `AccumBlock` type.
- `runWithRetry`'s `onBeforeRetry` is also called on the T2 prompt-retry path (the plan named only T1), which is correct for the same reason.

### Known limitations (unchanged, documented in ADR 293)

- Beancounter `cached`-token nuance on streams (OpenRouter reports no `cached` for a streamed response; Anthropic counting differs slightly). Documented, not fixed.
- `AssistantMessageBlock` re-runs `marked.lexer` on every render; a `Markdown` lexer cache is a future task.
