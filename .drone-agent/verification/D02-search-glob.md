DEFECT: D2 / BUG-002
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619
CLAIM: the `glob` arg is passed to `rg --glob`, anchored to process CWD not to `path`; rg then exits 1 and the tool reports a confident `resultCount: 0`. Also: no `--` before the pattern.
SOURCE: vault bugs.md BUG-002
CLAIM DATE: (bugs.md undated; "Observed live" 2026-12-30)
ANCHOR: drone-agent/src/plugins/search/index.ts:387 (symbol `handleRegexSearch`, defined :354)
INSTRUMENT: read handleRegexSearch :354-460; rg -n "args.push\('--glob'|exitCode === 1|resultCount: 0"; scratch-tree repro in /tmp/anc
READING: :387 `if (glob) args.push('--glob', glob);` — glob passed verbatim. :388 `args.push(input.pattern.trim(), searchPath);` — search root is the trailing positional. :404 `if (exitCode === 1 || exitCode === '1')` → :409 `resultCount: 0`. No `--` terminator before the pattern (:388, :398). Scratch repro (cwd=/tmp):
`rg --no-heading --glob 'sub/dir/**/*.ts' PATTERN /tmp/anc/sub/dir` → exit=1, zero lines
`rg --no-heading --glob '**/sub/dir/**/*.ts' PATTERN /tmp/anc/sub/dir` → `/tmp/anc/sub/dir/x.ts:PATTERN here`, exit=0
VERDICT: CONFIRMED-OPEN
EVIDENCE: drone-agent/src/plugins/search/index.ts:387 `if (glob) args.push('--glob', glob);`; :388 `args.push(input.pattern.trim(), searchPath);`; :404 `if (exitCode === 1 || exitCode === '1') {`; :409 `resultCount: 0,`. Repro asymmetry reproduced exactly as described.
FIX INPUTS: rg matches `--glob` relative to process cwd, not to the trailing `searchPath`. Options: anchor the glob to the search root, normalise a directory-bearing glob to `**/…`, or distinguish "glob matched no files" from "no matches". Sibling defect: no `--` before the pattern at :388/:398, so a leading-dash pattern is read as a flag. Schema description at :73 says only `Glob filter (e.g. "*.ts")` — no cwd-relative hint.
NOTES: Anchor :354 for `handleRegexSearch` matches memory. The grep branch (:397-398) uses `--include=` and has the same missing `--`. All three sub-claims hold.
