---
tags:
  [
    decision,
    persona,
    frontmatter,
    validation,
    drone-common,
    silent-failure,
    bug-fix,
  ]
related:
  [
    228-persona-resolution-order.md,
    227-memory-promotion.md,
    003-broker-provider.md,
    310-tool-result-size-guard.md,
  ]
---

# 311 — Persona frontmatter validation

**Status**: Implemented

## Context

A persona `.md` file holds YAML frontmatter. The frontmatter sets the tool
allowlist, the tool-call limit, the prompt fragments, and the premounted tools.
Two parsers read this frontmatter, and they used the same regular expression:
the runtime loader (`drone-agent/src/plugins/persona/loader.ts`) and the swarm
metadata deriver (`drone-swarm-common/src/persona-metadata.ts`).

When a persona file opens a frontmatter fence (`---`) and never closes it, the
regular expression fails. Both parsers then took a silent fallback. The loader
treated the whole file as the system prompt and set every structured field to
`undefined`. The result was a persona with **no tool allowlist and no tool-call
limit**, and no error, warning, or log. A tool allowlist that is `undefined` is
not enforced. This is a security-adjacent silent failure.

Three further defects were found:

- A duplicate key was last-wins with no complaint. The real
  `coordinator-wiki-librarian` defect was a duplicate `toolCallLimit` (150, then
  50); the value 50 silently applied.
- An invalid `toolCallLimit` was dropped with no complaint.
- The seeded `coordinator-admin` persona in
  `drone-coordinator/src/default-assets.ts` opened a fence and never closed it,
  and referenced phantom tools. Every fresh coordinator install seeded a broken
  persona.
- The coordinator UI did not check the frontmatter and did not show the resolved
  `toolCallLimit` or the allowlist size. No seed-time check existed.

## Decision

**D1 — One shared pure parser.** A shared pure parser lives in `drone-common`
(`drone-common/src/persona-frontmatter.ts`) and is the single implementation of
the persona frontmatter rule. The loader and the metadata deriver both call it.
No second copy of the regular expression exists.

**D2 — Severity split.** A **missing or unclosed fence** is an `error` (blocking;
the persona is refused). A **duplicate key** and a **non-positive
`toolCallLimit`** are `warning` (the persona still loads, with the defect
reported).

**D3 — Duplicate keys are first-wins.** The first occurrence is used; every
later occurrence is ignored and flagged. This applies to all keys.

**D4 — The loader refuses an error persona.** The `drone-agent` loader refuses
(does not load) a persona whose frontmatter produces an `error` diagnostic. It
logs a warning through the plugin logger and records `{ id, reason, scope }` in a
module-level registry (`getRejectedPersonas()`, `clearRejectedPersonas()`).
`parsePersonaMd(id, content)` keeps its non-throwing signature.

**D5 — CLI bail names the reason.** If the persona named by the `--persona` CLI
flag was refused, session start aborts with
`persona "<id>" could not be loaded: <reason>`. The existing "not found" throw
stays for the genuinely missing case.

**D6 — `drone-agent` depends on `drone-common`.** The loader becomes an adapter
that maps parser output to `DronePersonaDefinition`.

**D7 — Fix the seed; test-only validation.** Close the `coordinator-admin` fence
and convert its tool list to canonical tool names (the old `!exec.*` /
`wiki_read` / `session_*` entries were inert). Seed validation is a **test
only**; there is no runtime guard in `seedDefaultAssets`, because the built-in
personas may be removed later.

**D8 — The UI editor refuses on any diagnostic.** The coordinator UI editor
refuses to save on any diagnostic (warning or error) and shows the resolved
`toolCallLimit` and allowlist count. The persona detail page shows the resolved
values and flags a broken persona.

**D9 — Server enforcement on error only.** The coordinator and the beacon
persona write routes (`POST /personas`, `PUT /personas/:id`) return `400` on an
**error** diagnostic (an unclosed fence). They do not block on warnings — an
automated writer cannot correct its own input. The coordinator→beacon sync path
is trusted and stays unguarded. The agent's beacon and coordinator persona
writers read the JSON error body and include the server message in the thrown
error, so the diagnostic reaches the caller.

**D10 — Delete the duplicate regular expression.**
`persona-metadata.ts` deletes `FRONTMATTER_RE` and the manual scan;
`derivePersonaMetadata` is re-implemented on the shared parser.

**D11 — This ADR.** `docs/adr/311-persona-frontmatter-validation.md`, a row in
`docs/adr/index.md`, and a project-wiki pointer stub.

## Files changed

- `drone-common/src/persona-frontmatter.ts` — new. The shared parser:
  `parsePersonaFrontmatter(content) -> { valid, diagnostics, fields, body }`,
  with the diagnostic types. No `node:` import and no `drone-core` type, so it
  is browser-safe.
- `drone-common/src/index.ts` — export the parser and its types.
- `drone-agent/src/plugins/persona/loader.ts` — adapter over the shared parser;
  the refusal registry and accessors; `loadPersonasFromDir(dir, scope, logger?)`
  refuses an error persona and warns.
- `drone-agent/src/plugins/persona-provider-project/index.ts`,
  `drone-agent/src/plugins/persona-provider-user/index.ts` — pass
  `registration.logger`.
- `drone-agent/src/plugins/persona/index.ts` — session start distinguishes a
  refused persona from a missing one.
- `drone-agent/src/plugins/persona/wizard.ts` — `validatePersonaOutput` throws on
  an invalid candidate.
- `drone-agent/src/plugins/swarm/providers.ts` — `reloadFromBeacon` skips a
  refused persona; the beacon and coordinator persona writers surface the server
  error body.
- `drone-coordinator/src/routes/personas.ts`,
  `drone-beacon/src/routes/personas.ts` — `400` on an error diagnostic.
- `drone-coordinator/src/default-assets.ts` — close the `coordinator-admin`
  fence; canonical tool names.
- `drone-coordinator-ui/src/pages/persona-editor.tsx`,
  `drone-coordinator-ui/src/pages/persona-detail.tsx` — block on diagnostics,
  show the resolved values, flag a broken persona.
- `drone-agent/package.json`, `drone-coordinator/package.json`,
  `drone-beacon/package.json` — add `drone-common`.

## Consequences

The frontmatter rule lives in one pure function, so the loader and the metadata
deriver cannot drift. A structurally broken persona is refused at load, at the
wizard, and at the write routes. The operator sees the resolved values while
editing and reading. A tool allowlist is no longer silently unenforced.

Warnings do not block a write; an automated writer that emits a duplicate key
still succeeds with the defect reported.

## Validation

LSP clean; lint clean; `pnpm -r run build` clean; `tsc -p tsconfig.test.json`
clean; `pnpm run test` passes. No persona frontmatter regular expression remains
outside `drone-common/src/persona-frontmatter.ts`. `drone-common` builds with
`"types": []` and no `node:` import. A persona with an unclosed fence is not
loaded, the logger warns, and the id is in `getRejectedPersonas()`. `--persona`
naming a refused id aborts session start with the reason. A duplicate key warns
and keeps the first value; a non-positive `toolCallLimit` warns and is dropped.
Every seeded persona parses valid; the librarian resolves `toolCallLimit === 150`
and a 12-tool allowlist. Coordinator and beacon `POST`/`PUT` with an unclosed
fence return `400`; the valid cases still return `201` / `200`. The editor
refuses to save on any diagnostic; the detail page flags a broken persona. Each
new or changed test fails when its source change is reverted (the parser error
branch, the duplicate warning, the loader skip, the route `400`, the seed fence).
