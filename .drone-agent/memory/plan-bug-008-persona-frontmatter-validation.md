---
key: plan-bug-008-persona-frontmatter-validation
tags:
  - plan
  - bug-008
  - persona
  - frontmatter
  - validation
  - drone-common
  - silent-failure
created: 2026-12-10T01:26:32.004Z
updated: 2026-12-10T01:26:32.004Z
---

# Plan — BUG-008: Persona frontmatter silent-degrade fix

## 1. What and why

A persona `.md` file holds YAML frontmatter. The frontmatter sets the tool
allowlist, the tool-call limit, the fragments, and the premounted tools. Two
separate parsers read this frontmatter and they use the same regular expression:
the runtime loader (`drone-agent/src/plugins/persona/loader.ts`) and the swarm
metadata deriver (`drone-swarm-common/src/persona-metadata.ts`).

When a persona file opens a frontmatter fence (`---`) and never closes it, the
regular expression fails. Both parsers then take a silent fallback. The loader
treats the whole file as the system prompt and sets every structured field to
`undefined`. The result is a persona with **no tool allowlist and no tool-call
limit**, and no error, warning, or log. A tool allowlist that is `undefined` is
not enforced. This is a security-adjacent silent failure.

We also found:

- A duplicate key is last-wins with no complaint. The real
  `coordinator-wiki-librarian` defect was a duplicate `toolCallLimit` (150, then
  50); the value 50 silently applied.
- An invalid `toolCallLimit` is dropped with no complaint.
- The seeded `coordinator-admin` persona in
  `drone-coordinator/src/default-assets.ts` opens a fence and never closes it.
  Every fresh coordinator install seeds a broken persona.
- The coordinator UI does not check the frontmatter and does not show the
  resolved `toolCallLimit` or allowlist size.
- No seed-time check exists.

Goal: one shared, browser-safe frontmatter parser. Refuse structurally broken
files. Warn on the recoverable defects. Make the resolved values visible. Fix
the seed. Add tests that fail if the fix is reverted.

## 2. Decisions (all explicit)

- **D1.** A shared pure parser lives in `drone-common` and is the single
  implementation of the persona frontmatter rule. The loader and the metadata
  deriver both call it. No second copy of the regular expression.
- **D2.** Severity split. A **missing or unclosed fence** is an `error` (blocking,
  the persona is refused). A **duplicate key** and a **non-positive
  `toolCallLimit`** are `warning` (the persona still loads, with the defect
  reported).
- **D3.** Duplicate keys are **first-wins**: the first occurrence is used, every
  later occurrence is ignored and flagged. This applies to all keys.
- **D4.** The `drone-agent` loader refuses (does not load) a persona whose
  frontmatter produces an `error` diagnostic. It logs a warning through the
  plugin logger and records `{ id, reason, scope }` in a module-level registry.
  `parsePersonaMd(id, content)` keeps its current **non-throwing** signature.
- **D5.** If the persona named by the `--persona` CLI flag was refused, session
  start aborts with a message that names the reason. The existing "not found"
  throw stays for the genuinely missing case.
- **D6.** `drone-agent` takes a new dependency on `drone-common`. The loader
  becomes an adapter that maps parser output to `DronePersonaDefinition`.
- **D7.** Seeds: close the `coordinator-admin` fence and convert its tool list to
  canonical tool names (the current `!exec.*` / `wiki_read` / `session_*` entries
  are inert). Seed validation is a **test only** (no runtime guard in
  `seedDefaultAssets`) — the lightest impact, because the built-in personas may
  be removed later.
- **D8.** The coordinator UI editor **refuses to save** on any diagnostic
  (warning or error) and shows the resolved `toolCallLimit` and allowlist count.
  The persona detail page shows the resolved values and flags a broken persona.
- **D9.** Server enforcement: the coordinator and the beacon persona write
  routes (`POST /personas`, `PUT /personas/:id`) return `400` on an **error**
  diagnostic (unclosed fence). They do not block on warnings — an automated
  writer cannot correct its own input. The coordinator→beacon sync path is
  trusted and stays unguarded.
- **D10.** The frontmatter regular expression is deleted from
  `persona-metadata.ts`; that function is re-implemented on the shared parser.
- **D11.** This fix gets **ADR 311** (`docs/adr/311-persona-frontmatter-validation.md`),
  a row in `docs/adr/index.md`, and a project-wiki pointer stub.

## 3. Steps

Each step lists its agent, files, dependencies, and tests. Execute in order.

### Step 1 — Add the shared parser to `drone-common`

- **Agent:** coder. **Depends on:** none.
- **Files:** `drone-common/src/persona-frontmatter.ts` (new),
  `drone-common/src/index.ts` (add one export).
- **Rule:** no `node:` import and no `drone-core` type. The package
  `tsconfig.json` sets `"types": []`, so a `node:` import is a compile error.
- **API:**

```ts
export type PersonaFrontmatterSeverity = 'error' | 'warning';

export type PersonaFrontmatterDiagnosticCode =
  'unclosed-frontmatter' | 'duplicate-key' | 'invalid-tool-call-limit';

export type PersonaFrontmatterDiagnostic = {
  severity: PersonaFrontmatterSeverity;
  code: PersonaFrontmatterDiagnosticCode;
  key?: string;
  message: string;
};

export type PersonaFrontmatterFields = {
  name?: string;
  description?: string;
  uiColor?: string;
  toolCallLimit?: number;
  allowedTools?: string[];
  allowedSkills?: string[];
  promptFragments?: string[];
  premountedTools?: Record<string, string[]>;
};

export type PersonaFrontmatterResult = {
  valid: boolean;
  diagnostics: PersonaFrontmatterDiagnostic[];
  fields: PersonaFrontmatterFields;
  body: string;
};

export function parsePersonaFrontmatter(
  content: string
): PersonaFrontmatterResult;
```

- **Behavior:**
  - Use the same leading-fence regular expression:
    `/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/`.
  - If the content does **not** start with `---\n`: legitimate no-frontmatter.
    Return `{ valid: true, diagnostics: [], fields: {}, body: content }`.
  - If the content starts with `---\n` and the regular expression does **not**
    match: unclosed fence. Return
    `{ valid: false, diagnostics: [<error, code 'unclosed-frontmatter'>],
  fields: {}, body: '' }`.
  - Otherwise scan the frontmatter block. This scan is a faithful port of the
    current `_parsePersonaMdInternal` scanner: quote stripping
    (`'…'` and `"…"`), the flat arrays `fragments` / `skills` / `tools`, the
    nested map `premountedTools` (indent distinguishes a plugin id from a
    top-level key), and the `color` / `uiColor` / `tint` aliases (all three set
    `fields.uiColor`).
  - A key that is **present with an empty value** sets the field to `''` (for
    `name` / `description`). This preserves the ADR 228 rule.
  - Duplicate top-level keys: keep the **first** value, set a skip flag for the
    duplicate block, and push a `warning` with code `duplicate-key` and the key
    name.
  - `toolCallLimit`: accept only a finite integer greater than zero. Otherwise
    omit the field and push a `warning` with code `invalid-tool-call-limit`.
  - `body` is the text after the closing fence, **not trimmed**; the caller
    trims.
- **Tests:** `drone-common/test/persona-frontmatter.test.ts` (new). Cover: bare
  content (valid, no fields); well-formed frontmatter; unclosed fence (invalid +
  error); duplicate key (first-wins + warning); non-positive `toolCallLimit`
  (omitted + warning); `premountedTools` nested keys; the `color`/`uiColor`/`tint`
  aliases; closing fence at end-of-file.
- **Prove it bites:** each `error` and `warning` test must fail if the matching
  parser branch is reverted.

### Step 2 — Make the loader an adapter; add the logger and the registry

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-agent/src/plugins/persona/loader.ts`.
- **Changes:**
  - Import `parsePersonaFrontmatter` from `drone-common`.
  - Import `DroneLogger` from `drone-core`.
  - Add the registry and accessors:

```ts
export type RejectedPersona = {
  id: string;
  reason: string;
  scope?: 'user' | 'project';
};
export function getRejectedPersonas(): RejectedPersona[];
export function clearRejectedPersonas(): void;
```

- `_parsePersonaMdInternal(id, content, scope?)` calls the shared parser and
  maps `fields` and `body` to `DronePersonaDefinition`. Defaults stay:
  `name = fields.name ?? id`; `description = fields.description ?? \`Persona: ${id}\``;
`systemPromptOverride = body.trim() || undefined`. This function does **not
  throw**.
- `loadPersonasFromDir(dir, scope, logger?)`:
  - Clear the registry entries whose `scope` equals the current `scope` (so the
    user reload and the project reload do not clobber each other).
  - For each persona file, parse it. If `valid` is false, call
    `logger?.warn(\`persona "${id}" ... ${reason}\`)`, push `{ id, reason, scope }`,
    and **skip** the file. Otherwise push the definition.
- `loadPersonas(projectDir)` continues to load the user dir then the project dir.
- **Tests (this step's own):** extend `drone-agent/test/persona-loader.test.ts`.
  A persona with an unclosed fence is not returned; `getRejectedPersonas()`
  contains its `{ id, reason }`; the fake logger received a warning. A bare file
  still loads.

### Step 3 — Pass the logger from the providers

- **Agent:** coder. **Depends on:** Step 2.
- **Files:** `drone-agent/src/plugins/persona-provider-project/index.ts`,
  `drone-agent/src/plugins/persona-provider-user/index.ts`.
- **Change:** pass `registration.logger` as the third argument to
  `loadPersonasFromDir`.

### Step 4 — Distinguish "refused" from "not found" at session start

- **Agent:** coder. **Depends on:** Step 2.
- **File:** `drone-agent/src/plugins/persona/index.ts` (the `onSessionStart` hook).
- **Change:** when the explicit `--persona` flag does not resolve, look up the id
  in `getRejectedPersonas()`. If present, throw
  `persona "${candidate}" could not be loaded: ${reason}`. Otherwise keep the
  current "not found" message. Keep the lenient `logger.warn` path for the
  env/config candidate.

### Step 5 — Point `derivePersonaMetadata` at the shared parser

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-swarm-common/src/persona-metadata.ts`.
- **Change:** delete `FRONTMATTER_RE` and the manual scan. Re-implement:

```ts
import { parsePersonaFrontmatter } from 'drone-common';

export function derivePersonaMetadata(
  systemPrompt: string,
  id: string
): { name: string; description: string } {
  const { fields } = parsePersonaFrontmatter(systemPrompt);
  return {
    name: fields.name ?? id,
    description: fields.description ?? `Persona: ${id}`,
  };
}
```

- `drone-swarm-common` already depends on `drone-common` (package.json and
  `tsconfig.json` reference). No manifest change.
- **Tests:** `drone-swarm-common/test/persona-metadata.test.ts` must stay green
  (7 cases, including "closing fence ends the file" and the `premountedTools`
  nested-key case).

### Step 6 — Wizard validation

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-agent/src/plugins/persona/wizard.ts` (`validatePersonaOutput`).
- **Change:** call `parsePersonaFrontmatter(candidate)`. If `valid` is false,
  throw with the first `error` diagnostic message. Keep the existing `name` and
  slug checks.
- **Tests:** `drone-agent/test/persona-wizard.test.ts` — an unclosed-frontmatter
  candidate throws.

### Step 7 — Swarm reload skips refused personas

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-agent/src/plugins/swarm/providers.ts` (`reloadFromBeacon`).
- **Change:** for each persona, call `parsePersonaFrontmatter(p.systemPrompt)`.
  If `valid` is false, warn and skip. Otherwise build the definition with the
  existing `parsePersonaMd(p.id, p.systemPrompt)`. Keep the outer `try`/`catch`.

### Step 8 — Coordinator route enforcement

- **Agent:** coder. **Depends on:** Step 1.
- **Files:** `drone-coordinator/src/routes/personas.ts`,
  `drone-coordinator/package.json` (add `"drone-common": "workspace:*"`).
- **Change:** in `POST /personas` and `PUT /personas/:id`, validate
  `request.body.systemPrompt` with the shared parser when the field is present.
  On an `error` diagnostic, return
  `reply.code(400).send({ error: diagnostics[0].message })`. Warnings do not
  block.
- **Tests:** `drone-coordinator/test/routes/personas.test.ts` — POST and PUT with
  an unclosed fence return `400`; the existing valid cases still return `201` /
  `200`.

### Step 9 — Beacon route enforcement and the writer error surface

- **Agent:** coder. **Depends on:** Step 1.
- **Files:** `drone-beacon/src/routes/personas.ts`,
  `drone-beacon/package.json` (add `"drone-common": "workspace:*"`),
  `drone-agent/src/plugins/swarm/providers.ts`.
- **Change:** add the same `400` guard to the beacon `POST`/`PUT`.
- **Change:** in the agent's swarm writers, on a non-2xx response read the JSON
  body and include the server message in the thrown error, so the diagnostic
  reaches the caller. Do this for the beacon writer and the coordinator writer.
- **Tests:** `drone-beacon/test/routes.test.ts` — beacon persona POST/PUT with an
  unclosed fence return `400`.

### Step 10 — Coordinator UI editor

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-coordinator-ui/src/pages/persona-editor.tsx`.
- **Change:**
  - Import `parsePersonaFrontmatter` from `drone-common`.
  - On submit, parse `systemPrompt`. If `diagnostics.length > 0` (any severity),
    set the error to the first diagnostic message and return. Do not save.
  - Below the textarea, render the resolved summary, for example
    `Resolved: toolCallLimit 30 · 13 tools allowlisted`.
  - Render the diagnostics as a list when present.
- **Tests:** `drone-coordinator-ui/src/pages/persona-editor.test.tsx` — unclosed
  frontmatter blocks the save (no POST) and shows the error; the resolved summary
  appears.

### Step 11 — Coordinator UI detail page

- **Agent:** coder. **Depends on:** Step 1.
- **File:** `drone-coordinator-ui/src/pages/persona-detail.tsx`.
- **Change:** parse `persona.systemPrompt`. If `valid` is false, render a warning
  banner with the reason. Always render the resolved summary
  (`toolCallLimit`, allowlist count).
- **Tests:** `drone-coordinator-ui/src/pages/persona-detail.test.tsx` — a broken
  persona shows the warning.

### Step 12 — Fix the `coordinator-admin` seed

- **Agent:** coder. **Depends on:** none.
- **File:** `drone-coordinator/src/default-assets.ts`.
- **Change:** the `coordinator-admin` seed's `systemPrompt` opens with `---` and
  never closes it. Replace the frontmatter block with this canonical form (close
  the fence; the `word`/`session`/`!`-prefixed entries are inert and are
  removed):

```
---
name: coordinator-admin
description: Persona with an overview of the drone framework internals preloaded. Use for setup/maintenance questions and tasks.
color: '#ff8844'
tools:
  - config__*
  - startup__*
  - persona__*
  - skills__*
  - swarm__wiki_read
  - swarm__wiki_search
  - swarm__wiki_list
  - swarm__wiki_lint
  - memory__*
  - search__*
  - file__read
  - file__list
  - file__glob
toolCallLimit: 30
---
```

The prompt body (`# Coordinator Admin` onward) is unchanged.

### Step 13 — Seed-time validation test

- **Agent:** coder. **Depends on:** Steps 8 and 12.
- **File:** `drone-coordinator/test/default-assets.test.ts`.
- **Change:** add a test that seeds into the test DB, then reads each seeded
  persona's stored `systemPrompt` and parses it with `parsePersonaFrontmatter`.
  Assert `valid === true` for every seeded persona. Assert the librarian's
  resolved `toolCallLimit === 150` and `allowedTools?.length === 12`.
- **Note:** this test is a one-line regression test for the whole defect class.
  It must fail if the `coordinator-admin` fence is reverted.

### Step 14 — Loader and parser regression tests

- **Agent:** coder. **Depends on:** Steps 1–2.
- **Files:** `drone-agent/test/persona-tool-call-limit.test.ts`,
  `drone-agent/test/persona-cli-flag.test.ts`, and the new
  `drone-common/test/persona-frontmatter.test.ts`.
- **Cases:**
  - Duplicate `toolCallLimit` (150 then 50): the parsed value is **150**, with a
    `duplicate-key` warning.
  - Non-positive `toolCallLimit`: the field is `undefined`, with an
    `invalid-tool-call-limit` warning.
  - `--persona` naming a refused persona: `onSessionStart` throws
    "could not be loaded".
  - `parsePersonaMd` with an unclosed fence does not throw.
- **Note:** if an existing test asserts the old lenient behavior for an unclosed
  fence, update it to the new behavior and record the reason.

### Step 15 — ADR and docs

- **Agent:** coder (docs). **Depends on:** all code steps.
- **Files:** `docs/adr/311-persona-frontmatter-validation.md` (new),
  `docs/adr/index.md` (add the row for 311),
  `/home/unleet/Obsidian/drone-agent-project/decisions/311-persona-frontmatter-validation.md`
  (pointer stub) and its index entry.
- **Content:** the defect, D1–D11, the files changed, and the validation. Follow
  the `310-tool-result-size-guard.md` shape. Check `docs/adr/index.md` for
  duplicate rows after the edit (see memory
  `followup-adr-index-duplicate-rows-and-missing-entries`).

### Step 16 — Check the work against the plan

- **Agent:** code / reviewer. **Depends on:** all steps.
- Run the full validation list in section 4. Confirm each validation criterion.
  For every new test, confirm it fails when its matching source change is
  reverted.

## 4. Validation criteria

All must pass. Tests are the fast suite (`pnpm run test`).

1. **LSP clean.** `lsp__get_diagnostics` reports no errors or warnings for every
   changed file.
2. **Lint.** `pnpm run lint` passes with zero errors. Prettier reformats every
   touched file. Re-read each file after the lint run before any further edit.
3. **Build.** `pnpm -r run build` passes with zero errors.
4. **Type-check the tests.** `tsc -p tsconfig.test.json` passes. A build and a
   test run do not type-check test files.
5. **Fast tests.** `pnpm run test` passes.
6. **Shared parser is the single implementation.** No `[\\s\\S]*?`-style persona
   frontmatter regular expression remains outside
   `drone-common/src/persona-frontmatter.ts`. Check `persona-metadata.ts` and the
   loader.
7. **Parser is browser-safe.** `drone-common` has no `node:` import and no
   `drone-core` import; `pnpm -r run build` for `drone-common` succeeds with
   `"types": []`.
8. **Refusal works.** A persona file with an unclosed fence is not loaded; the
   plugin logger warns; the id is in `getRejectedPersonas()`.
9. **CLI bail works.** `--persona <a refused id>` aborts session start with a
   message that names the reason.
10. **Warnings work.** A duplicate key warns and keeps the first value. A
    non-positive `toolCallLimit` warns and is dropped.
11. **Seed parses.** `parsePersonaFrontmatter` reports `valid === true` for every
    seeded persona. The librarian resolves `toolCallLimit === 150` and
    `allowedTools.length === 12`.
12. **Server enforcement works.** Coordinator and beacon `POST`/`PUT` with an
    unclosed fence return `400`. A valid persona still returns `201` / `200`.
13. **UI blocks and shows.** The editor refuses to save on any diagnostic and
    shows the resolved limit and allowlist count. The detail page flags a broken
    persona.
14. **Tests bite.** Each new or changed test fails when its source change is
    reverted. Prove this for at least: the parser error branch, the duplicate
    warning, the loader skip, the route `400`, and the seed fence.
15. **Docker (if a Dockerfile changes).** If `drone-common` must be added to a
    runtime stage, run `pnpm docker:smoke-test` and confirm it passes.
16. **ADR recorded.** `docs/adr/311-persona-frontmatter-validation.md` exists,
    `docs/adr/index.md` has exactly one row for it and no duplicate rows, and the
    project-wiki stub resolves.

## 5. Open items and non-goals

- The test-only seed validation is deliberate (D7). If the built-in personas are
  removed before the beta closes, delete the Step 13 test with them.
- The coordinator→beacon sync path is not validated (D9); it is trusted.
- Removing the built-in personas, and the broader tool-canonicalization of every
  seed, are out of scope.

## 6. Execution summary (2026-12-10, code persona, branch `rc/beta-1`)

All 16 steps executed. Commits: 32f00557 (pre-work), then one per step
(cd69d4c8, 871757ba, 988141a4, 587af4e1, 02789353, f8aa7787, efd4a2b2, 917c5318,
5aacfd01, 47f50571, 67bc2f58, afb6681b, 0ddf2c11) plus a final one.

- **Step 1** — `drone-common/src/persona-frontmatter.ts` added; exported from
  `drone-common/src/index.ts`; 9 tests.
- **Step 2** — loader is an adapter; `getRejectedPersonas()` /
  `clearRejectedPersonas()` added; `drone-agent` gained the `drone-common` dep
  (package.json + tsconfig reference).
- **Step 3** — both providers pass `registration.logger`.
- **Step 4** — session start throws `persona "<id>" could not be loaded: <reason>`
  for a refused explicit persona.
- **Step 5** — `derivePersonaMetadata` re-based on the shared parser; the
  duplicate regex deleted.
- **Step 6** — the wizard throws on an invalid candidate.
- **Step 7** — `reloadFromBeacon` skips a refused persona.
- **Step 8** — coordinator `POST`/`PUT /personas` return `400` on an error
  diagnostic; `drone-coordinator` gained the `drone-common` dep.
- **Step 9** — beacon routes return `400`; the agent's swarm persona writers
  surface the server error body (`serverErrorDetail`); `drone-beacon` gained the
  dep.
- **Step 10/11** — the UI editor blocks on any diagnostic and shows the resolved
  summary; the detail page flags a broken persona.
- **Step 12/13** — the `coordinator-admin` seed fence closed and tools made
  canonical; a seed-time validity test added.
- **Step 14** — duplicate-key first-wins, non-throwing `parsePersonaMd` on an
  unclosed fence, and a `--persona` refused-persona bail test.
- **Step 15** — ADR 311 + `docs/adr/index.md` row + project-wiki stub and index
  row.

### Validation (all pass)

LSP clean; `pnpm run lint` clean; `pnpm -r run build` clean;
`tsc -p tsconfig.test.json` clean; `pnpm run test` = 5105 passed / 19 skipped;
below the five bite checks. Criterion 15 is N/A — no Dockerfile changed, and
every relevant Dockerfile already copies and builds `drone-common`.

### Bite checks (each reverted, then restored from `/tmp` backups)

1. Parser error branch → `persona-frontmatter.test.ts` "reports an unclosed fence
   as a blocking error" FAILED.
2. Loader refusal branch → 2 loader tests FAILED.
3. Coordinator POST guard → "POST /personas rejects an unclosed frontmatter fence
   with 400" FAILED.
4. Seed fence → "every seeded persona parses without an error diagnostic" FAILED
   naming `coordinator-admin`.
5. Duplicate-key warning branch → "keeps the first value of a duplicate key and
   warns" FAILED.

No open items were resolved beyond the plan; the non-goals stand unchanged.
