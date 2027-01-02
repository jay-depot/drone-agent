---
tags: [decision, codeql, regex, redos, drone-common, drone-agent, security]
related:
  [
    132-codeql-fix-jam.md,
    231-agent-termination-ladder-and-reconcile.md,
    299-cli-help-and-test-typecheck-gap.md,
    311-persona-frontmatter-validation.md,
  ]
---

# 312 — Clear the third occurrence of the CodeQL polynomial-regex alert

**Status**: Implemented

## Context

CodeQL reports "Polynomial regular expression used on uncontrolled data" two
times on `drone-common/src/persona-frontmatter.ts`, at line 119 and line 132.

Two adjacent quantifiers can both match whitespace. CodeQL reads this as a
possible slow match (ReDoS). The two shapes are:

- **Shape A** — `:\s*(.*)$`. The `\s*` sits next to the unbounded `.*`.
- **Shape B** — `\s+-\s+(.+)$`. The `\s+` overlaps the leading whitespace of
  the `(.+)`.

The report is a **false positive**. The tail cannot fail (`(.*)$` always matches
to end of line). Every match is anchored (`^`), and the input is already split on
`\n`. The worst case is linear time. ADR 132 and ADR 231 recorded the same
reasoning for the first two occurrences.

This repository does not suppress a false positive with a comment. It removes
the redundant quantifier. That was the repair for the first two occurrences:

- `persona-metadata.ts:38` — commit `7ea4582f` (ADR 132 family). This is
  **byte-identical** to Shape A at line 132. It was later deleted when the
  parser became shared (ADR 311).
- `macro-parser.ts:50` — commit `e848912d` / `7a6b3fb5` (ADR 299). Shape B's
  sibling.

This is the **third** occurrence of the same shape in this repository. That
makes it a class, not a one-off.

## Decision

**D1 — Two shapes, two fixes.** Shape A loses the redundant `\s*`; the existing
`.trim()` on the captured value keeps the result the same. Shape B is
re-anchored to `(\S.*)`; the overlap with `\s+` is gone.

**D2 — Six sites, not two.** The two flagged lines are the reported ones, but
four sibling regexes have the same shape. Fix all six, so the next scan is
clean:

| File                                          | Shape | Before                       | After                     |
| --------------------------------------------- | ----- | ---------------------------- | ------------------------- |
| `drone-common/src/persona-frontmatter.ts:119` | B     | `/^\s+-\s+(.+)$/`            | `/^\s+-\s+(\S.*)$/`       |
| `drone-common/src/persona-frontmatter.ts:132` | A     | `/^(\s*)([\w-]+):\s*(.*)$/`  | `/^(\s*)([\w-]+):(.*)$/`  |
| `drone-agent/src/plugins/skills/loader.ts:59` | B     | `/^\s+-\s+(.+)$/`            | `/^\s+-\s+(\S.*)$/`       |
| `drone-agent/src/plugins/skills/loader.ts:74` | A     | `/^(\w+(?:-\w+)*):\s*(.*)$/` | `/^(\w+(?:-\w+)*):(.*)$/` |
| `drone-agent/src/plugins/memory/store.ts:117` | B     | `/^\s+-\s+(.+)$/`            | `/^\s+-\s+(\S.*)$/`       |
| `drone-agent/src/plugins/memory/store.ts:125` | A     | `/^(\w+):\s*(.*)$/`          | `/^(\w+):(.*)$/`          |

**D3 — No suppression comment.** The project reserves `// codeql[...]` for true
dismissals (see ADR 132). This is a code change.

**D4 — One behavior delta, accepted.** A bullet line whose item is only
whitespace (`"  -  "`, two or more spaces after the dash) is no longer captured
as a list item. A truly empty bullet (`"  - "`, one space) never matched. So the
new rule equals the old rule for every real list item. This is the same delta
ADR 231 accepted as "more correct".

**D5 — Group numbering is unchanged.** The removed `\s*` was not a capture
group. `kvMatch[3]` (persona), `kvMatch[2]` (skills and memory) still resolve to
the same value.

## Consequences

- The CodeQL alert leaves the dashboard on the next default-branch scan. There
  is no `codeql` CLI in this repository, so the fix cannot be confirmed locally.
- `parse-porcelain.ts:70` is a different shape (a rename split, `(.+?)\s+->\s+(.+)$`)
  and is unchanged. It was not flagged.
- The value-trim contract is now pinned by a test. If a future change removes the
  `.trim()`, the test fails.

## Validation

LSP clean; `pnpm run lint` clean; `pnpm -r run build` clean; `pnpm run test`
passes; `tsc -p tsconfig.test.json` passes. No `\s*` before a trailing `(.*)$`
and no `\s+` before a trailing `(.+)$` remains in `drone-common/src` or
`drone-agent/src` except `parse-porcelain.ts` (a different shape). Each new test
fails when its source change is reverted — proven by reverting each edit.

## Related

- [132-codeql-fix-jam](132-codeql-fix-jam.md) — the first polynomial-regex fix
  and the suppression-comment syntax lesson.
- [231-agent-termination-ladder-and-reconcile](231-agent-termination-ladder-and-reconcile.md)
  — the `js/polynomial-redos` fix on the `ps` parser and the `(\S.*)` technique.
- [299-cli-help-and-test-typecheck-gap](299-cli-help-and-test-typecheck-gap.md)
  — the second occurrence, on `macro-parser.ts`.
- [311-persona-frontmatter-validation](311-persona-frontmatter-validation.md) —
  the shared parser that holds the flagged lines.
