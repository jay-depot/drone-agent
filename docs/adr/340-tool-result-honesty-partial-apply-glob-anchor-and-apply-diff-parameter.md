# 340 — Tool-result honesty: partial apply, glob anchor, and the `apply_diff` parameter

**Status**: Implemented (2026-12-31, branch `fix/verified-defects-2026-12`, WS1)

## Context

Three verified defects have the same root cause: a tool result that does not
state what the tool did.

**D1 — the partial apply lies.** A patch tool can apply some hunks and fail
others. The body is written with the successful hunks, and the failed hunks are
reported. `EditBodyOutcome` (`drone-agent/src/shared/patch-applier/edit-body.ts`)
already carries the correct shape: `value`, `diff`, `summary` and
`partialFailureMessage`. Three tools (`memory__manage edit`, `notepad__manage
edit`, `wiki_edit`) wrote the value and then returned a flat
`{ success: false, error }`, which dropped `diff` and `summary`.
`file__apply_diff` threw after a successful partial write. Four tools, three
different partial shapes. A caller cannot tell "nothing was written" from "the
file changed, one hunk failed" without reading the error text.

**D2 — the glob is anchored to the wrong directory.** `search__text` passed the
`glob` argument to `rg --glob`, and `rg` resolves `--glob` against the process
CWD, not the search root. A glob that contains a directory (`sub/dir/**/*.ts`)
then matched nothing, `rg` exited 1, and the tool reported a confident
`resultCount: 0`. There was also no `--` terminator before the pattern, so a
pattern that starts with `-` was read as a flag.

**D16 — the `apply_diff` parameter is not named.** The `patch` property is
required (`required: ['path', 'patch']`), but the description used "a patch
string" as a noun and never stated the parameter name. A caller that passed
`diff` got the message `file__apply_diff requires a non-empty patch string in
unified diff format.` That one sentence names the string, but the fault was the
key, so the model retried a patch format. This is the mechanism behind the
measured recurrences.

## Decision

1. One shared formatter renders every patch-tool result.
   `formatEditToolResult(outcome, extra)` emits `success`, `partial`,
   `appliedHunks`, `failedHunks`, `diff` and `summary`, and adds `error` only
   on a partial write. A zero-hunk result emits `success: false`, `partial:
false` and the error. `extra` is spread last, so a caller adds `key` or
   `path`.
2. Extend the `applied` case of `EditBodyOutcome` with `appliedHunks` and
   `failedHunks`, set from `result.appliedHunks.length` and `result.errors.length`.
3. Use the formatter in `memory__manage edit`, `notepad__manage edit` and
   `wiki_edit`. Each tool keeps its write. `wiki_edit` keeps the PUT before the
   partial check.
4. `file__apply_diff` returns the partial result instead of throwing when at
   least one hunk applied. A full success keeps the existing return. A
   zero-applied patch still throws.
5. Anchor the search to the `path` argument. Run the subprocess with its
   working directory at the search root, pass `.` as the search root, and put
   `--` before the pattern in both the `rg` and `grep` branches. Resolve each
   reported match path with `path.resolve(searchPath, match)`.
6. State the parameter name plainly in the `file__apply_diff` description and
   in the `patch` property description.
7. Discriminate the two causes of the `apply_diff` guard. When `patch` is
   absent and a plausible alias key (`diff`, `changes`, `content`, `patchText`,
   `patchContent`) is present, the error names that key and the correct
   parameter. Otherwise the error names the `patch` parameter. `diff` is not
   accepted as an alias — the schema is `additionalProperties: false`.

## Consequences

- All four patch tools report a partial write the same way, and keep `diff` and
  `summary`.
- `file__apply_diff` no longer throws after a successful partial write. The
  caller sees `partial: true`, the counts, and the error, on one result.
- A directory-bearing `glob` now matches files under `path`, and reported paths
  are absolute and stable.
- A wrong-key call gets an error that names the key, so the model corrects the
  key and not the diff format.
- The TUI `FileApplyDiffBlock` already parses a JSON result and falls back to
  the `patch` argument for the diff lines, so both the plain-diff return and the
  new JSON result render without change.
- The headerless multi-hunk collapse noted in the D16 evidence is out of scope.
  ADR 265/266 supersede the hunk-header requirement, and that sub-claim is not
  fixed here.

## Validation

- `pnpm --filter drone-agent exec tsc -b --pretty false` — exit 0.
- `pnpm --filter drone-agent build` — exit 0.
- `pnpm --filter drone-agent test` — exit 0.
- New tests, each proved to discriminate by reverting the fix and observing the
  failure:
  - `memory__manage edit`, `notepad__manage edit` and `wiki_edit` with a
    two-hunk diff (hunk 1 matches, hunk 2 does not) return `partial: true`,
    `appliedHunks: 1`, `failedHunks: 1`, a `diff`, a `summary`, and the entry
    changed on disk.
  - `file__apply_diff` with the same two-hunk shape does not throw, returns
    `partial: true`, and keeps `diff` and `summary`.
  - `search__text` with `path` at a scratch tree root and `glob` =
    `sub/dir/**/*.ts` returns one match. On the old code it returns zero.
  - `file__apply_diff` called with `diff` returns the alias error; called with
    an empty `patch` returns the parameter-named error.
