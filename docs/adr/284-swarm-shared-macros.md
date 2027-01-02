---
tags:
  [
    decision,
    adr,
    macros,
    slash-commands,
    swarm,
    beacon,
    coordinator,
    coordinator-ui,
    plugin,
  ]
related:
  [
    087-code-quality-cleanup.md,
    226-persona-owned-skills-swarm-scope.md,
    228-persona-metadata-derivation.md,
  ]
---

# 284 — Swarm-shared macros

**Summary**: A macro is a user-authored slash command, defined in a `.macro`
file. Before this ADR a macro was agent-local: it loaded from
`~/.drone-agent/macros/*.macro` and `<cwd>/.drone-agent/macros/*.macro`, and no
other machine saw it. This ADR shares macros across the swarm: a macro authored
in the coordinator UI is stored in the coordinator DB, mirrored to each beacon,
and made invokable on every connected agent, on the same
coordinator → beacon → agent path that skills already use. It also fixes a
latent registration bug: `registerSlashCommand` was append-only, so
`/macro reload` re-read the files but could **not** register a new command — a
`.macro` file added after startup was not invokable, and a swarm macro (which
arrives **after** connect) never could be.

**Status**: Accepted (2026-11-29, branch `feat/swarm-shared-macros`)

## Context

A macro is a user shortcut. A human types the macro command; the macros plugin
replays the macro's steps, each of which is a slash command or a chat prompt.
The model never sees a macro.

Three problems motivated this ADR:

1. **Macros were agent-local.** `loadMacros` read only the user and project
   `.drone-agent/macros` directories. There was no distribution path, so a
   macro authored on one machine did not exist on any other.

2. **The `MacrosCapability` had no consumer.** The macros plugin offered a
   capability that nothing requested. The distribution path needed a provider
   seam, not an offer-with-no-consumer.

3. **`registerSlashCommand` was append-only.** The engine stored a plugin's
   slash commands in a list and added to it. It had no
   `unregisterSlashCommand` and no `listSlashCommands`. So `/macro reload`
   re-read the `.macro` files but could not register a command for a file it
   had not seen at startup. A `.macro` added after startup was not invokable
   until the agent restarted. Swarm macros arrive **after** connect, so a
   distribution path could not work until this was fixed first.

The distribution shape copies the skills/personas path: coordinator DB → beacon
mirror → agent provider → slash command. The precedents are ADR
[226](226-persona-owned-skills-swarm-scope.md) (beacon/coordinator asset with a
scope ladder) and ADR [228](228-persona-metadata-derivation.md) (store the
blob, derive the metadata on read).

## Decision

- **D1 — Distribution only.** Macros are shared plumbing. The model does not
  learn that macros exist, and the model cannot invoke a macro. Model
  invocability is deliberately deferred (see Consequences).
- **D2 — Store.** Shared macros live in the coordinator SQLite DB. They mirror
  to each beacon on the existing 5-minute mTLS sync, exactly like skills.
- **D3 — Precedence.** A macro command resolves by the scope ladder; the lower
  number wins. The order is project (`PRECEDENCE_PROJECT` = 2000), then user
  (`PRECEDENCE_USER` = 3000), then coordinator
  (`PRECEDENCE_COORDINATOR` = 4000), then beacon (`PRECEDENCE_SWARM` = 5000).
  The first provider that supplies the command wins. The existing
  `PRECEDENCE_*` constants are reused, so the ladder is the same object as the
  skills ladder.
- **D4 — Coordinator UI.** A `/macros` page lists, creates, edits, and deletes
  macros. It matches the skills page.
- **D5 — Not persona-ownable.** A macro has no owner: no `personaId`, and no
  owned writer. A macro is a user shortcut, not persona knowledge.
- **D6 — Dynamic slash commands.** The engine gains runtime register **and**
  unregister for slash commands. This fixes the reload bug and lets swarm
  macros arrive after connect.
- **D7 — Reserved names.** A macro must not shadow a built-in slash command.
  `RESERVED_MACRO_COMMANDS` in `drone-core` mirrors the engine's
  `BUILT_IN_SLASH_COMMANDS` (12 commands: `exit`, `quit`, `help`, `clear`,
  `plugins`, `tools`, `systemprompt`, `tool`, `exec`, `debug`, `steer`,
  `btw`). The agent-side plugin skips a reserved macro and warns. The
  beacon and coordinator servers reject a reserved macro with HTTP 400.
- **D8 — Body is the source of truth.** The DB stores the raw `.macro` file
  body. The description is derived from the body on read (the ADR 228
  precedent). The macro row is
  `{ id, description, body, scope: 'local' | 'coordinator', createdAt, updatedAt }`
  — no `key` column and no `personaId`.

### Refinement of ADR 087

ADR [087](087-code-quality-cleanup.md) moved `DroneMacroStep` and
`DroneMacroDefinition` **out** of `plugin-system.ts` and into the macros plugin.
The beacon and the coordinator must now parse a macro body to validate it and to
derive its description, so the types move into a dedicated
`drone-core/src/macro-types.ts` module and the parser moves into
`drone-core/src/macro-parser.ts`. This ADR **refines** ADR 087; it does not
contradict it. The reason ADR 087 moved the types out still holds — they do not
belong in `plugin-system.ts` — and a purpose-built drone-core module satisfies
it.

### Skills use provider plugins; macros use internal disk providers

Skills use **separate** provider plugins (`skill-provider-project`,
`skill-provider-user`). Macros use **internal** disk providers inside the macros
broker. The reason is the default state: macros are `defaultEnabled: true` and
skills are opt-in. Two extra default-on provider plugins would add surface for
no gain. The provider mechanism is identical — both register a
`DroneProvider`-shaped object at a precedence and feed the same broker/registry.

### New optional engine members

The engine gains two **optional** members on `DronePluginRegistration`:

- `unregisterSlashCommand?: (command: string) => boolean` — remove one slash
  command of the owning plugin; returns true when removed.
- `listSlashCommands?: () => DroneSlashCommand[]` — list every registered slash
  command (built-in and plugin).

Both are **optional** so existing test mocks stay valid and a plugin that does
not use the registry is unaffected.

### One shared validation rule

The macro-row validation rule — parse the body, require `id` to equal the
command declared in the body, and reject a reserved id — lives in exactly one
shared helper: `buildMacroRow` in `drone-swarm-common/src/macro.ts`. Both the
beacon and the coordinator call it. The rule is not written twice.

### Agent side

The macros broker offers `DroneMacrosCapability` (`getMacros`, `getMacro`,
`reloadMacros`, `registerProvider`, `unregisterProvider`). The swarm plugin
requests it and registers two providers: `swarm-macro-beacon` at
`PRECEDENCE_SWARM` and `swarm-macro-coordinator` at `PRECEDENCE_COORDINATOR`.
On connect the plugin calls `ctx.macrosCap?.reloadMacros()`, which reloads the
swarm providers and re-registers the per-macro slash commands.

## Consequences

- A macro is now also promotable and demotable with `drone-migrate`
  (`--type macro`); see ADR [286](286-migrate-macro-asset-type.md).
- A macro authored in the coordinator UI is available to every connected agent
  after the next connect or session recycle. Distribution is pull-only; there
  is no live push to a running agent, matching skills.
- The macro reload bug is fixed: a `.macro` file added after startup becomes
  invokable after `/macro reload`, and a deleted file's command stops working
  after `/macro reload`. Swarm macros, which arrive after connect, are
  invokable.
- The **model still does not see macros.** The model-awareness question — does
  the LLM learn that macros exist, and can it invoke them? — is deferred to the
  remote-spawn overhaul, which is the likely first consumer: a caller drives a
  spawned agent with a structured instruction, and a macro is that shape. That
  question is a trust-boundary change (a shared macro can drive an agent's
  slash commands and chat prompts), so any design must add a confirmation step,
  an allowlist of invokable macros, and an author-trust model. It needs its own
  ADR and its own plan.
- The reserved-name guard covers built-in commands and already-registered
  commands. A macro can still shadow another plugin's command if the load order
  changes; this is a known limitation.
- The engine's slash-command registry is now mutable at runtime, so any future
  producer of late-arriving slash commands can use the same seam.

## Does not amend an earlier ADR

This decision **extends** ADR 226's scope-ladder idea to macros; it does not
amend ADR 226. It refines ADR 087 (see above). It follows ADR 228's
store-the-blob, parse-on-read precedent.
