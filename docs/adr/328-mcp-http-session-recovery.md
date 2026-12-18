---
tags:
  [
    decision,
    drone-agent,
    mcp,
    http,
    transport,
    session,
    recovery,
    bugfix,
    adr,
  ]
related:
  [
    decisions/050-mcp-client-session-id-iserror.md,
    decisions/054-mcp-http-sse-stream-delete.md,
    decisions/060-mcp-sse-reconnect-stdio-respawn.md,
  ]
---

# 328: Recover the streamable-HTTP MCP session on a 404

**Status**: Implemented (2026-12-17) · **Branch**: `rc/beta-1`

**Summary**: A streamable-HTTP MCP server that restarts (or expires a session) answers 404 to every request carrying the old `mcp-session-id`. The client had no 404 handling — `if (!response.ok) throw` — so the stale id was never cleared and every call failed for the remaining life of the process. Restarting an MCP server therefore silently bricked every already-connected agent. This ADR adds a once-per-request recovery that re-initializes the session without the dead id and retries.

## Context

The streamable-HTTP transport captures the server-issued `Mcp-Session-Id` at `initialize` ([[decisions/050-mcp-client-session-id-iserror]]) and echoes it on every later request. The id is server-side state: a server restart, or a garbage-collected session, invalidates it. The spec answer for a request carrying an unknown session id is HTTP 404.

Measured 2026-12-17 against a local openHAB MCP container: after a container restart the agent 404'd on every tool call while a direct `curl` with a fresh `initialize` worked, and `grep -n 404 client.ts` returned zero hits. The stdio transport already respawns a crashed child ([[decisions/060-mcp-sse-reconnect-stdio-respawn]]); the HTTP transport had no equivalent, and a 404 is not a transient status the retry loop handled.

## Decision

**D1 — Recover once per failed request.** In the HTTP `request()` path, after the first `sendOnce()`: if the response is `404` **and** the attempt actually carried a session id **and** the method is not `initialize`, run `reinitializeSession()` and replay the request once against the fresh session.

**D2 — Recovery is a fresh `initialize` without the dead header.** `reinitializeSession()` clears the module-level `sessionId` **first** (the recovery request must not carry it, or the server answers 404 again and a bad session cannot be told from a broken endpoint), sends `initialize` with the same capabilities/clientInfo the initial connect uses, adopts the new `mcp-session-id` from the response, then replays `notifications/initialized` so the new session is not left half-initialized (some servers refuse tool calls otherwise).

**D3 — A session-less 404 must NOT recover.** Recovery fires only when the failed request actually presented a session id. A 404 on a session-less request is a genuine routing error; recovering there would mask a misconfiguration behind a pointless re-init loop. The attempt's id is captured as `attemptedSessionId` immediately before `sendOnce()`.

**D4 — `initialize` is excluded.** A 404 from `initialize` cannot be a stale session (`initialize` carries no session header), so excluding it prevents a failing handshake from recursing.

**D5 — Concurrent callers share one in-flight re-initialization.** `reinitializingPromise` dedupes: a second caller awaiting recovery joins the first rather than starting its own `initialize`, and the promise is cleared in a `finally`.

**D6 — A failed recovery throws a diagnosable error.** If the re-`initialize` answers non-ok, or returns no `mcp-session-id`, `reinitializeSession()` throws `session recovery failed: …` naming the stale id and the status — the caller surfaces a real error rather than looping silently.

**D7 — Recovery is reported on the stream-error channel.** A success calls `options.onStreamError('session recovered after 404 (new session …)')`, so the recovery is visible in the connection state.

## Alternatives considered

- **Treat 404 as transient and retry the same request.** Rejected: the stale id is the cause, so an identical retry 404s again.
- **Recover on any 404.** Rejected: it would mask a genuine routing error (a wrong URL or a misconfigured path) behind a re-init loop, and it would recurse when `initialize` itself fails.
- **Tear down and rebuild the whole connection.** Rejected as heavier than needed: the URL, headers, and auth state are unchanged, so re-establishing the JSON-RPC session is sufficient and keeps the `SaSSE`/GET-stream wiring intact.

## Consequences

- A restarted (or session-expired) HTTP MCP server recovers transparently: the next call re-initializes and succeeds, instead of the process failing every call until restart.
- A genuinely broken endpoint still fails loudly with a diagnosable error, once per request.
- The static `headers`/OAuth path is untouched — recovery reuses `buildHeaders()`.
- Files: `drone-agent/src/plugins/mcp/client.ts` (the `reinitializeSession()` helper and the `404` branch in the request loop). Tests: three cases in `drone-agent/test/mcp-client.test.ts` — the 404-then-recover path (asserting the re-init carries no session header, the handshake replays, and the retry carries the new id), the session-less 404 that must NOT recover, and a failing recovery surfacing a diagnosable error.
