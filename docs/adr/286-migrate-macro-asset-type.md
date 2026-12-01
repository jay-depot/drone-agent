---
tags: [decision, adr, migration, macros, swarm, beacon, cli]
related: [020-local-to-swarm-migration.md, 284-swarm-shared-macros.md]
---

# 286 — Macro asset type for the migration CLI

**Summary**: ADR [284](284-swarm-shared-macros.md) made a macro a swarm asset
type: the coordinator stores it, the beacon mirrors it, and the agent loads it.
The migration CLI (`drone-migrate` and `drone-agent migrate`) did not know the
`macro` type, so a local `.macro` file could not be promoted to the swarm. This
ADR gives the `macro` type full parity with persona, skill, insight, principle,
and wiki: a macro can be listed, promoted, demoted (`--pull`), and batch
migrated. It also fixes a beacon bug: the beacon pushed a delete to the
coordinator only when the row scope was `local`, so a delete of a
coordinator-scoped row did not propagate, and the next sync restored the row.

**Status**: Accepted (2026-12-01, branch `feat/swarm-shared-macros`)

## Context

ADR 284 shares macros on the coordinator → beacon → agent path. The server side
exists: the coordinator serves `/api/macros` and the beacon serves `/macros`,
both with POST/GET/PUT/DELETE. But the migration CLI only understood five asset
types. `AssetType` did not include `'macro'`, `getBeaconEndpoint` had no
`/macros` case, and `promoteAsset`/`demoteAsset` returned "Unsupported asset
type" for a macro. So a user could not promote a local macro to the swarm.

Two facts shaped the design:

1. **A macro's id comes from its body, not its file name.** The macros loader
   keys each macro by the command declared in the body and ignores the file
   name. The server's `buildMacroRow` requires the request `id` to equal the
   command in the body. A file named `deploy.macro` whose body says `#! /ship`
   is macro id `ship`, not `deploy`. A filename-derived id would actively break
   promotion for any file whose name differs from its command.

2. **The beacon dropped a coordinator-scoped delete.** `pushDeleteMacroOnCoordinator`
   (and the skill and persona equivalents) returned early when the row scope was
   not `local`. A delete of a coordinator-scoped row therefore never reached the
   coordinator, and the next 5-minute sync restored the row. The CLI would
   report a successful delete, then the macro would return.

## Decision

- **D1 — Full parity.** The CLI supports `list`, `promote`, `demote` (`--pull`),
  and batch (`--from`) for macros, matching every other asset type.
- **D2 — Id comes from the body, not the file name.** The id is the macro
  command without the leading slash, obtained by parsing the file
  (`macroId(parseMacroFile(content, path).command)`). Lookup scans the directory
  and parses each `*.macro`. Duplicate commands dedupe first-wins. A file name
  that does not match its command warns; it does not fail. `--id X` resolves by
  parsed command. Demote writes `<id>.macro`.
- **D3 — Local location.** `<base>/.drone-agent/macros/<id>.macro`, where
  `<base>` is the project directory for `project` scope and the home directory
  for `user` scope. This matches the macros loader.
- **D4 — Payload.** `{ id, body }`. `body` is the raw `.macro` file text. There
  is no frontmatter wrapper. `id` is the command without the leading slash.
- **D5 — Endpoint.** `getBeaconEndpoint('macro')` returns `/macros`.
- **D6 — Surface the server error.** `postBeaconAsset`, `putBeaconAsset`, and
  `deleteBeaconAsset` return the parsed server error body
  (`{ ok: true } | { ok: false; error }`). The migrate code puts the reason into
  `MigrateResult.error`. There is no local pre-validation: the reserved-name rule
  and the body rule stay on the server.
- **D7 — Not persona-ownable.** There is no `--persona-id` path for macros. This
  follows ADR 284 D5.
- **D8 — Beacon delete propagation.** The DELETE push guard is relaxed in three
  beacon route modules (`macros.ts`, `skills.ts`, `personas.ts`). A delete of a
  coordinator-scoped row now propagates to the coordinator. The POST and PUT
  guards are unchanged. The `personaId` guard in skills is kept: an owned skill
  is private and never syncs.

## Notes

- **The macro id is the parsed command, not the file name.** The loader keys by
  the command. The server `buildMacroRow` requires `id === command`. So the file
  name is not the id. This is the one rule that the scan helper
  (`scanLocalMacros` in `drone-agent/src/runtime/migration/macros.ts`) owns; the
  rule is not written twice.
- **The beacon delete guard now propagates a coordinator-scoped delete.** The
  POST and PUT guards are unchanged.

## Consequences

- A macro is now promotable, demotable, listable, and batch-migratable with
  `drone-migrate` / `drone-agent migrate`.
- The model still does not see macros. No prompt fragment mentions a macro and
  no macro tool exists. This ADR does not change that.
- `--list` parses every `*.macro` file to find its command, so listing is
  O(number of macro files). This is acceptable at the current scale.

## Does not amend an earlier ADR

This decision **extends** ADR [284](284-swarm-shared-macros.md); it does not
amend it. It follows ADR [020](020-local-to-swarm-migration.md).
