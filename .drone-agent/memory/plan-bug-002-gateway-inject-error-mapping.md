---
key: plan-bug-002-gateway-inject-error-mapping
tags:
  - plan
  - drone-gateway
  - injection
  - control-api
  - error-mapping
  - 413
  - bug-002
created: 2026-12-09T21:23:47.231Z
updated: 2026-12-09T21:34:16.001Z
---

# Plan — BUG-002: report the true inject failure, and map an oversize send to 413

## Summary

This plan repairs a diagnostic defect in the `drone-gateway` control API. The
`POST /inject` endpoint sends a generic `500 { ok:false, error:'injection failed' }`
response for every error it does not know. A Matrix homeserver size rejection
(`413 M_TOO_LARGE`) is a caller-fixable condition. Today the caller sees only an
opaque `500`. The caller cannot tell "your message is too big" from "the server
broke". The upstream `errcode` and message are lost.

This plan makes the endpoint report the true failure. It gives an oversize send a
`413` response with the upstream `errcode` in the body.

This plan is the reporting half of a pair. BUG-001 (the containment half) is
complete as ADR 305. ADR 268 (outbound message splitting) is complete.

**Why now.** This defect hid the 2026-10-21 to 2026-11-02 bard delivery outage for
twelve days. During that outage, nineteen reports of about 28 KB each received a
`500 injection failed`-shaped response. The real `413` was available only in
`gateway.log`. Root-cause analysis took twelve days. A caller-visible `413` would
have made it a five-minute task.

## Root cause

`drone-gateway/src/control-api/server.ts`, `POST /inject` catch block. The block
maps three typed errors and sends everything else to a constant `500`. The Matrix
adapter (`matrix-js-sdk`) throws a `MatrixError` (it extends `HTTPError`) with
`httpStatus`, `errcode`, and `data.error`. A size rejection carries
`httpStatus: 413`, `errcode: 'M_TOO_LARGE'`, and `data.error: 'Event too large'`.
The `500` branch discards all of this.

## Locked design decisions

- **D1 — The seam is the adapter.** The Matrix adapter translates a platform size
  rejection into a new typed error, `MessageTooLargeError`, in
  `drone-gateway/src/errors.ts`. The control API maps the type to `413`. The
  control API does not know Matrix error shapes. The error shape is reusable by
  the future Telegram and Slack adapters. This follows ADR 268 ("the adapter owns
  the platform's size reality").
- **D2 — Recognition by duck-typing.** A module-level guard in `matrix.ts` treats
  an error as oversize when `httpStatus === 413` OR `errcode === 'M_TOO_LARGE'`.
  The guard does not import `MatrixError`. The test mock needs no new export. The
  guard survives an internal re-wrap of the error by the SDK.
- **D3 — Response body shape.** The `413` body is
  `{ ok:false, error:<human string>, code:'message_too_large', errcode?:<string> }`.
  The `errcode` key is added only when the platform supplied a code.
- **D4 — The generic `500` body carries the upstream message.** The body becomes
  `{ ok:false, error:'injection failed: <err.message>' }`. The stable
  `injection failed` marker stays.
- **D5 — Scope is the size case only.** No `code` key is added to the other
  error branches. The `code` key is available for the next branch that needs it.
- **D6 — The reply path does not change.** A typed oversize error on a _reply_
  still propagates into `runDispatch`'s catch and is logged (ADR 305). Only the
  control API maps the type to a status code.
- **D7 — The mapping is reactive.** The control API does not measure the text
  against `maxMessageChars` before the send. It reports what the adapter raised.

## Files to change

| File                                            | Change                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `drone-gateway/src/errors.ts`                   | Add `MessageTooLargeError`.                                                |
| `drone-gateway/src/adapters/matrix.ts`          | Add the oversize guard and the translation in `sendMessage`.               |
| `drone-gateway/src/control-api/server.ts`       | Map `MessageTooLargeError` to `413`. Add the message to the generic `500`. |
| `drone-gateway/test/matrix-adapter.test.ts`     | Add adapter translation tests.                                             |
| `drone-gateway/test/control-api-server.test.ts` | Add control API mapping tests.                                             |
| `docs/adr/306-gateway-inject-error-mapping.md`  | New ADR.                                                                   |
| `docs/adr/index.md`                             | Add one row for ADR 306.                                                   |

No `CONTEXT.md` change. The glossary does not describe HTTP status codes.
No `src/inject/client.ts` change. That client already forwards the body `error`
string and the status code to the caller.

## Steps

### Step 1 — Add `MessageTooLargeError` to `src/errors.ts` (agent: coder; depends on: none)

Append this class to `drone-gateway/src/errors.ts`. Keep the existing three
classes unchanged.

```ts
export class MessageTooLargeError extends Error {
  constructor(
    readonly adapterId: string,
    readonly conversationId: string,
    readonly platformCode?: string,
    readonly platformMessage?: string
  ) {
    super(
      `Message too large for ${adapterId}/${conversationId}` +
        (platformMessage ? `: ${platformMessage}` : '') +
        (platformCode ? ` (${platformCode})` : '')
    );
    this.name = 'MessageTooLargeError';
  }
}
```

The `message` is the human string. Example:
`Message too large for matrix/!room:s: Event too large (M_TOO_LARGE)`.

### Step 2 — Translate the platform size rejection in `src/adapters/matrix.ts` (agent: coder; depends on: Step 1)

1. Add this import after the `split-message.js` import block:

```ts
import { MessageTooLargeError } from '../errors.js';
```

2. Add these two module-level helpers after the imports (before the
   `MatrixAdapterConfig` interface):

```ts
function isOversizeMatrixError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { httpStatus?: unknown; errcode?: unknown };
  return candidate.httpStatus === 413 || candidate.errcode === 'M_TOO_LARGE';
}

function oversizeDetails(err: unknown): {
  code?: string;
  message?: string;
} {
  const candidate = err as {
    errcode?: unknown;
    data?: { error?: unknown };
    message?: unknown;
  };
  const code =
    typeof candidate.errcode === 'string' ? candidate.errcode : undefined;
  const upstream = candidate.data?.error ?? candidate.message;
  const message = typeof upstream === 'string' ? upstream : undefined;
  return { code, message };
}
```

3. In `sendMessage`, add a `catch` clause between the existing `try` block and the
   `finally` block. The `try` body and the `finally` body do not change.

```ts
    } catch (err) {
      if (isOversizeMatrixError(err)) {
        const { code, message } = oversizeDetails(err);
        throw new MessageTooLargeError(this.id, conversationId, code, message);
      }
      throw err;
    } finally {
```

The existing test `propagates a mid-split send failure and still stops typing`
throws a plain `Error`. The guard returns `false` for a plain `Error`. That test
keeps its behaviour.

### Step 3 — Map the typed error in `src/control-api/server.ts` (agent: coder; depends on: Step 1)

1. Add `MessageTooLargeError` to the existing `../errors.js` import block.
2. Add this branch in the `POST /inject` catch block, after the
   `InjectionNotEnabledError` branch and before the generic `500` branch:

```ts
if (err instanceof MessageTooLargeError) {
  return reply.code(413).send({
    ok: false,
    error: err.message,
    code: 'message_too_large',
    ...(err.platformCode ? { errcode: err.platformCode } : {}),
  });
}
```

3. Replace the generic `500` branch. The current lines are:

```ts
logger.error({ err }, 'Injection failed');
return reply.code(500).send({ ok: false, error: 'injection failed' });
```

The new lines are:

```ts
const detail = err instanceof Error ? err.message : String(err);
logger.error({ err }, 'Injection failed');
return reply.code(500).send({
  ok: false,
  error: `injection failed: ${detail}`,
});
```

### Step 4 — Add adapter translation tests (agent: tester; depends on: Step 2)

Add a new `describe('oversize rejection mapping', ...)` block in
`drone-gateway/test/matrix-adapter.test.ts`, after the `outbound splitting`
block. Import `MessageTooLargeError` from `../src/errors.js`. Reuse the existing
`beforeEach` and the `makeStartedAdapter` helper (move or duplicate that helper
into the new block as needed). Add these tests:

1. `maps a 413 rejection to MessageTooLargeError with code and message`
   - Start an adapter with the default config.
   - Mock the send to reject:
     `mockSendHtmlMessage.mockRejectedValueOnce({ httpStatus: 413, errcode: 'M_TOO_LARGE', data: { error: 'Event too large' } })`.
   - Call `adapter.sendMessage('!test:matrix.org', 'hi')` and capture the error.
   - Assert the error is a `MessageTooLargeError`.
   - Assert `adapterId === 'matrix-1'`, `conversationId === '!test:matrix.org'`,
     `platformCode === 'M_TOO_LARGE'`, `platformMessage === 'Event too large'`.
   - Assert `message === 'Message too large for matrix-1/!test:matrix.org: Event too large (M_TOO_LARGE)'`.
   - Assert typing stopped: `mockSendTyping` was last called with
     `('!test:matrix.org', false, 0)`.

2. `maps an errcode-only rejection (no httpStatus)`
   - Reject with `{ errcode: 'M_TOO_LARGE' }` (no `httpStatus`).
   - Assert a `MessageTooLargeError`. Assert
     `message === 'Message too large for matrix-1/!test:matrix.org (M_TOO_LARGE)'`.
     This test discriminates the `||` in the guard.

3. `does not map a non-size rejection`
   - Reject with `{ httpStatus: 403, errcode: 'M_FORBIDDEN', data: { error: 'Forbidden' } }`.
   - Assert the error is NOT a `MessageTooLargeError`. Assert the raw error
     propagates.
     This test discriminates the guard signals.

### Step 5 — Add control API mapping tests (agent: tester; depends on: Step 3)

Add tests to `drone-gateway/test/control-api-server.test.ts`. Import
`MessageTooLargeError`. Use the existing `makeServer` helper.

1. `maps MessageTooLargeError to 413 with code and errcode`
   - `makeServer(() => { throw new MessageTooLargeError('matrix', '!room:s', 'M_TOO_LARGE', 'Event too large'); })`.
   - Assert `res.status === 413`.
   - Assert the body equals:
     `{ ok: false, error: 'Message too large for matrix/!room:s: Event too large (M_TOO_LARGE)', code: 'message_too_large', errcode: 'M_TOO_LARGE' }`.

2. `omits errcode when the platform supplied no code`
   - `makeServer(() => { throw new MessageTooLargeError('matrix', '!room:s', undefined, 'Event too large'); })`.
   - Assert `res.status === 413`.
   - Assert the body has `code: 'message_too_large'` and NO `errcode` key.
   - Assert `error === 'Message too large for matrix/!room:s: Event too large'`.

3. `carries the upstream message in the generic 500 body`
   - `makeServer(() => { throw new Error('boom'); })`.
   - Assert `res.status === 500`.
   - Assert the body equals `{ ok: false, error: 'injection failed: boom' }`.

### Step 6 — Write ADR 306 and the index row (agent: coder; depends on: Steps 1–3)

Create `docs/adr/306-gateway-inject-error-mapping.md`. Use this structure:

- Frontmatter: `tags: [decision, gateway, control-api, injection, error-mapping, bug-fix]`;
  `related: [305-gateway-dispatch-error-containment.md, 268-gateway-outbound-message-splitting.md, 234-gateway-external-process-injection.md]`.
- Title: `306 — The inject endpoint reports the true failure, and an oversize send is a 413`.
- `**Status**: Implemented`.
- Context: the constant `500` branch; the `413 M_TOO_LARGE` case; the twelve-day
  bard outage that the masking hid; the relation to ADR 305 and ADR 268.
- Decision: record D1 to D7 above.
- Consequences: the caller can tell "too big" from "server broke"; the `errcode`
  is preserved in the body; the generic `500` now names the cause; future
  adapters reuse `MessageTooLargeError`.
- Related: the three ADRs named above.

Then add one row to `docs/adr/index.md`, immediately above the
`305-gateway-dispatch-error-containment` row (the table is newest-first). Use
this row, and keep the pipes aligned with the table:

```
| [306-gateway-inject-error-mapping](306-gateway-inject-error-mapping.md) | <one-paragraph summary> |
```

### Step 7 — Review (agent: reviewer; depends on: Steps 1–6)

Check:

- `MessageTooLargeError` is raised only by the adapter, and only for a size
  rejection.
- The control API contains no Matrix-specific knowledge.
- The `413` body matches D3 exactly.
- The generic `500` body matches D4.
- The reply path and the schedule path still treat a thrown send as a failure
  (no new catch, no new crash).
- No dead code, no unused import, no fluff comment.

### Step 8 — Run the validation gate (agent: tester; depends on: Step 7)

Run every item in "Validation criteria". Fix any failure. Repeat until all items
pass.

## Validation criteria

1. LSP reports no errors in the changed files.
2. `pnpm -r run build` exits 0.
3. `pnpm -r run typecheck` exits 0.
4. `pnpm run lint` exits 0 (this runs ESLint, then Prettier).
5. `pnpm run test` passes (the fast suite).
6. `pnpm --filter drone-gateway test` passes.
7. `tsc -p tsconfig.test.json` exits 0. This type-checks the test files. A build
   and a test run do not type-check the test files (ADR 299).
8. The tests discriminate. Revert the Step 2 `catch` clause: the Step 4 adapter
   tests must fail. Revert the Step 3 `413` branch: the Step 5 `413` tests must
   fail. Restore the code after each check.
9. The ADR 306 file exists, and its index row is present above the 305 row.
10. A manual check with the `inject-message` helper against a live gateway
    returns `413` and the body from D3 for an oversize text. (Optional. Run only
    when a live gateway is available.)

## Completion summary (2026-12-09)

Executed on branch `rc/beta-1`. Code commit: `0adcd0ed`.

- **Step 1** — `MessageTooLargeError` added to `drone-gateway/src/errors.ts` (the
  existing three classes unchanged).
- **Step 2** — `isOversizeMatrixError` (duck-typed guard, no `MatrixError`
  import) and `oversizeDetails` added to `src/adapters/matrix.ts`; the
  translating `catch` inserted between the send `try` and the typing-off
  `finally`. The existing mid-split-failure test keeps its behaviour (the guard
  returns `false` for a plain `Error`).
- **Step 3** — `src/control-api/server.ts` imports the type, maps it to `413`
  (`{ ok:false, error, code:'message_too_large', errcode? }`), and the generic
  `500` body becomes `{ ok:false, error:'injection failed: <err.message>' }`.
- **Steps 4–5** — six tests added: three in `test/matrix-adapter.test.ts` (a new
  `oversize rejection mapping` block) and three in `test/control-api-server.test.ts`.
- **Step 6** — ADR `docs/adr/306-gateway-inject-error-mapping.md` written; index
  row inserted above the 305 row (index.md line 8, 305 now line 9).
- **Step 7** — review passed: the type is raised only by the adapter and only for
  a size rejection; the control API holds no Matrix specifics; the 413 body
  matches D3; the 500 body matches D4; the reply path is untouched; no dead code,
  unused import, or fluff comment.
- **Step 8** — full validation gate passed: LSP clean; `pnpm -r run build`,
  `pnpm -r run typecheck`, `pnpm run lint`, `pnpm run test` (5007 passed / 19
  skipped), `pnpm --filter drone-gateway test` (702 passed), and
  `tsc -p tsconfig.test.json` all exit 0.
  - **Criterion 8 (discrimination) proven**: reverting the Step 2 `catch` fails 2
    adapter tests; reverting the Step 3 branch fails 3 control-API tests. Source
    restored from `/tmp` backups afterwards (verified byte-identical, gateway
    suite green again).
  - **Criterion 10 skipped**: no live gateway available.

Gateway test count: 696 → 702.

Note (plan vs code): Step 4 states the send goes through `sendHtmlMessage`.
Confirmed — `BasicMarkdownRenderer.render` always returns a non-null
`formattedBody`, so the mock target is correct.