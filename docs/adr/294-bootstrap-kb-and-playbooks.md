---
tags:
  [
    decision,
    drone-agent,
    bootstrap,
    knowledge-base,
    playbooks,
    cron,
    config,
    memory-ingest,
  ]
related:
  [
    291-coordinator-ui-bundle.md,
    245-swarm-memory-rag.md,
    260-keyword-wiki-index-and-beacon-fusion.md,
  ]
---

# 294 — Bootstrap plugin as a knowledge base and playbooks

**Summary**

The `bootstrap` plugin held three interactive workflows (`bootstrap__project`,
`bootstrap__user`, `bootstrap__swarm-memory`) that wrote configuration for the
user. This ADR deletes all three and the `bootstrap__analyze` tool, and replaces
them with a knowledge base plus a set of setup playbooks that the agent reads
through two tools. It also builds the `cron` plugin and adds `config__merge`,
and it decomposes the memory-ingest installer so that no installer tool remains.

**Status**: Implemented (branch `feat/bootstrap-plugin-overhaul`, 2026-12-06)

## Context

The plugin's workflows duplicated work the agent can do with general tools, and
they were hard to keep correct — the `bootstrap__swarm-memory` workflow appended
a cron entry without a check, so a second run produced a duplicate. The plugin
also carried project-detection code (`bootstrap__analyze`) that the agent did
not need, because the agent can inspect a project directly.

The seed plans `plan-cron-plugin` and `plan-seed-memory-ingest-install-tool`
were waiting for a home. The cron failure above is exactly what a marker-keyed
cron tool prevents.

## Decisions

**D1 — The plugin becomes a knowledge base and playbooks.** The plugin serves
content the agent reads, not configuration it writes. It registers two tools:
`bootstrap__list` (with an optional `kind` filter) and `bootstrap__read`
(by id). It registers a `# Bootstrap` header prompt fragment that lists every
non-template item and points at `bootstrap__read`. It offers no capability and
registers no workflow, no slash command, and no help snippet. The plugin stays
opt-in (`defaultEnabled: false`); `first-run.tsx` is unchanged.

**D2 — Three removals.** Delete `bootstrap__analyze` and `project-detect.ts`;
delete `swarm-memory.ts` and `swarm-memory-scripts.ts`; delete
`test/plugins/bootstrap/swarm-memory.test.ts`. The `bootstrap__project` and
`bootstrap__user` workflows are deleted with the plugin rewrite.

**D3 — One manifest, pure-body markdown.** All items are listed in a single
`content/manifest.json`: `{"items": [{"id", "kind", "title", "description",
"file"}, ...]}`. `kind` is `reference`, `playbook`, or `template`. The markdown
files hold a body only (no frontmatter). There are 8 references, 7 playbooks,
and 2 templates. The fragment hides the templates; `bootstrap__list` returns
them. (Note, added 2026-12-11: this count is a record of the decision. The
manifest now holds 9 references, because `native-dependencies` was added later.
Treat `content/manifest.json` as the source of truth for the item list and the
counts.)

**D4 — Content resolution ladder.** `loadBootstrapContent` resolves the content
directory in exactly two steps: `BOOTSTRAP_CONTENT_PATH` when set and
non-empty, else `__dirname/content`. There is no `docs/` fallback. On a missing
manifest the loader warns once, serves an empty list, and `bootstrap__read`
throws a clear "content was not found" error.

**D5 — Packaging.** `tsc` does not copy `.md` files, so `drone-agent`'s build
script becomes `tsc -b && node scripts/copy-content.mjs`. The new
`drone-agent/scripts/copy-content.mjs` reads the manifest, checks that every
referenced file exists, and copies the whole content directory to
`dist/plugins/bootstrap/content` — the precedent set by ADR
[291](291-coordinator-ui-bundle.md). The `files` field stays `["dist"]`. A
packaging test calls `copyContent` and asserts the destination holds every file.

**D6 — The cron plugin.** A new `cron` plugin manages crontab entries. It uses
`execFile` only (never a shell string), keys every entry by a marker comment
line, and `ensureEntry` replaces the line under an existing marker instead of
appending a duplicate. It offers `DroneCronCapability` (new in `drone-core`)
and registers `cron__list`, `cron__ensure`, and `cron__remove`. Entries are
written through a temp file plus `crontab <file>`, so no stdin is involved.

**D7 — `config__merge`.** A new tool on the existing `config` plugin merges an
object into a JSON file. It reuses `mergeConfig` and `validateConfigFile` from
`drone-swarm-common`. With `validate="server-config"` the merged object is
checked against the server config schema and a failed check refuses the write.
The write is atomic (temp file plus rename). The tool can write any JSON file,
including server config files that `config__set` cannot reach because it
validates only agent-config keys.

**D8 — The memory-ingest installer is decomposed.** No installer tool remains.
The `memory-ingest` playbook drives general tools step by step: `exec__run` to
make the bin directory and to chmod the scripts (there is no chmod tool),
`bootstrap__read` to fetch the two template scripts, `exec__run` to substitute
`@DRONE_SWARM@` and `@DRONE_AGENT@`, `file__write` to install them,
`cron__ensure` for the hourly entry, and `config__merge` for the coordinator's
`sessionEnd` trigger. The scripts read `DRONE_COORDINATOR_URL` from the
environment; the playbook tells the agent to discuss safe storage of that
variable with the user and prescribes no mechanism.

**D9 — Playbook shape.** Every playbook has five sections in a fixed order:
`## What this gives you`, `## What you need`, `## Steps`, `## Verify`,
`## Common problems`. A gate test extracts every `<plugin>__<tool>` token from
every playbook body and asserts the engine knows that tool, so a playbook can
not name a tool that does not exist.

## Consequences

The user runs `drone-agent --plugin bootstrap`, answers the provider questions,
and asks the agent for help. Setup knowledge now ships as data, so it can be
edited without touching plugin code. Two new general tools (`cron__ensure`,
`config__merge`) serve other setup tasks too. The date-stamped known-issues list
in the `troubleshooting` item must be deleted when the networking fixes land.
