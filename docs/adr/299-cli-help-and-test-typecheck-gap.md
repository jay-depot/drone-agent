---
tags: [decision, adr, cli, testing, gates]
related:
  [
    161-runtime-enforcement-required-tool-inputs.md,
    285-unified-vitest-workspace-aliases.md,
  ]
---

# 299 — `--help` for drone-agent, and the test type-check gap

**Status**: Implemented

## Context

The `drone-agent` CLI had no `--help` or `-h` handler. `parseCliArgs` threw
`Unknown option: --help` for any unknown flag. The beacon, coordinator, and
gateway all implemented `--help`. The bootstrap playbook told users to run
`drone-agent --help`.

Independently, CodeQL reported a polynomial regular expression on
`drone-core/src/macro-parser.ts:50` — the pattern `/^#!\s+\/(\S+)(.*)$/`
placed two adjacent unbounded quantifiers side by side.

## Decision

**D1 — A `help` invocation kind.** `CliInvocation` gains a variant
`{ kind: 'help'; topic: 'main' | 'migrate'; options: CliOptions }`. The main
parser and the migrate sub-parser each return it for `--help` or `-h`.

**D2 — Help text.** `HELP_MAIN` and `HELP_MIGRATE` are module constants, and
`renderHelp(topic)` returns the text. `index.tsx` prints it and returns. The
`drone-migrate` bin handles the `help` kind. Both print usage and exit 0.

**D3 — Every invocation carries `options`.** The `help` variant carries
`options: CliOptions`, because the union invariant holds that every
`CliInvocation` has `options`. Omitting it produced about thirty
`Property 'options' does not exist on type 'CliInvocation'` errors in test files
(`cli-extension-hint`, `cli-plugin-flags`, `cli-swarm-flags`, `cli-workflow`).

  This is the important consequence: **`pnpm -r build` and `vitest` do not
  type-check test files.** Both passed while the tree had thirty real type
  errors. Only `tsc -p tsconfig.test.json` catches them. The standing gate must
  include the test type-check.

**D4 — Clear the polynomial regex.** `macro-parser.ts` drops the trailing
`(.*)` capture group. The regex becomes `/^#!\s+\/(\S+)/`, and the description
is recovered by slicing past the match: `declLine.slice(declMatch[0].length).trim()`.
Behaviour is unchanged. This was the second occurrence of that shape in the
repository; the first was cleared in `e848912d` (ADR 194 family).

## Consequences

- `drone-agent --help` and `-h` print usage and exit 0; `drone-migrate --help`
  does the same.
- The published `0.1.0` tarball predates this change, because `0.1.0` is
  immutable and the packaging plan does not republish. The fix ships in `0.1.1`.
- The gate now includes `tsc -p tsconfig.test.json`; a `pnpm -r build` plus a
  vitest run is not sufficient evidence that the tests type-check.

## Related

- [285-unified-vitest-workspace-aliases](285-unified-vitest-workspace-aliases.md)
- [161-runtime-enforcement-required-tool-inputs](161-runtime-enforcement-required-tool-inputs.md)
