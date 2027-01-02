---
tags: [decision, drone-agent, drone-core, shutdown, llm, ollama, librarian]
related:
  [
    282-stale-agent-reaping-and-abnormal-exit.md,
    264-shutdown-hardening.md,
    160-unified-llm-error-retry-semantics.md,
  ]
---

# ADR 290: Abortable LLM calls and turn backstop

**Status**: Implemented (branch `fix/librarian-ingest-abort`, 2026-12-05)

## Context

The librarian ingest runs as a one-shot agent:

```
drone-agent --output-json --once --persona coordinator-wiki-librarian
```

The catch-up script runs this command under `timeout -k 10 $LIBRARIAN_TIMEOUT_SECS`.

On the timeout, `timeout` sends SIGTERM. The `runJsonMode` handler (ADR 282, D6)
calls `runtime.cancelCurrentRequest()`. That call only set a `cancelled` flag. The
conversation loop reads the flag between rounds. The in-flight `provider.chat()`
was never interrupted. The turn could therefore not settle inside the 10 s grace
of `timeout -k`. `timeout` escalated to SIGKILL (exit 137). No `onShutdown` hook
ran, so the agent sent no `DELETE /agents/:id`. The session stranded in
`processing`. Catch-up then retried the same oversized session for ever.

## Decision

### D1 — AbortSignal on the chat request

`DroneChatRequest` (`drone-core/src/provider-types.ts`) gains an optional
`signal?: AbortSignal`. The field is additive and optional, like the other
broker-enriched trailing fields. The signal is threaded end to end, from the
conversation service to the provider driver.

### D2 — The conversation service owns a per-turn AbortController

The conversation service owns one `AbortController` per turn.
`cancelCurrentRequest()` sets `cancelled = true` and also aborts the controller.

An in-flight chat that fails because of the abort is caught in `sendUserMessage`
and returns `CANCEL_SENTINEL`. The abort is treated as a cancellation, so no new
error type is introduced and the run modes do not change how they read the
result. The turn's `finally` then resets the per-turn cancel state
(`cancelled = false; activeTurnAbort = undefined;`), where the between-rounds
path resets `cancelled` at the loop top instead, so a subsequent turn is not
swallowed.

The discriminator is `controller.signal.aborted`, not an error-name match. A
driver may throw an `AbortError`, or a plain `Error`, or wrap the cause.

### D3 — The ollama driver streams

The ollama driver moves to `stream: true`. It collects the chunks with
`accumulateOllamaStream`, which rebuilds one response. The ollama SDK honours an
`AbortSignal` only when the call streams.

### D4 — A force-settle backstop

A 3 s force-settle backstop, `createAbortBackstop` with `ABORT_BACKSTOP_MS`, is
wired into all four run modes. The backstop never calls `process.exit`. It
resolves to `CANCEL_SENTINEL` and unwinds, so `onShutdown` can run.

- `runJsonMode` (`--once`) exits with `process.exitCode = 1` on cancel.
- The persistent modes (`runJsonListenMode`, `runInteractiveLoop`) do not exit on
  cancel. They keep running.
- `runSwarmListenMode` gets the cancel call but no backstop. Its mode body awaits
  a keepalive, not a turn.

### D5 — The HTTP drivers forward the signal

The openai/openrouter driver and the anthropic driver forward the signal to
`fetch`.

### Scope

This ADR covers the agent side only. The hook-side retry cap and backoff, and
kickoff splitting, are a coordinator-host problem. They are deliberately out of
scope.

## Consequences

- A SIGTERM to a one-shot librarian agent now aborts the in-flight LLM call. The
  turn settles inside the 10 s grace. `onShutdown` runs. The agent sends
  `DELETE /agents/:id`.
- A driver that ignores the signal is covered by the 3 s backstop. The turn still
  unwinds, and the run still settles.
- The ollama driver sends `stream: true`. The accumulator then re-normalizes the
  accumulated chunks to the existing response shape: the driver still maps
  `response.message.content`, `thinking`, and `tool_calls`, and the prompt/eval
  counts, exactly as before. The `tool_calls` mapping still relies on a type cast,
  so the normalization does not preserve types perfectly.
- **Known limitation.** The retry-backoff `setTimeout` in `llm-retry.ts` is
  signal-unaware. The 3 s backstop covers that window.

## Related

Amends ADR [282](282-stale-agent-reaping-and-abnormal-exit.md) decision D6: the
handler now aborts the in-flight request, and a backstop force-settles the turn.

- [282-stale-agent-reaping-and-abnormal-exit](282-stale-agent-reaping-and-abnormal-exit.md) — the one-shot signal handler and exit code 1
- [264-shutdown-hardening](264-shutdown-hardening.md) — shutdown hooks, watchdog, SIGKILL escalation
- [160-unified-llm-error-retry-semantics](160-unified-llm-error-retry-semantics.md) — the retry path whose backoff timer stays signal-unaware
