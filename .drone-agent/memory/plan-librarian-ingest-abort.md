---
key: plan-librarian-ingest-abort
tags:
  - plan
  - drone-agent
  - drone-core
  - abort
  - sigterm
  - shutdown
  - ollama
  - streaming
  - librarian
  - ingest
  - done
created: 2026-12-05T21:03:12.819Z
updated: 2026-12-05T22:09:03.445Z
---

# Plan: Abortable LLM Calls — Break the Librarian Ingest Loop

## Status

DONE 2026-12-05. Executed on branch `fix/librarian-ingest-abort`.
Card: `c_59b9ea4e-bd19-4f7e-92d9-f444b0357430` on the "Swarm Memory Management" board.

All 8 steps delivered. Gates: `pnpm -r run build` 0, `pnpm run lint` 0,
`pnpm run test` 0 (4896 pass / 19 skip), LSP clean. ADR 290 written.

A strict review (Step 8) found one BLOCKER the plan did not anticipate: the abort
path returned CANCEL_SENTINEL from the `catch` without reaching the loop-top flag
reset, so `cancelled` leaked across turns and the NEXT sendUserMessage was silently
swallowed (regressed TUI ESC/`/cancel` and swarm steer; the `--once` target path was
unaffected). Fixed by resetting `cancelled = false; activeTurnAbort = undefined;` in
`sendUserMessage`'s `finally`, with a discriminating regression test ("does not leak
the cancel flag into the next sendUserMessage after an abort"). Also fixed: ollama
`stream: true` is now asserted by a test + `accumulateOllamaStream` has unit tests;
openai/anthropic now fail fast on `signal?.aborted` before wrapping in DroneLlmError
(avoids a spurious error event / retry prompt on cancel); dropped the `unknown[]` cast
in the ollama normalization by typing with the SDK `ToolCall`; ADR 290 wording corrected.

## What this feature is

The librarian ingest runs as a one-shot agent:

```
drone-agent --output-json --once --persona coordinator-wiki-librarian
```

The session-end hook runs this agent under `timeout -k 10 $LIBRARIAN_TIMEOUT_SECS`.
When the run goes past the budget, `timeout` sends SIGTERM. The `runJsonMode` signal
handler catches SIGTERM and calls `runtime.cancelCurrentRequest()`. This call only sets
a `cancelled` flag. The code reads the flag between loop rounds. The code never stops the
in-flight LLM call. So the turn cannot end inside the 10 s grace. `timeout -k` then sends
SIGKILL (exit 137). The agent never runs `onShutdown`, so it never sends
`DELETE /agents/:id`. The session stays in `processing` until the hourly sweep. Then
catch-up retries the same large session. The loop repeats for ever.

## Why we implement it

We make the in-flight LLM call abortable. Then the SIGTERM path can settle the turn,
run `onShutdown`, and deregister inside the grace period. We also add a 3 s backstop. The
backstop ends the wait even if a driver cannot abort. Together these changes break the
loop.

## Scope

IN scope — agent side only:

- `drone-core`: add `signal` to the chat request type.
- `drone-agent` runtime: thread the signal, add the per-turn controller, add the backstop.
- `drone-agent` drivers: ollama (streaming), openai/openrouter, anthropic.
- New unit tests. New ADR (290).

OUT of scope (do not implement):

- The hook-side safety net. The card option 2 (catch-up per-session retry cap or backoff,
  or a non-hot-retry state) is a coordinator-host problem. Leave it alone.
- Kickoff splitting (card option 3). This is a data and operations change.
- The live host scripts (`~/.drone-swarm-memory/bin/*`, `~/.drone-swarm-memory/env`,
  `~/.drone-coordinator/config.json`). These are hand-maintained and not in this repo.
- Partial-text streaming events in the TUI. This plan makes the ollama transport stream,
  but it does not emit partial text. That is a later feature.
- The other `provider.chat()` call sites (compaction summarize, image describer, persona
  wizard, mcp server-description, session-import). They stay as they are.

## Decisions (locked)

- **D1** Primary fix: thread an `AbortSignal` end to end. The ollama driver must stream,
  because the ollama SDK honours a signal only when `stream: true`.
- **D2** Backstop: a 3 s force-settle timer, in all four run modes, through a shared helper.
- **D3** Plan memory key `plan-librarian-ingest-abort`. Check it in on the current branch.
- **D4** The hook-side safety net is out of scope. See Scope.
- **D5** The ollama driver streams. It collects the chunks back into one response.
- **D6** `cancelCurrentRequest()` sets `cancelled = true` AND aborts the per-turn controller.
  A chat that fails because of this abort is caught and returns `CANCEL_SENTINEL`. This is
  the same result as a between-rounds cancel. No new error type.
- **D7** The backstop is 3 s. The `--once` mode (`runJsonMode`) exits with
  `process.exitCode = 1` when it sees `CANCEL_SENTINEL`. The JSON mode without `--once`
  (`runJsonListenMode`) is a persistent interface. It does NOT exit on cancel. It exits
  only on EOF or readline close. `runInteractiveLoop` is the same.
- **D8** The backstop helper is `createAbortBackstop` in `interactive.ts`. It never calls
  `process.exit`. It must unwind, so that `onShutdown` runs.
- **D9** Write ADR 290. It records the new `signal` field, the abort-is-cancellation rule,
  the ollama streaming change, and the 3 s backstop. It amends ADR 282 D6.
- **D10** The abort discriminator is `controller.signal.aborted`. Do not match the error name.
- **D11** The `cancelled` flag stays. It is the between-rounds check. The controller is the
  mid-call abort. Both fire on cancel.
- **D12** The broker needs no change. `enrichProvider` spreads `...request`.

## Order of execution

Do the steps in this order. Each step names the agent type and its dependencies.

---

### Step 1 — Add `signal` to the chat request type

**Agent:** coder. **Depends on:** nothing.

File: `drone-core/src/provider-types.ts`.

Add one optional field to `DroneChatRequest`:

```ts
export type DroneChatRequest = {
  model: string;
  messages: DroneChatMessage[];
  tools?: DroneToolDescriptor[];
  reasoningLevel?: DroneReasoningLevel;
  debug?: boolean;
  parameters?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  maxOutputTokens?: number;
  hasVision?: boolean;
  /**
   * Abort signal for the in-flight request. Optional and additive.
   * The conversation service aborts it when the host cancels the turn.
   */
  signal?: AbortSignal;
};
```

Then run `pnpm -r run build`. The dependent packages read `drone-core` from `dist/`.
Do this before any type check in `drone-agent`.

---

### Step 2 — Add the per-turn controller and the abort-is-cancellation rule

**Agent:** coder. **Depends on:** Step 1.

File: `drone-agent/src/runtime/conversation-service.ts`.

1. Near the other per-turn state (the `cancelled` flag), add:

```ts
let activeTurnAbort: AbortController | undefined;
```

2. In `sendUserMessage`, just after `turnInFlight = true`, create the controller:

```ts
turnInFlight = true;
const turnAbort = new AbortController();
activeTurnAbort = turnAbort;
```

3. Add the signal to the chat request. In the `chatRequest` object, add one line:

```ts
const chatRequest: DroneChatRequest = {
  model: currentModel,
  messages: await (async () => { /* unchanged */ })(),
  tools,
  reasoningLevel: effectiveReasoningLevel,
  debug: debugFlags.isEnabled('llm'),
  signal: turnAbort.signal,
};
```

4. Change `cancelCurrentRequest` to abort the controller:

```ts
cancelCurrentRequest: () => {
  cancelled = true;
  activeTurnAbort?.abort();
},
```

5. Add a `catch` clause to the `sendUserMessage` `try`. The `try` currently has only a
   `finally`. Add the `catch` before the `finally`:

```ts
} catch (err) {
  // An abort-induced failure is a cancellation, not an error. This is the
  // same result as a between-rounds cancel.
  if (turnAbort.signal.aborted) {
    return CANCEL_SENTINEL;
  }
  throw err;
} finally {
  turnInFlight = false;
  activeTurnAbort = undefined;
  // ... existing finally body unchanged ...
}
```

Note: on this path `completedNormally` stays false, so the finally does not drain the
queue. This matches the existing cancel behaviour.

Do not change `runWithRetry`. An abort raises a non-`DroneLlmError`, so `runWithRetry`
rethrows it immediately. The new `catch` then sees `signal.aborted`.

---

### Step 3 — Make the ollama driver stream

**Agent:** coder. **Depends on:** Step 1.

File: `drone-agent/src/plugins/ollama/driver.ts`.

1. Add an exported accumulator function. It collects stream chunks into one response:

```ts
export async function accumulateOllamaStream(
  stream: AsyncIterable<{
    message?: { content?: string; thinking?: string; tool_calls?: unknown[] };
    prompt_eval_count?: number;
    eval_count?: number;
  }>
): Promise<{
  message: { content: string; thinking: string; tool_calls?: unknown[] };
  prompt_eval_count?: number;
  eval_count?: number;
}> {
  let content = '';
  let thinking = '';
  let toolCalls: unknown[] | undefined;
  let promptEval: number | undefined;
  let evalCount: number | undefined;
  for await (const chunk of stream) {
    if (chunk.message?.content) content += chunk.message.content;
    if (chunk.message?.thinking) thinking += chunk.message.thinking;
    if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
      toolCalls = chunk.message.tool_calls;
    }
    if (typeof chunk.prompt_eval_count === 'number') promptEval = chunk.prompt_eval_count;
    if (typeof chunk.eval_count === 'number') evalCount = chunk.eval_count;
  }
  return {
    message: { content, thinking, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
    prompt_eval_count: promptEval,
    eval_count: evalCount,
  };
}
```

2. In `createOllamaProvider`, change the `chat` function. Read `signal` from the request.
   Call the SDK with `stream: true`. Attach the signal. Collect the stream:

```ts
chat: async ({
  model, messages, tools, reasoningLevel, debug, parameters, extra, signal,
}: DroneChatRequest) => {
  const options = buildOllamaOptions({ parameters, extra });
  const outboundMessages = messages.map(toOllamaMessage);
  // ... existing debug lines ...

  let response;
  try {
    const stream = await client.chat({
      model,
      messages: outboundMessages,
      tools: tools && tools.length > 0 ? toOllamaTools(tools) : undefined,
      think: mapReasoningLevel(reasoningLevel) as boolean | 'low' | 'medium' | 'high' | undefined,
      stream: true,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    });
    const onAbort = () => stream.abort();
    if (signal) {
      if (signal.aborted) stream.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      response = await accumulateOllamaStream(stream);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  } catch (error) {
    if (signal?.aborted) {
      // The host aborted the turn. Rethrow as-is so the caller fails fast.
      throw error;
    }
    // ... existing error mapping unchanged ...
  }
  // ... existing normalization of response.message / usage, unchanged ...
},
```

The normalization after the `try` stays the same. It reads `response.message.content`,
`response.message.thinking`, `response.message.tool_calls`, `response.prompt_eval_count`,
and `response.eval_count`. The accumulator produces exactly this shape.

---

### Step 4 — Add the signal to the openai and anthropic drivers

**Agent:** coder. **Depends on:** Step 1.

File: `drone-agent/src/plugins/openai/openai-driver.ts` (this file also serves openrouter).

1. Change `doFetch` to take and forward the signal:

```ts
const doFetch = async (
  body: OpenAiChatRequest,
  signal?: AbortSignal
): Promise<Response> => {
  return fetch(baseUrl + '/chat/completions', {
    method: 'POST',
    headers: buildHeaders(config),
    body: JSON.stringify(body),
    signal,
  });
};
```

2. In `chat`, pass `request.signal` to `doFetch`. Also pass it to
   `maybeToolRoutingRetry`, and pass it on to `doFetch` inside that helper.

File: `drone-agent/src/plugins/anthropic/anthropic-driver.ts`.

3. Read `signal` in `chat` and add it to the `fetch` options:

```ts
response = await fetch(baseUrl + '/v1/messages', {
  method: 'POST',
  headers: { /* unchanged */ },
  body: JSON.stringify(body),
  signal,
});
```

The echo driver is a test stub. It accepts and ignores the optional field. No change.

---

### Step 5 — Add the backstop helper and wire all four run modes

**Agent:** coder. **Depends on:** Step 2.

File: `drone-agent/src/interactive.ts`.

1. Add the helper next to `installSignalHandlers`:

```ts
export const ABORT_BACKSTOP_MS = 3000;

/**
 * A backstop for a cancelled turn. The signal handler calls `trigger()`.
 * If the turn does not settle inside `timeoutMs`, `race()` resolves to
 * CANCEL_SENTINEL, so the run mode unwinds and onShutdown can run.
 * It never calls process.exit.
 */
export function createAbortBackstop(timeoutMs: number = ABORT_BACKSTOP_MS): {
  trigger: () => void;
  race: <T>(work: Promise<T>) => Promise<T | string>;
  disarm: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolveSentinel: ((value: string) => void) | undefined;
  const sentinel = new Promise<string>(resolve => {
    resolveSentinel = resolve;
  });
  let armed = false;
  return {
    trigger: () => {
      if (armed) return;
      armed = true;
      timer = setTimeout(() => resolveSentinel?.(CANCEL_SENTINEL), timeoutMs);
      timer.unref();
    },
    race: <T>(work: Promise<T>) => Promise.race([work, sentinel]),
    disarm: () => {
      if (timer) clearTimeout(timer);
    },
  };
}
```

Import `CANCEL_SENTINEL` from `./runtime/conversation-service.js`.

2. `runJsonMode` (the `--once` one-shot):

```ts
const backstop = createAbortBackstop();
const removeSignalHandlers = installSignalHandlers(() => {
  runtime?.cancelCurrentRequest?.();
  backstop.trigger();
});

let response: string;
try {
  response = await backstop.race(
    conversation.sendUserMessage(task, conversationHandler)
  );
} catch (err) {
  // ... existing error path, unchanged ...
} finally {
  removeSignalHandlers();
  backstop.disarm();
}

if (response === CANCEL_SENTINEL) {
  ndjsonHandler({ kind: 'error', message: 'turn cancelled' });
  ndjsonHandler({ kind: 'return', result: '', error: 'cancelled', subagentId });
  process.exitCode = 1;
  return;
}
```

3. `runJsonListenMode` (persistent interface, no `--once`): create one backstop for the
   mode. Add `backstop.trigger()` to the signal handler. Wrap the per-turn await. On
   `CANCEL_SENTINEL`, do not emit the assistant message:

```ts
const response = await backstop.race(
  conversation.sendUserMessage(message, conversationHandler)
);
if (response !== CANCEL_SENTINEL) {
  ndjsonHandler({ kind: 'assistantMessage', content: response });
}
ndjsonHandler({ kind: 'turnComplete' });
```

Do NOT set `process.exitCode` here. The loop ends only when the readline closes.

4. `runInteractiveLoop`: same pattern. Wrap the await. Ignore the sentinel return value.

```ts
await backstop.race(conversation.sendUserMessage(line));
```

5. `runSwarmListenMode`: add `runtime?.cancelCurrentRequest?.()` to the signal handler. Do
   not add a backstop. This mode awaits a keepalive, not a turn.

```ts
const runtime = engine.getCapability<{ cancelCurrentRequest?: () => void }>('runtime');
removeSignalHandlers = installSignalHandlers(() => {
  runtime?.cancelCurrentRequest?.();
  settle();
});
```

---

### Step 6 — Update the tests and add new tests

**Agent:** tester. **Depends on:** Steps 2, 3, 4, 5.

1. `drone-agent/test/ollama.test.ts` — the mocks return a plain object. The driver now
   streams. Update each `chat` mock to return an async iterator that yields one chunk with
   `done: true`. Example:

```ts
chat: vi.fn(async () => ({
  async *[Symbol.asyncIterator]() {
    yield { message: { role: 'assistant', content: 'ok' }, done: true };
  },
  abort: vi.fn(),
}))
```

2. `drone-agent/test/ollama.test.ts` — add a test. It asserts that an aborted signal calls
   `stream.abort()` and rejects.

3. `drone-agent/test/conversation-service.test.ts` — add a test. It asserts that a chat
   which rejects after `cancelCurrentRequest()` returns `CANCEL_SENTINEL`.

4. `drone-agent/test/json-mode-signal.test.ts` — add a test. A turn that never settles,
   plus a SIGTERM, must return from `runJsonMode` and set `process.exitCode = 1`. Use fake
   timers or a short backstop. Poll for the observable; do not use a fixed tick.

5. `drone-agent/test/json-listen-signal.test.ts` — add a test. A cancel settles the
   current turn, but the loop keeps running until the readline closes. Use the readline
   fake from the `faking-node-readline-promises-in-vitest-for-signal-tests` wiki page.

---

### Step 7 — Write ADR 290

**Agent:** coder. **Depends on:** Steps 1 to 6.

File: `docs/adr/290-abortable-llm-calls-and-turn-backstop.md` (the highest existing ADR
is 289). Add a row to `docs/adr/index.md`.

The ADR records:

- `signal?: AbortSignal` on `DroneChatRequest`, and the abort-is-cancellation rule.
- The per-turn `AbortController`, owned by the conversation service.
- The ollama driver moving to streaming, so the SDK honours the signal.
- The 3 s backstop, and the amendment to ADR 282 D6.
- The scope: agent side only. The hook-side retry cap is a coordinator-host problem.

---

### Step 8 — Check the work against the validation criteria

**Agent:** reviewer. **Depends on:** all steps.

Do every check in the Validation Criteria section below. Report the result of each check.
Do not mark the plan done until every check passes.

---

## Validation criteria

1. LSP reports no errors. Check every changed file, in every package.
2. `pnpm -r run build` passes with no errors. Run this after the `drone-core` change and
   before any type check in `drone-agent`.
3. `pnpm run lint` passes with no errors.
4. `pnpm run test` passes.
5. The new unit tests exist and pass:
   - an aborted signal aborts the ollama stream and rejects;
   - a chat that fails after `cancelCurrentRequest()` returns `CANCEL_SENTINEL`;
   - a turn that never settles, plus a signal, returns from `runJsonMode` and sets
     `process.exitCode = 1`;
   - a cancel in `runJsonListenMode` settles the turn and does not exit the loop.
6. Behavioural checks:
   - With a mock driver that ignores the signal, a SIGTERM to `runJsonMode` returns inside
     ~3 s and sets `process.exitCode = 1`.
   - With a driver that honours the signal, a SIGTERM returns as soon as the call rejects,
     and `onShutdown` runs.
   - The ollama driver sends `stream: true` and returns the same response shape as before.
7. No leftover `process.exit` in the backstop. The backstop unwinds only.
8. Dead code and unused variables are removed. Comments follow the project rules.

## Residual choices (made during planning)

- `runSwarmListenMode` gets `cancelCurrentRequest()` in its signal handler, but no backstop.
  It awaits a keepalive, not a turn.
- The retry backoff `setTimeout` in `llm-retry.ts` stays signal-unaware. The 3 s backstop
  covers that window. This is a known limitation.
- The existing `ollama.test.ts` mocks must change, because the driver now streams.

## Related

- Card `c_59b9ea4e-bd19-4f7e-92d9-f444b0357430`.
- ADR 282 (stale agent reaping), ADR 264 (shutdown hardening).
- Wiki: `librarian-timeout-still-fires-post-sigterm-fix-2026-12-01`,
  `drone-agent-universal-signal-handling-2026-10-26`,
  `faking-node-readline-promises-in-vitest-for-signal-tests`.