---
key: plan-gateway-wakeup-in-flight-claim
tags:
  - plan
  - drone-gateway
  - scheduling
  - wakeup
  - bug-fix
  - DRONE-GW-BUG-014
created: 2026-12-11T21:05:45.589Z
updated: 2026-12-11T21:21:40.054Z
---

# Plan: gateway wake-up in-flight claim (DRONE-GW-BUG-014)

## 1. Summary

**What the feature is.** A guard that stops the gateway from firing the same
scheduled wake-up more than one time.

**Why we implement it.** The wake-up tick can start a second agent turn for one
wake-up row. Each extra turn posts a message to the chat room. The user sees
duplicate messages.

## 2. The defect

File: `drone-gateway/src/surfaces/persona-assignment.ts`.

`fireDue()` reads the due rows. Then it awaits `runWake(w)` for each row.
`runWake()` deletes the row only AFTER `await lifecycle.send(...)` returns. The
tick is `setInterval(() => { void fireDue(); }, 15000)`. The `void` drops the
promise, so ticks overlap.

The order is: read the row, wait a long time, delete the row. A tick that lands
inside a send longer than 15 s reads the same row again. It starts a second
turn. The delete of the first run cannot stop the second run, because the second
run already holds a copy of the row.

Measured on `matrix-bard` on 2026-12-11: one row, id `c4d31553-...`, fired at
20:29:32, 20:30:10, and 20:30:48. The gap is about 38 s. That is one turn, not
the 15 s tick. So this is tick overlap.

A passive bot with a slow "think and work" round makes this easy to see. The bot
does not post during the round. The round lasts longer than the tick.

**Related defects.** If `runWake` throws after `store.remove`, the throw comes
from `await ctx.postMessage(...)`. The throw then leaves `fireDue` and becomes
an unhandled rejection. The rest of the due list in that tick is lost. This plan
fixes that too.

**Not a defect.** The 15 s tick value and the late first fire are not defects.
The wiki record says latency is not a defect. Duplicate delivery is the defect.

## 3. The fix

Use a claim. The claim is in memory, inside the store closure. One store exists
per adapter. Every surface of that adapter shares it.

1. Add `claim(id): boolean` and `release(id): void` to `ScheduledWakeupStore`.
2. `claim` returns `true` when the caller takes the claim. It returns `false`
   when another caller holds the claim.
3. `remove(id)` also clears the claim. Then a cancel cannot leave a stale entry
   in memory.
4. `fireDue()` claims each row before `runWake`. It skips a row that is already
   claimed.
5. `fireDue()` never rejects. It catches a throw from `runWake`, logs it, and
   goes on to the next row. It releases the claim in a `finally` block.

The store is in memory only. A new process starts with an empty claim set. This
keeps rule D5 from ADR 270: an untriggered row fires again after a restart. Rule
D6 from ADR 270 does not change: a resolved send deletes the row; a thrown send
keeps the row, increases `attempts`, and drops the row after 3 attempts.

## 4. Scope

**In scope.**

- The `claim`/`release` guard in the store.
- The `fireDue` change: claim, skip, catch, release.
- Unit tests for the store guard.
- One regression test that uses the real store.
- Test mocks for the store.
- Document changes: `CONTEXT.md` and a new ADR.

**Out of scope.**

- The 15 s tick value. It stays a module constant.
- The turn-1 readiness wait.
- The lateness of the first fire.
- Any database column or migration. The guard is in memory only.
- The coordinator spawn mode. It is unsupported in v1.

## 5. Steps

### Step 1 — Add the claim guard to the store (agent: coder)

File: `drone-gateway/src/store/gateway-state-store.ts`.

Add two methods to the `ScheduledWakeupStore` interface:

```ts
/**
 * Take the in-flight claim on a row. Return true when this caller takes the
 * claim, and false when another caller already holds it. Use this to stop two
 * wake ticks from firing the same row.
 */
claim(id: string): boolean;
/** Release a claim taken by claim(). Safe when no claim is held. */
release(id: string): void;
```

In `createScheduledWakeupStore`, add one in-memory set near the prepared
statements:

```ts
const claimed = new Set<string>();
```

Add the two methods to the returned object. Change `remove` to clear the claim:

```ts
claim(id) {
  if (claimed.has(id)) return false;
  claimed.add(id);
  return true;
},
release(id) {
  claimed.delete(id);
},
remove(id) {
  del.run(id);
  claimed.delete(id);
},
```

Dependency: none. This step is first.

### Step 2 — Claim before the send in `fireDue` (agent: coder)

File: `drone-gateway/src/surfaces/persona-assignment.ts`.

Replace `fireDue` with this code:

```ts
async function fireDue(): Promise<void> {
  const store = ctx.wakeupStore;
  if (!store || disposed) return;
  const due = store.due(conversationId, Date.now());
  for (const w of due) {
    if (!store.claim(w.id)) continue;
    try {
      await runWake(w);
    } catch (err) {
      logger.error(
        { err, conversationId, wakeupId: w.id },
        'wake-up run failed unexpectedly'
      );
    } finally {
      store.release(w.id);
    }
  }
}
```

Do not change `runWake`. Its D6 contract stays the same.

Dependency: Step 1.

### Step 3 — Unit tests for the store guard (agent: tester)

File: `drone-gateway/test/schedule-store.test.ts`.

Add tests. Use the real store and an in-memory database, like the current tests
in this file.

```ts
it('claims a row once and refuses a second claim', () => {
  const store = createScheduledWakeupStore(db, ADAPTER);
  store.insert({ id: 'w1', conversationId: 'conv-1', note: 'a', dueAt: 1 });
  expect(store.claim('w1')).toBe(true);
  expect(store.claim('w1')).toBe(false);
});

it('lets a released row be claimed again', () => {
  const store = createScheduledWakeupStore(db, ADAPTER);
  store.insert({ id: 'w1', conversationId: 'conv-1', note: 'a', dueAt: 1 });
  expect(store.claim('w1')).toBe(true);
  store.release('w1');
  expect(store.claim('w1')).toBe(true);
});

it('clears the claim when the row is removed', () => {
  const store = createScheduledWakeupStore(db, ADAPTER);
  store.insert({ id: 'w1', conversationId: 'conv-1', note: 'a', dueAt: 1 });
  expect(store.claim('w1')).toBe(true);
  store.remove('w1');
  expect(store.claim('w1')).toBe(true);
});
```

The third test fails when `remove` does not clear the claim. So it bites.

Dependency: Step 1.

### Step 4 — Regression test with the real store (agent: tester)

File: `drone-gateway/test/persona-assignment-surface.test.ts`.

Add this test in the `scheduled wake-ups` block. Use the real
`createScheduledWakeupStore`, not a mock. Add the imports `Database` from
`better-sqlite3`, and `initGatewaySchema` and `createScheduledWakeupStore` from
the store modules.

```ts
it('fires one wake once when a tick lands inside a slow turn (DRONE-GW-BUG-014)', async () => {
  const db = new Database(':memory:');
  initGatewaySchema(db);
  const store = createScheduledWakeupStore(db, 'test-adapter');
  store.insert({ id: 'w1', conversationId: 'conv-1', note: 'soup', dueAt: 0 });

  let release!: (reply: string) => void;
  const pending = new Promise<string>(res => {
    release = res;
  });
  const backend = makeBackend({ sendMessage: vi.fn(() => pending) });
  const postMessage = vi.fn(async () => undefined);
  const surface = makeSurface(backend, {
    mode: 'observer',
    catchUpIntervalMs: 900_000,
    wakeupStore: store,
    scheduleReadiness: readiness(),
    postMessage,
  });

  await vi.advanceTimersByTimeAsync(TICK);
  expect(backend.sendMessage).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(TICK);
  expect(backend.sendMessage).toHaveBeenCalledTimes(1);

  release('hello back');
  for (let i = 0; i < 10; i++) await Promise.resolve();

  expect(postMessage).toHaveBeenCalledTimes(1);
  expect(postMessage).toHaveBeenCalledWith('conv-1', 'hello back');
  expect(store.get('w1')).toBeNull();
  await surface.dispose?.();
  db.close();
});
```

Note for the tester: the second `advanceTimersByTimeAsync` fires the tick while
`sendMessage` is still pending. The row is still in the database. The guard must
skip the row. The test fails when Step 2 is reverted.

Dependency: Steps 1, 2, 5.

### Step 5 — Update the store mocks (agent: coder)

Add `claim: vi.fn(() => true)` and `release: vi.fn()` to each hand-written store
mock. There are three:

- `drone-gateway/test/persona-assignment-surface.test.ts`, function
  `makeWakeupStore` (about line 694).
- `drone-gateway/test/engine.test.ts`, function `makeWakeupStore` (about
  line 1497).
- `drone-gateway/test/schedule-service.test.ts`, function `makeStore` (about
  line 14).

Do not change `drone-gateway/test/matrix-adapter.test.ts`. It uses a factory
mock, so its shape does not change.

Dependency: Step 1. The interface change breaks the mock type until this step is
done.

### Step 6 — Document the decision (agent: coder)

1. File `drone-gateway/CONTEXT.md`. In the **Wake Tick** entry, add one
   sentence: the surface claims a row before the send, so two overlapping ticks
   never fire the same row, and the claim is in memory only.

2. New file `docs/adr/321-gateway-wakeup-in-flight-claim.md`. Write these
   decisions:

   - **D1** `fireDue` takes an in-memory claim on a row before `runWake`. A row
     that is already claimed is skipped.
   - **D2** The claim lives in the `ScheduledWakeupStore` closure. One store per
     adapter is shared by every surface of that adapter. No database column and
     no migration.
   - **D3** `remove` clears the claim, so a cancel cannot leak an entry.
   - **D4** `fireDue` never rejects. A throw from `runWake` is caught and logged,
     and the loop continues. The claim is released in a `finally` block. This
     removes an unhandled-rejection path.
   - **D5** The guard keeps rule D5 of ADR 270 (a restart re-fires an untriggered
     row, because the claim set is empty in a new process) and rule D6 of ADR
     270 (a resolved send deletes the row; a thrown send keeps it and counts an
     attempt).

   Add the tags `[adr, drone-gateway, scheduling, wakeup, bug-014]` and the
   related links to ADR 270, ADR 305, and ADR 319.

3. File `docs/adr/index.md`. Add one row for ADR 321. Keep the format of the
   other rows.

4. File `docs/adr/270-gateway-agent-self-scheduling.md`. In the section for the
   known defect, add one line: fixed by ADR 321.

Dependency: Steps 1 and 2.

### Step 7 — Review (agent: reviewer)

Read the diff. Check these points:

- `claim` is called before `runWake`, not inside it.
- The `finally` block releases the claim on every path.
- `runWake` is unchanged. Rule D6 still holds.
- The regression test uses the real store, not a mock.
- Every hand-written `ScheduledWakeupStore` mock has `claim` and `release`.

Dependency: Steps 1 to 6.

### Step 8 — Check the work against the validation criteria (agent: coder)

Run every item in Section 6. Report the result. Do not report the work as done
until every item passes.

Dependency: Step 7. This is the last step.

## 6. Validation criteria

1. **LSP is clean.** No errors and no warnings in every changed file. This is
   mandatory. There is no exception for test files.
2. **`pnpm run lint` passes with zero errors.** This runs ESLint, then Prettier.
   Re-read every changed file after the lint run, because Prettier reformats.
3. **`pnpm -r run build` passes with zero errors.**
4. **`pnpm run test` passes** (the fast suite). Run the gateway suite too:
   `pnpm --filter drone-gateway test`.
5. **The new tests fail when the fix is reverted.** Do this prove step:
   - Revert the `claim` line in `fireDue`. Run the regression test from Step 4.
     The test must fail. Restore the line.
   - Remove the `claimed.delete(id)` line from `remove`. Run the third store
     test from Step 3. The test must fail. Restore the line.
6. **No dead code and no unused variables.** Remove any that appear.
7. **The documentation is true.** `CONTEXT.md`, ADR 321, and ADR 270 match the
   code.

## 7. Post-merge note (optional, not required for done)

The coordinator wiki pages `drone-gateway-duplicate-wake-delivery-no-inflight-guard`
and `gateway-agent-self-scheduling` record this defect as open. After the merge,
update both pages to record the fix and the ADR 321 number. Use the
`swarm__wiki_*` tools or a wiki-maintainer pass.

---

## 8. Execution summary (completed 2026-12-11)

**Status: complete.** All 8 steps executed; every validation criterion in
Section 6 passes. Branch `rc/beta-1`. Commit `2e8fc5ab` (fix), plan memory
committed separately as `46b9bd39`.

**What was built (as merged).**

- `drone-gateway/src/store/gateway-state-store.ts`: `ScheduledWakeupStore` gains
  `claim(id): boolean` and `release(id): void`. `createScheduledWakeupStore`
  holds one in-memory `Set<string>` per adapter; `remove(id)` also clears the
  claim. No DB column, no migration.
- `drone-gateway/src/surfaces/persona-assignment.ts`: `fireDue` claims each row
  before `runWake`, skips a row another tick holds, contains a throw in a `catch`
  (logged at `error`), and releases the claim in a `finally`. `runWake` unchanged.
- Tests: three store unit tests (`schedule-store.test.ts`); one real-store
  regression test using a deferred `sendMessage` across two ticks
  (`persona-assignment-surface.test.ts`); `claim`/`release` added to the three
  hand-written store mocks. `matrix-adapter.test.ts` unchanged (factory mock).
- Docs: `CONTEXT.md` **Wake Tick** entry; new
  `docs/adr/321-gateway-wakeup-in-flight-claim.md` (D1–D5); `docs/adr/index.md`
  row; an ADR 270 consequences bullet.

**Validation results.**

- LSP clean; `pnpm run lint` exit 0; `pnpm -r run build` exit 0.
- `pnpm run test`: 413 files passed / 5 skipped, 5241 tests passed / 19 skipped.
- Revert-proof 1 — remove the `claim` line from `fireDue`: the regression test
  fails (`sendMessage` called 2 times). Restored.
- Revert-proof 2 — remove `claimed.delete(id)` from `remove`: the "clears the
  claim when the row is removed" test fails. Restored.

**Gap found in the plan (filled by judgement).** ADR 270 has no "known defect"
section (that section lives on the coordinator wiki page, not the ADR), so the
planned "add one line: fixed by ADR 321" was placed as a new consequences bullet
instead. A second gap: the Step 4 regression test as written did **not**
discriminate at first — it passed on reverted source because the duplicate send
was queued on the lifecycle tail and a fixed 10-microtask drain was too short.
Fixed by draining with `advanceTimersByTimeAsync(1)` (cannot reach the 15 s
tick). The plan's own instruction to run the revert-proof caught this.

**Lessons (also logged as insights).**

- `drone-gateway/tsconfig.json` includes only `src/**`, so `tsc -b` /
  `pnpm --filter drone-gateway exec tsc --noEmit` do **not** typecheck the tests.
  Tests are typechecked by the root `tsconfig.test.json`. Prove a gate covers a
  file by injecting an error before trusting a clean exit.
- The LSP reported stale errors (the mock "missing claim/release" at pre-edit
  line numbers) while file-read, grep, and `tsc -p tsconfig.test.json` were all
  clean. The compiler is the gate here; the language server is a convenience.
  The stale entries cleared on their own after a later file event.

**Post-merge (still open).** Update the coordinator wiki pages
`drone-gateway-duplicate-wake-delivery-no-inflight-guard` and
`gateway-agent-self-scheduling` to record the fix and ADR 321.