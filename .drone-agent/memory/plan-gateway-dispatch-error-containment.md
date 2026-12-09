---
key: plan-gateway-dispatch-error-containment
tags:
  - plan
  - drone-gateway
  - bugfix
  - error-containment
  - unhandled-rejection
  - gaps-g2
  - bug-001
created: 2026-12-09T20:04:06.610Z
updated: 2026-12-09T20:04:06.610Z
---

# Plan: Contain dispatch errors in the gateway (BUG-001 / GAPS G2)

## Status

READY FOR EXECUTION. All decisions are locked. No open questions.

## 1. What the feature is, and why we build it

The `drone-gateway` package sends every inbound chat message and every batched
dispatch as "fire and forget". The code starts each dispatch and does not attach
an error handler:

- `drone-gateway/src/engine.ts` line 166: `void this.handleMessage(msg);`
- `drone-gateway/src/engine.ts` line 215:
  `void this.dispatchBatch(adapterConfig.id, convId, record, batch);`

The `runOnTail` helper keeps the conversation _tail_ healthy. It maps a rejected
result to `undefined` for the tail. But it returns the result to the caller.
Nobody catches that result. Node treats an unhandled promise rejection as fatal.
The process exits.

A single failed send is therefore fatal. One example: the homeserver rejects an
oversize message with `413 M_TOO_LARGE`. The gateway exits. systemd restarts it.
All bots go down with it. This happened on 2026-10-05 (a 413) and again from
2026-10-21 to 2026-11-02 (the bard delivery outage). The size fault (ADR 268) is
fixed. The containment fault — this bug — is not.

There is also no `process.on('unhandledRejection')` handler in
`drone-gateway/src/index.ts`. The file handles `SIGINT` and `SIGTERM` only. So
any stray rejection anywhere in the gateway kills the process.

This plan does three things:

1. Contain the known failure classes at the dispatch site, so one bad reply does
   not kill the gateway.
2. Add a top-level `unhandledRejection` handler that cleans up, logs, and exits
   with code 1. This makes an unknown fault loud and recoverable instead of
   silent.
3. Add six tests that reproduce the defect.

## 2. Reconciliation note (read this first)

A swarm wiki page (`drone-gateway-unhandled-rejection-dispatch-bug-001`) says a
fix for this bug was "implemented 2026-12-09, not committed". This claim is
false for the current tree. Check the tree:

- `git show HEAD:drone-gateway/src/engine.ts` shows the original
  `void this.handleMessage(msg);`. The fix is absent.
- A search for `logDispatchError` finds nothing.
- The working tree is clean. The last commit that touched `engine.ts` is
  `520a53d2` (2026-11-09).

The earlier attempt was lost. It also made the _opposite_ choices to this plan:
it put the catch at the two `void` call sites, and it added a log-only handler.
This plan supersedes it.

After execution, correct the wiki page (a maintenance task, not a plan step).

## 3. Locked decisions

| #      | Decision                                                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Q1** | The catch lives inside the `runOnTail` dispatch closure, per conversation. It contains any throw in the turn, not only a failing `sendMessage`.                                                                                      |
| **Q2** | The global `unhandledRejection` handler logs, cleans up, then calls `process.exit(1)`. Reason: Q1 contains the known classes. Any rejection that still reaches the global handler is a structural defect. We must see it and fix it. |
| **Q3** | Change `shutdown` to take a code. Add a `shuttingDown` reentrancy guard. Put the cleanup calls in a `try`/`catch`, so a throwing `stop()` still reaches `process.exit`.                                                              |
| **Q4** | Contain only. Log and drop the failed send. Do not retry. A 413 is deterministic. A network blip is the transport layer's task. Delivery reliability is a separate feature.                                                          |
| **Q5** | Six tests. Three in `engine.test.ts`. Three in `index.test.ts`. Use the real engine. Mock the adapter only.                                                                                                                          |
| **Q6** | One shared private helper `runDispatch(adapterId, conversationId, fn)`. Log at level `error`.                                                                                                                                        |
| **Q7** | No `uncaughtException` handler. No new ADR. Commit to branch `rc/beta-1`, not to `main`.                                                                                                                                             |

## 4. Work steps

Do the steps in this order. Step 1 and Step 2 are independent of each other.
Step 3 and Step 4 both depend on Step 1 and Step 2.

**Agent for every step: `code`. Reviewer: `review`.**

---

### Step 1 — Add the `runDispatch` helper to `engine.ts` and wrap both dispatch sites

**File:** `drone-gateway/src/engine.ts`

**1a.** Add this private method to the `GatewayEngine` class. Put it directly
above `handleMessage`.

```ts
  /**
   * Run one dispatch step and contain any failure. A rejected send, or a
   * throwing surface, must not become an unhandled rejection. Log the failure
   * and let the conversation continue.
   */
  private async runDispatch(
    adapterId: string,
    conversationId: string,
    fn: () => Promise<void>
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      logger.error(
        { adapterId, conversationId, err },
        'Dispatch failed; contained (conversation continues)'
      );
    }
  }
```

**1b.** In `handleMessage`, change the tail call. Keep `runOnTail` inside the
`fn`, so message ordering stays serial. The helper catches the result of
`runOnTail`.

Replace this:

```ts
    await runOnTail(queue, async () => {
      for (const surface of candidates) {
```

with this:

```ts
    await this.runDispatch(msg.adapterId, msg.conversationId, () =>
      runOnTail(queue, async () => {
        for (const surface of candidates) {
```

Then close the new arrow function. The body of the loop does not change. The
closing of the `runOnTail` call becomes:

```ts
      })
    );
```

**1c.** In `dispatchBatch`, make the same change. Replace this:

```ts
    await runOnTail(conv, async () => {
      const surface = conv.surfaces[0];
```

with this:

```ts
    await this.runDispatch(adapterId, conversationId, () =>
      runOnTail(conv, async () => {
        const surface = conv.surfaces[0];
```

Close the arrow function and the call in the same way as step 1b.

**1d.** Do not change the two `void` call sites (line 166 and line 215). They
stay as they are. The containment is now inside `handleMessage` and
`dispatchBatch`.

**Note:** the JSDoc on the helper is required. It explains a complex rule
(containment), which is an allowed comment type.

---

### Step 2 — Harden shutdown and add the `unhandledRejection` handler

**File:** `drone-gateway/src/index.ts`

**2a.** Find the shutdown block inside `main()`. It looks like this:

```ts
const shutdown = async () => {
  logger.info('Shutting down...');
  await controlApi?.stop();
  // Agents terminate over the LIVE node, so the node stops last (D13).
  await engine.stop();
  await nodeHandle?.stop();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
```

**2b.** Replace it with this:

```ts
let shuttingDown = false;

const shutdown = async (code: number) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down...');
  try {
    await controlApi?.stop();
    // Agents terminate over the LIVE node, so the node stops last (D13).
    await engine.stop();
    await nodeHandle?.stop();
  } catch (err) {
    logger.error({ err }, 'Error during shutdown');
  }
  process.exit(code);
};

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
process.on('unhandledRejection', reason => {
  logger.error({ err: reason }, 'Unhandled rejection; shutting down');
  void shutdown(1);
});
```

**2c.** Do not add `process.on('uncaughtException', ...)`. (Q7.)

---

### Step 3 — Add the engine containment tests

**File:** `drone-gateway/test/engine.test.ts`

Add a new `describe('dispatch error containment', ...)` block. Put it after the
`message batching` block. Use the existing helpers `makeEngine`,
`makeMinimalConfig`, `makeAdapter`, `conv`, `makeConvSpec`, and
`makeRespondingSpawnBackend`. Use `vi.spyOn(logger, 'error')` (already imported
as `logger` on line 54). Do not use fixed timers. Use `vi.waitFor`.

**Test 1 — a rejected send is contained, logged, and does not stop later
messages.** Make a conversation with one `persona-assignment` surface. Start the
engine. Get the message handler from
`adapter.onMessage.mock.calls[0][0]`. Make `adapter.sendMessage` reject once with
`new Error('send failed')`. Call the handler for message 1. Then call the
handler for message 2. Assert:

- `logger.error` was called.
- `adapter.sendMessage` was called again for message 2. (The engine kept
  dispatching.)

**Test 2 — the conversation tail stays usable after a rejected send.** Same
setup. Make `adapter.sendMessage` reject once, then resolve. Call the handler
for message 1, then for message 2. Assert both messages were processed:
`adapter.sendMessage` was called two times.

**Test 3 — a batch-path error does not poison the batcher.** Make a
batch-eligible conversation (one `persona-assignment` surface with
`config: { batch: { debounceMs: 20 } }`). Make `adapter.sendMessage` reject once.
Push a message burst. Wait for the flush. Then push a second burst. Assert the
batcher still flushes the second burst and `adapter.sendMessage` is called again
for the second batch.

**Constraint:** the test must run through the real `GatewayEngine` dispatch. Mock
only the adapter, as the existing tests do. Do not use a fake that swallows the
rejection itself. If the fake swallows the rejection, the test proves nothing.

---

### Step 4 — Add the shutdown and crash-path tests

**File:** `drone-gateway/test/index.test.ts`

Extend the `describe('main', ...)` block. Capture the process handlers with the
existing `process.on` spy pattern. The spy stores handlers in a `Map`. Keep the
`process.exit` spy (`mockExit`).

**Test 4 — the `unhandledRejection` handler cleans up, then exits 1.** Start
`main()` without awaiting it. Wait for `mockControlApiStart` to be called. Get
the handler for `'unhandledRejection'`. Assert it exists. Call it with a new
`Error`. Assert:

- `callOrder` equals `['node.start', 'controlApi.stop', 'engine.stop',
'node.stop']`.
- `mockExit` was called with `1`.

**Test 5 — the reentrancy guard stops a second shutdown.** Start `main()`.
Capture the `SIGTERM` handler and the `unhandledRejection` handler. Make one
cleanup call block on a promise you control (for example, make `mockControlApiStop`
return a deferred promise). Call the `SIGTERM` handler without awaiting it. Call
the `unhandledRejection` handler while the first cleanup is in flight. Release
the deferred promise. Assert `mockControlApiStop` was called one time, and
`mockExit` was called one time.

**Test 6 — a throwing cleanup still exits.** Start `main()`. Make
`mockEngineStop` reject once (`mockRejectedValueOnce`). Call the
`unhandledRejection` handler with a new `Error`. Assert `mockExit` was called
with `1`.

Restore `mockEngineStop` and `mockControlApiStop` in the test's cleanup, so later
tests are not affected.

---

### Step 5 — Validation

Run every command in section 6. Fix any failure. Then go to Step 6.

**Agent: `code`.**

---

### Step 6 — Final check against the validation criteria

Read the criteria in section 6. Confirm each one. Then confirm the diff matches
this plan. A tool can report success and write nothing. After each file change,
search the file for the new text and for the old text.

**Agent: `review`.**

---

### Step 7 — Commit

Commit the code and the tests to branch `rc/beta-1`.

- Do not commit to `main`.
- Check in the updated project memory with the same commit.
- Use a Conventional Commit message, for example:
  `fix(gateway): contain dispatch errors and exit cleanly on unhandled rejection`.

**Agent: `code`.**

## 5. Dependency order

```
Step 1 ─┐
        ├─> Step 3 ─┐
Step 2 ─┘           ├─> Step 5 ─> Step 6 ─> Step 7
        └─> Step 4 ─┘
```

- Step 1 and Step 2 have no dependency.
- Step 3 needs Step 1.
- Step 4 needs Step 2.
- Step 5 needs every earlier step.
- Step 6 needs Step 5.
- Step 7 needs Step 6.

## 6. Validation criteria

All criteria must pass.

1. **LSP reports no errors.** Check the whole workspace. No exceptions for test
   files.
2. **The gateway test file passes.** Run `pnpm --filter drone-gateway test`. All
   six new tests pass. Each of the six fails if you revert the matching code
   change. Prove this for at least test 1 and test 4 by reverting the change and
   watching the test fail.
3. **The fast test suite passes.** Run `pnpm run test` from the repository root.
4. **The "slow" suite is checked at the executor's discretion.** Check it before
   opening a pull request if one is opened.
5. **Lint passes.** Run `pnpm run lint`. It must pass with zero errors.
   Prettier reformats the files when eslint passes. Re-read every file after
   this command before you change it again.
6. **The build passes.** Run `pnpm -r run build`. It must pass with zero errors.
7. **The test files type-check.** Run `tsc -p tsconfig.test.json` from the
   repository root. A build and a test run do not type-check test files (ADR
   299).
8. **The change is present.** Search `engine.ts` for `runDispatch`. Search
   `index.ts` for `unhandledRejection`. Confirm the two `void` call sites are
   unchanged.
9. **No dead code.** No unused variables. No fluff comments. The only new
   comment is the JSDoc on `runDispatch`.
10. **The final step of this plan is complete** — Step 6 checked the work against
    every criterion in this section.

## 7. Follow-up (not part of this plan)

- Correct the swarm wiki page `drone-gateway-unhandled-rejection-dispatch-bug-001`.
  It currently says the fix is "implemented". The page must say it is open, and
  must record the decisions in section 3.
- The `engine.test.ts` header comment says `sendMessage` "resolves only". After
  Step 3 this is no longer true. Update the comment if it exists.

## 8. Execution summary (2026-12-09)

Executed on branch `rc/beta-1`. All steps 1–7 are DONE.

**Code (matches section 4 exactly).**

- `drone-gateway/src/engine.ts`: added the private `runDispatch(adapterId,
  conversationId, fn)` helper (JSDoc, `logger.error` on catch) directly above
  `handleMessage`. Wrapped both dispatch sites in it: the `handleMessage` tail
  call (`this.runDispatch(msg.adapterId, msg.conversationId, () => runOnTail(...))`)
  and the `dispatchBatch` tail call. The two `void` call sites (line 166
  `handleMessage`, line 215 `dispatchBatch`) are unchanged.
- `drone-gateway/src/index.ts`: `shutdown` now takes a `code`, has a
  `shuttingDown` reentrancy guard, and wraps the cleanup calls in `try`/`catch`
  (logging `Error during shutdown`) so a throwing `stop()` still reaches
  `process.exit(code)`. `SIGINT`/`SIGTERM` call `shutdown(0)`; a new
  `process.on('unhandledRejection', ...)` logs and calls `shutdown(1)`. No
  `uncaughtException` handler was added (Q7).

**Tests (six, Q5).**

- `engine.test.ts`: new `describe('dispatch error containment')` with three
  tests — (1) a rejected send is contained, logged, and does not stop later
  messages; (2) the conversation tail stays usable after a rejected send; (3) a
  batch-flush send failure does not poison the batcher. Tests 1 and 2 drive the
  **immediate** dispatch path (a two-surface conversation, `immediateConfig()`),
  because a lone `persona-assignment` surface is batch-eligible and would
  coalesce under the default 500 ms debounce. Test 3 uses a batch-eligible
  conversation. The real `GatewayEngine` is used; only the adapter is mocked.
- `index.test.ts`: the existing SIGTERM shutdown test was updated to call the
  now-fire-and-forget handler and `vi.waitFor` the exit (it previously awaited
  the handler). Three new tests — (4) the `unhandledRejection` handler cleans up
  (call order `node.start, controlApi.stop, engine.stop, node.stop`) then exits
  1; (5) the reentrancy guard drops a second concurrent shutdown; (6) a throwing
  cleanup still exits 1. Helpers `captureProcessHandlers` and
  `restoreShutdownMocks` were added, and the `main` suite's `process.argv` now
  points at an existing config path so `loadConfig`'s real `existsSync` guard
  does not call `process.exit(1)` (which the mocked exit would otherwise
  swallow, injecting a spurious early exit).

**Validation (section 6) — all pass.**

1. LSP clean for the whole workspace.
2. `pnpm --filter drone-gateway test`: 696 passed (45 files). Tests 1 and 4 were
   proven to FAIL when the matching source change is reverted (both fail as
   expected).
3. `pnpm run test`: 5001 passed, 19 skipped.
5. `pnpm run lint`: zero errors (prettier reformatted the touched files).
6. `pnpm -r run build`: zero errors.
7. `npx tsc -p tsconfig.test.json`: zero errors (ADR 299).
8. `runDispatch` present in `engine.ts` (3 hits); `unhandledRejection` present in
   `index.ts`; the two `void` sites unchanged.
9. No dead code, no unused variables, no fluff comments (the only new comment is
   the `runDispatch` JSDoc plus two test-file explanatory comments).

**Deviations from the plan.** None in the source changes. Two necessary test
adjustments were required by the plan's own step text and are recorded above:
the immediate-path config for tests 1–2, and the existing-config-path argv fix
for the `main` suite. The plan's follow-up about an `engine.test.ts` header
comment mentioning `sendMessage` "resolves only" does not apply — no such
comment exists in the tree.
