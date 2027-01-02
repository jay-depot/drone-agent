DEFECT: D13 / followup-memory-edit-action (open item)
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619
CLAIM: `recall()` reads `cache.get(rawKey)` but writes use the sanitized key, so the cache misses for separator-bearing keys.
SOURCE: memory `followup-memory-edit-action`, "Open item" section
CLAIM DATE: 2026-10-26
ANCHOR: drone-agent/src/plugins/memory/index.ts:71-76 (symbol `recall`); no cache exists in the file
INSTRUMENT: read memory/index.ts:55-118; rg -n "cache|Cache" drone-agent/src/plugins/memory/; read docs/adr/304-memory-plugin-reads-from-disk.md
READING: `rg -n "cache|Cache" drone-agent/src/plugins/memory/` returns NOTHING (exit 1). `recall` is :71-76 `recall: async key => { if (!config.enabled) { return null; } return readMemoryEntry(memoryDir, key); }` — a direct disk read, no `cache.get`. `store` (:55-68) and `edit` (:98-116) also read/write disk directly, no `cache.set`. The `cache` Map the claim describes no longer exists. ADR 304 D1: "**Remove the cache.** `store`, `recall`, and `edit` call `readMemoryEntry(memoryDir, key)` on every call."
VERDICT: FIXED
EVIDENCE: docs/adr/304-memory-plugin-reads-from-disk.md, **Status: Implemented**, D1 "Remove the cache." and Consequences: "`recall`'s sanitized-key cache miss is gone as a side effect of D1 (this removes the cause recorded in the `followup-memory-edit-action` memory)." Confirmed in code: drone-agent/src/plugins/memory/index.ts:75 `return readMemoryEntry(memoryDir, key);` with zero `cache` references in the directory.
FIX INPUTS: n/a — the cache was removed wholesale, so the raw-vs-sanitized key mismatch cannot occur. `sanitizeKey` is now applied only inside `store.ts` (readMemoryEntry:160, writeMemoryEntry:189, deleteMemoryEntry:213) and in the `withKeyLock` names (index.ts:59,96,105).
NOTES: The claim is a performance-only defect (disk fallback hides the miss) — moot now, since there is no cache and no fallback: every read hits disk. ADR 304 is the citation.
