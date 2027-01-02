---
tags: [decision, gateway, control-api, injection, error-mapping, bug-fix]
related:
  [
    305-gateway-dispatch-error-containment.md,
    268-gateway-outbound-message-splitting.md,
    234-gateway-external-process-injection.md,
  ]
---

# 306 — The inject endpoint reports the true failure, and an oversize send is a 413

**Status**: Implemented

## Context

The `drone-gateway` control API serves `POST /inject`, the endpoint that posts an
external process's text into a conversation. Its catch block maps three typed
errors to honest status codes (404, 404, 403) and sends **every other error** to
a constant:

```ts
return reply.code(500).send({ ok: false, error: 'injection failed' });
```

The Matrix adapter (`matrix-js-sdk`) throws a `MatrixError` (which extends
`HTTPError`) that carries `httpStatus`, `errcode`, and `data.error`. A homeserver
size rejection carries `httpStatus: 413`, `errcode: 'M_TOO_LARGE'`, and
`data.error: 'Event too large'`. The constant `500` branch discards all of this.

An oversize send is a caller-fixable condition, not a server fault. A caller
cannot tell "your message is too big" from "the server broke", and the upstream
`errcode` and message are lost.

**Why now.** This defect hid the 2026-10-21 to 2026-11-02 bard delivery outage
for twelve days. During that outage, nineteen reports of about 28 KB each
received a `500 injection failed`-shaped response. The real `413` was available
only in `gateway.log`. Root-cause analysis took twelve days. A caller-visible
`413` would have made it a five-minute task.

This ADR is the **reporting** half of a pair. BUG-001 (the **containment** half)
is complete as ADR [305](305-gateway-dispatch-error-containment.md). ADR
[268](268-gateway-outbound-message-splitting.md) (outbound message splitting)
is complete.

## Decision

**D1 — The seam is the adapter.** The Matrix adapter translates a platform size
rejection into a new typed error, `MessageTooLargeError`, in
`drone-gateway/src/errors.ts`. The control API maps the type to `413`. The
control API does not know Matrix error shapes. The error shape is reusable by
the future Telegram and Slack adapters. This follows ADR
[268](268-gateway-outbound-message-splitting.md) ("the adapter owns the
platform's size reality").

**D2 — Recognition by duck-typing.** A module-level guard in
`src/adapters/matrix.ts` treats an error as oversize when `httpStatus === 413`
**or** `errcode === 'M_TOO_LARGE'`. The guard does not import `MatrixError`. The
test mock needs no new export. The guard survives an internal re-wrap of the
error by the SDK.

**D3 — Response body shape.** The `413` body is
`{ ok: false, error: <human string>, code: 'message_too_large', errcode?: <string> }`.
The `errcode` key is added only when the platform supplied a code.

**D4 — The generic `500` body carries the upstream message.** The body becomes
`{ ok: false, error: 'injection failed: <err.message>' }`. The stable
`injection failed` marker stays.

**D5 — Scope is the size case only.** No `code` key is added to the other error
branches. The `code` key is available for the next branch that needs it.

**D6 — The reply path does not change.** A typed oversize error on a _reply_
still propagates into `runDispatch`'s catch and is logged (ADR 305). Only the
control API maps the type to a status code.

**D7 — The mapping is reactive.** The control API does not measure the text
against `maxMessageChars` before the send. It reports what the adapter raised.

## Consequences

- The caller can tell "too big" from "server broke": an oversize send is a
  `413` with `code: 'message_too_large'`.
- The upstream `errcode` is preserved in the response body, so a caller sees
  `M_TOO_LARGE` without reading `gateway.log`.
- The generic `500` now names the cause (`injection failed: <message>`), so a
  masked fault is diagnosable from the response alone.
- Future adapters (Telegram, Slack) reuse `MessageTooLargeError`, so the
  control API needs no per-platform knowledge.
- Six tests cover the defect: three adapter-side (a `413` maps to a typed error
  with code and message; an errcode-only rejection maps; a non-size rejection
  does not) and three control-API-side (the typed error maps to `413` with
  `code` and `errcode`; a missing code omits `errcode`; the generic `500`
  carries the upstream message). The adapter and control-API tests fail when the
  matching source change is reverted, so they discriminate.

## Related

- [305-gateway-dispatch-error-containment](305-gateway-dispatch-error-containment.md)
  — the containment half of the same incident family; it stops a failed send
  from killing the process, this ADR reports why the send failed
- [268-gateway-outbound-message-splitting](268-gateway-outbound-message-splitting.md)
  — the size half; it splits an oversized message below the platform cap, this
  ADR reports the residual rejection honestly
- [234-gateway-external-process-injection](234-gateway-external-process-injection.md)
  — the `POST /inject` endpoint this ADR changes the error responses of
