---
key: plan-memory-plugin-cache-removal
tags:
  - plan
  - memory
  - drone-agent
  - bug-fix
  - cache
  - disk-source-of-truth
created: 2026-12-09T18:25:11.940Z
updated: 2026-12-09T18:35:12.746Z
---

# Plan: remove the memory plugin cache

## What and why

The `memory` plugin keeps a process-lifetime cache (`const cache = new Map()` in `drone-agent/src/plugins/memory/index.ts`). The `store`, `recall`, and `edit` methods read this cache before they read the disk file. The plugin never invalidates the cache. The `list`, `search`, and prompt-fragment paths read the disk directly.

Result: the plugin has two read paths. The paths disagree. A write that the plugin did not make is invisible to `recall` and `edit` for the life of the process. The writes that this affects:

- a hand edit of a `.drone-agent/memory/*.md` file,
- a `git checkout` of that file,
- another agent that uses the same project directory.

The project memory files are made to be edited by hand, and they are kept in git. So this is a defect, not an edge case.

This plan removes the cache. After the change, `store`, `recall`, and `edit` read the disk. They agree with `list` and `search`. The existing per-key lock (`withKeyLock`) stays. So two tool calls in one process stay serialized.

Cross-process writes stay last-writer-wins. This is the same as today. The operator accepted this.

## Decisions

- D1: Remove the cache. `store`, `recall`, and `edit` call `readMemoryEntry` on every call. Do not add a replaceable cache.
- D2: No cross-process work. Do not add a lock file or a re-stat check. Better tools exist for a user who needs high concurrency.
- D3: Keep the per-key lock in the capability. Do not move it to the tool.
- D4: Keep the frontmatter format, the `MemoryEditAbort` path, and the `list`/`search`/prompt behavior.

## Files

- `drone-agent/src/plugins/memory/index.ts` (change)
- `drone-agent/test/memory-index.test.ts` (add tests)

## Steps

### Phase 1 — Add the failing regression tests

**Step 1 — Add the tests.** (Agent: tester)

In `drone-agent/test/memory-index.test.ts`:

1. Add an import:
```ts
import {
  createMemoryEntry,
  resolveMemoryDir,
  writeMemoryEntry,
} from '../src/plugins/memory/store.js';
```

2. Add two cases to the `describe('memoryPlugin', ...)` block. Put them after the edit cases.

Case 1:
```ts
  it('reads a disk change made by another writer instead of a stale copy', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('drift', 'first body');

    const memoryDir = resolveMemoryDir(process.cwd());
    await writeMemoryEntry(
      memoryDir,
      createMemoryEntry('drift', 'second body')
    );

    const recalled = await cap.recall('drift');
    expect(recalled!.value).toBe('second body');
  });
```

Case 2:
```ts
  it('edits the on-disk body, not a copy held from an earlier read', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('drift', 'first body');
    await cap.recall('drift');

    const memoryDir = resolveMemoryDir(process.cwd());
    await writeMemoryEntry(
      memoryDir,
      createMemoryEntry('drift', 'second body')
    );

    const edited = await cap.edit('drift', entry => ({
      value: `${entry.value}!`,
    }));
    expect(edited!.value).toBe('second body!');
  });
```

The test file already changes the working directory to a temporary directory in `beforeEach`. So `resolveMemoryDir(process.cwd())` points at that temporary directory.

**Step 2 — Prove the tests bite.** (Agent: tester)

Run `pnpm --filter drone-agent test memory-index`. The two new cases must FAIL against the unchanged plugin. The failure shows the stale body (`first body`). Record the failure text. If a case passes, the case does not discriminate. Correct that case before you continue.

### Phase 2 — Remove the cache

**Step 3 — Remove the cache from the plugin.** (Agent: coder)

In `drone-agent/src/plugins/memory/index.ts`:

3a. Delete this comment block and declaration (all four lines):
```ts
    // Lazy loader: all loaded entries, keyed by their sanitized key.
    // We keep an in-memory cache so repeated reads avoid disk I/O,
    // but writes always flush to disk immediately.
    const cache = new Map<string, MemoryEntry>();
```

3b. In `store`, replace:
```ts
          const existing =
            cache.get(key) ?? (await readMemoryEntry(memoryDir, key));
```
with:
```ts
          const existing = await readMemoryEntry(memoryDir, key);
```
Then delete the line `cache.set(entry.key, entry);`.

3c. In `recall`, replace the body after the `config.enabled` check with one line. The method becomes:
```ts
      recall: async key => {
        if (!config.enabled) {
          return null;
        }
        return readMemoryEntry(memoryDir, key);
      },
```

3d. In `delete`, delete the line `cache.delete(key);`. Keep the `withKeyLock` wrap and the `deleteMemoryEntry` call.

3e. In `edit`, replace:
```ts
          const existing =
            cache.get(key) ?? (await readMemoryEntry(memoryDir, key));
```
with:
```ts
          const existing = await readMemoryEntry(memoryDir, key);
```
Then delete the line `cache.set(entry.key, entry);`.

3f. Keep the type import `MemoryEntry`. The `manage` tool still uses it for `let entry: MemoryEntry | null;`.

3g. Do not add a comment about the removal. The project rules remove comments that are not jsdoc and not about a complex algorithm.

### Phase 3 — Verify

**Step 4 — Run the tests.** (Agent: tester)

- Run `pnpm --filter drone-agent test memory-index`. All cases pass, including the two new ones.
- Run `pnpm run test`. The fast suite passes.
- Run `tsc -p tsconfig.test.json`. It passes. A build and a test run do not type-check test files. See ADR 299.

**Step 5 — Review the change.** (Agent: reviewer)

- Confirm `grep -n cache drone-agent/src/plugins/memory/index.ts` returns no match.
- Confirm no other module reads or writes `.drone-agent/memory`.
- Confirm the per-key lock stays in `store`, `delete`, and `edit`.
- Confirm the frontmatter format and the `MemoryEditAbort` path do not change.
- Confirm no new comment.
- Confirm the file stays below 750 lines.

**Step 6 — Check the plan.** (Agent: tester)

Run the validation criteria below. Report each result.

## Dependencies and order

1 -> 2 -> 3 -> 4 -> 5 -> 6.

Step 2 must run before Step 3. Step 2 gives the red baseline. Do not run Step 3 before the red baseline exists.

## Validation criteria

All must pass.

1. The two new test cases FAIL before the Step 3 change, and PASS after it.
2. LSP reports no errors in `drone-agent/src/plugins/memory/index.ts` and `drone-agent/test/memory-index.test.ts`.
3. `pnpm run lint` passes with no error.
4. `pnpm -r run build` passes with no error.
5. `pnpm run test` passes (the fast suite).
6. `tsc -p tsconfig.test.json` passes.
7. `grep -n cache drone-agent/src/plugins/memory/index.ts` returns no match.
8. The existing `memory-index.test.ts` cases pass. This includes the concurrent-edit serialization case.

## Related

- `followup-memory-edit-action` — records the old sanitized-key cache miss; D1 removes its cause.
- `drone-agent-memory-manage-edit-and-capability-locking-2026-10-26` (wiki) — why the lock lives in the capability.

---

## Outcome (2026-12-09) — COMPLETE

Executed on branch `rc/beta-1`, all 6 steps. All 8 validation criteria PASS. Fix commit `573d742a`.

**Shipped**

- Removed `const cache = new Map()` from `drone-agent/src/plugins/memory/index.ts` (and its comment).
- `store`, `recall`, and `edit` now call `readMemoryEntry(...)` directly. `delete` no longer touches a cache.
- The three `withKeyLock` wraps stay in `store`, `delete`, and `edit`. `list`, `search`, and the prompt fragment are unchanged. `MemoryEditAbort` and the frontmatter format are unchanged.
- Removed one stale step comment (`// onPluginsLoaded: ... load cache`). It was the only remaining `cache` token, so criterion 7 required its removal; it was also false.
- Side effect: `recall`'s sanitized-key cache miss is gone (it fell out of D1). The `followup-memory-edit-action` follow-up cause is removed.

**Tests added** (`drone-agent/test/memory-index.test.ts`, +2): write the `.md` out of band with `writeMemoryEntry`, then assert `recall`/`edit` see the new body.

**Red baseline (Step 2, before the fix):** both cases FAIL, receiving the stale body (`first body`/`first body!`). 19 passed / 2 failed.

**After the fix:** memory-index 21/21 pass; full fast suite 4995 passed / 19 skipped; `tsc -p tsconfig.test.json` 0; lint 0; `pnpm -r run build` 0; LSP clean; file 425 lines.

**Deviations**

- The plan's Step 3g said "do not add a comment" — fine. But the plan did not mention the *existing* stale `// ... load cache` comment, which criterion 7 (grep for `cache`) forces you to delete. Deleting it is consistent with the project's "remove step comments" rule.
- `pnpm run lint` runs prettier repo-wide and reformatted two unrelated tracked files (`docs/adr/303-stream-delta-events-not-persisted.md`, `docs/adr/index.md`). Those are separate housekeeping changes, not part of this fix; they are committed separately.