---
tags: [decision, memory-plugin, cache, file-as-truth, bug-fix]
related:
  [
    267-malformed-tool-call-arguments-degenerate.md,
    237-serialize-file-tool-writes.md,
    265-optional-hunk-header-and-swarm-wiki-edit.md,
    112-self-improvement-file-write-race-fix.md,
  ]
---

# 304 — The memory plugin reads entries from disk

**Status**: Implemented

## Context

The `memory` plugin (opt-in) keeps project memory as Markdown files under
`<project>/.drone-agent/memory/<key>.md`. The files are meant to be edited by
hand, and they are checked into git (see `AGENTS.md`, and the bootstrap
knowledge page `memory.md`).

Since the plugin's first version, `register()` held a process-lifetime cache:

```ts
const cache = new Map<string, MemoryEntry>();
```

Three of the six capability methods read that cache before they read the disk:

- `store` and `edit` — `cache.get(key) ?? (await readMemoryEntry(memoryDir, key))`,
  then `cache.set(...)`. Both run inside `withKeyLock`.
- `recall` — `cache.get(key)` first, then a disk fallback that repopulates the
  cache.

The other paths read the disk directly: `list`, `search`, and the
`# Project Memories` prompt fragment all call `listMemoryEntries` /
`searchMemoryEntries`.

So the plugin had **two read paths that could disagree**. The cache was written
only by this plugin's own `store` / `edit` / `delete`, and it was never
invalidated. A write the plugin did not make was therefore invisible to `recall`
and `edit` for the life of the process. The writes that this affected:

- a hand edit of a `.drone-agent/memory/*.md` file;
- a `git checkout` of that file;
- another agent that uses the same project directory.

A second, smaller defect shared the same root cause. `recall` read
`cache.get(key)` with the **raw** key, while `cache.set(entry.key, entry)` used
the **sanitized** key (`sanitizeKey` replaces `/` with `__`). So `recall('a/b')`
cache-missed and fell through to disk — the same key took different paths
depending on its characters.

The defect was self-demonstrating. In the session that fixed it, the running
plugin kept serving the stale cached copy through the `memory__manage` tool
after the source was corrected, because a source edit does not hot-reload a live
process.

## Decision

**D1 — Remove the cache.** `store`, `recall`, and `edit` call
`readMemoryEntry(memoryDir, key)` on every call. There is no replaceable
in-memory layer. The disk is the single source of truth.

**D2 — Keep the per-key lock in the capability.** `store`, `delete`, and `edit`
keep their `withKeyLock(\`memory:${sanitizeKey(key)}\`)` wrap around the whole
read-modify-write, so two tool calls in one process stay serialized. The lock
placement (capability, not tool) is unchanged.

**D3 — No cross-process work.** Cross-process writes stay last-writer-wins,
exactly as the disk path already behaved. No lock file and no re-stat check are
added.

**D4 — Everything else is unchanged.** The frontmatter format, the
`MemoryEditAbort` zero-hunk abort, and the `list` / `search` / prompt-fragment
behavior are untouched.

## Consequences

- A hand edit, a `git checkout`, or another agent's write is visible to `recall`
  and `edit` on the next call. The two read paths become one.
- `recall`'s sanitized-key cache miss is gone as a side effect of D1 (this
  removes the cause recorded in the `followup-memory-edit-action` memory).
- Each `store` / `recall` / `edit` reads the entry file. The files are small;
  `list` and `search` already read every file on every call, so this is not a new
  cost class.
- Cross-process concurrency is unchanged and still last-writer-wins.
- Two new tests write the `.md` out of band with `writeMemoryEntry` and assert
  that `recall` / `edit` see the new body. Both fail on the old code (they
  receive the stale body) and pass after D1, so the tests discriminate.

## Related

- [267-malformed-tool-call-arguments-degenerate](267-malformed-tool-call-arguments-degenerate.md)
  — the previous change to this plugin (schema-honesty descriptions)
- [237-serialize-file-tool-writes](237-serialize-file-tool-writes.md) — the same
  "a read-modify-write needs a lock" reasoning for `file__apply_diff` /
  `file__write`
- [265-optional-hunk-header-and-swarm-wiki-edit](265-optional-hunk-header-and-swarm-wiki-edit.md)
  — where the memory `edit` action and the `withKeyLock` placement landed
- [112-self-improvement-file-write-race-fix](112-self-improvement-file-write-race-fix.md)
  — the per-key mutex generalized out of the self-improvement plugin
