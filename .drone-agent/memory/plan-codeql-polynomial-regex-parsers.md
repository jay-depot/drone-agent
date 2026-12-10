---
key: plan-codeql-polynomial-regex-parsers
tags:
  - plan
  - codeql
  - regex
  - redos
  - drone-common
  - drone-agent
created: 2026-12-10T02:48:24.224Z
updated: 2026-12-10T03:05:55.601Z
---

# Plan: Clear the recurring CodeQL polynomial-regex alert in the frontmatter parsers

## What and why

CodeQL reports "Polynomial regular expression used on uncontrolled data" at
`drone-common/src/persona-frontmatter.ts` lines 119 and 132. This is the THIRD
occurrence of the same regex shape in this repository. The class page is the
swarm wiki page `codeql-polynomial-regex-adjacent-quantifier-tail`. The two
prior instances are `persona-metadata.ts:38` (commit `7ea4582f`) and
`macro-parser.ts:50` (commit `e848912d`). The repository convention is to REMOVE
the redundant quantifier, not to add a `// codeql[...]` suppression comment.

## The six edits

Group A - drop the redundant `\s*` before the value group (behavior-preserving;
every call site trims the value):

- `drone-common/src/persona-frontmatter.ts:132` -> `/^(\s*)([\w-]+):(.*)$/`
- `drone-agent/src/plugins/skills/loader.ts:74` -> `/^(\w+(?:-\w+)*):(.*)$/`
- `drone-agent/src/plugins/memory/store.ts:125` -> `/^(\w+):(.*)$/`

Group B - anchor the item group to its first non-whitespace character (ADR 231
technique; one delta: a whitespace-only bullet is no longer captured):

- `drone-common/src/persona-frontmatter.ts:119` -> `/^\s+-\s+(\S.*)$/`
- `drone-agent/src/plugins/skills/loader.ts:59` -> `/^\s+-\s+(\S.*)$/`
- `drone-agent/src/plugins/memory/store.ts:117` -> `/^\s+-\s+(\S.*)$/`

## Deliverables

- Regression tests in `drone-common/test/persona-frontmatter.test.ts`,
  `drone-agent/test/skills-loader.test.ts`, `drone-agent/test/memory-store.test.ts`.
  The whitespace-only-bullet test fails on revert; the whitespace-value test
  pins the trim contract.
- ADR `docs/adr/312-*.md` + an index row in `docs/adr/index.md`.
- Changeset `.changeset/codeql-polynomial-regex-parsers.md` (patch for both
  `drone-common` and `drone-agent`).

## Validation

LSP clean, `pnpm run lint` clean, `pnpm -r run build` clean, `pnpm run test`
passes, `tsc -p tsconfig.test.json` passes. No `codeql` CLI exists locally, so
the alert cannot be confirmed cleared here.

## Notes

Branch `rc/beta-1`, clean tree. Next ADR number is 312. After editing
`drone-common`, run `pnpm -r run build` before trusting dependent LSP.
`parse-porcelain.ts:70` is a different shape and is out of scope.

## EXECUTION SUMMARY (2026-12-10, persona `code`) — DONE

Executed end to end on branch `rc/beta-1`. All validation criteria satisfied.

- **Source (6 edits):** `persona-frontmatter.ts` 119/132, `skills/loader.ts`
  59/74, `memory/store.ts` 117/125. Each is a 1-line change.
- **Tests:** added 5 tests across the 3 test files. Two are the discriminating
  whitespace-only-bullet cases; the others pin the trim/spacing contract.
- **ADR 312** written + index row added (`docs/adr/index.md` now 312 files =
  312 rows). **Changeset** `.changeset/codeql-polynomial-regex-parsers.md`
  (patch, drone-common + drone-agent).
- **Validation:** `pnpm -r run build` clean; `pnpm run lint` clean;
  `pnpm run test` 5110 passed / 19 skipped / 0 failed; `tsc -p
  tsconfig.test.json` clean; LSP clean. Grep for the two bad shapes in
  `drone-common/src` + `drone-agent/src` returns NOTHING (parse-porcelain.ts:70
  does not match the pattern). **Revert-proof passed for all 3 files:** each
  new test fails on reverted source and passes restored.

### Deviation from the plan's step 4 (test expectations)

The plan's test snippets had two wrong expected values, discovered by running
them — reality, not reasoning, set the correct values:

1. The blank bullet must be placed **last** in the list to discriminate. In
   these parsers a line that fails the bullet regex CLOSES the current array
   (`flushArray`/`flushPremount` run on the next non-bullet line), so a blank
   bullet mid-list drops every item after it. The plan wrote it mid-list.
2. The skills-loader value test: the plan expected `'a  b'`, but the parser
   does not trim captured values (`description: 'a  b  '` → `'a  b  '`). The
   test now asserts `'a  b  '` and is named "preserves inner spaces".
3. The memory test needed `mkdir` before `writeFile` (the temp dir is not
   pre-created).

### Note on discrimination for Shape A

The Shape-A edits (drop `\s*`) are behavior-preserving by construction, so no
output-level test can distinguish them — only the Shape-B edits are pinned by a
failing-on-revert test. This is stated in ADR 312; it is expected, not a gap.

### Not confirmed

No `codeql` CLI in the repo. The CodeQL alerts themselves can only be confirmed
cleared on the next default-branch Security-tab run.