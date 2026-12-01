---
key: followup-migrate-cli-lacks-macro-asset-type
tags:
  - followup
  - macros
  - migration
  - drone-migrate
  - adr-284
  - swarm
created: 2026-11-30T00:35:10.305Z
updated: 2026-11-30T00:35:10.305Z
---

Gap (verified 2026-11-29, branch feat/swarm-shared-macros, HEAD after 3fdf12ed): ADR 284 made macros a swarm-scoped asset type (coordinator DB -> beacon mirror -> agent providers, authored via the coordinator UI /macros page), but the `drone-migrate` CLI (`drone-agent migrate`) was NOT extended. It still promotes/demotes only persona|skill|insight|principle|wiki.

Evidence:

- drone-agent/src/runtime/migration/types.ts:5 — `AssetType = 'persona' | 'skill' | 'insight' | 'principle' | 'wiki'` (no 'macro').
- promote.ts:29-57 / demote.ts:20-90 — type if/else chains have no macro branch; fall through to "Unsupported asset type for promotion/demotion".
- beacon-client.ts:8-21 — getBeaconEndpoint switch has no /macros case.
- listing.ts:19-24 — no listLocalMacros; public-api.ts:29-39 listAllAssets never iterates macros.
- migrate.ts:154 — help text still lists the five types.
- `grep -rn macro drone-agent/src/runtime/migration` => 0 hits. Commit 3fdf12ed touches no migration file; last touch was 7dbf211b (2026-10-05).

So macros can currently be authored/edited swarm-wide but not PROMOTED from local project/user scope via the CLI. Decide: extend AssetType + promote/demote/beacon-client/listing, or declare macros deliberately UI-authored-only (D2/D4 of ADR 284 imply the latter was intended, but it's undocumented as a limitation).

---

**RESOLVED 2026-12-01** (branch `feat/swarm-shared-macros`, plan `plan-migrate-macro-asset-type`).
`macro` is now a first-class migration asset type: `AssetType` includes `'macro'`, `getBeaconEndpoint`
returns `/macros`, and list/promote/demote/batch all handle macros. The id is derived from the parsed
command in the body (`macroId(parseMacroFile(...).command)`), not the file name. The beacon DELETE
guard was relaxed in `macros.ts`, `skills.ts`, and `personas.ts` so a coordinator-scoped delete
propagates (the `personaId` guard in skills is kept). See ADR 286. This also fixed the latent
`--move`/`--pull` delete-propagation issue this gap first surfaced.
