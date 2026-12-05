---
key: plan-seed-bootstrap-kb-and-playbooks
tags:
  - plan-seed
  - beta
  - bootstrap
  - knowledge-base
  - playbooks
created: 2026-12-05T19:06:04.339Z
updated: 2026-12-05T19:06:04.339Z
---

# Plan Seed: Bootstrap Knowledge Base and Playbooks

## Status

SEED. Not ready for hand-off. The content does not exist yet. The structure needs a decision.

## Goal

Change the bootstrap plugin into two parts:

1. A knowledge base about how the drone software works.
2. A set of playbooks for common setup tasks.

## Why

The install instructions must become simple:

```bash
npx drone-agent --plugin bootstrap
```

Then the user answers the provider questions. Then the user asks the agent for help setting up the rest.

Today the bootstrap plugin holds three workflows. Jettison all three. See "Removals".

## What stays

`first-run.tsx` stays unchanged. It ensures the user has an LLM. It is separate from the bootstrap plugin. Do not change it.

## Removals

Remove these workflows from the bootstrap plugin:

- `bootstrap__project`
- `bootstrap__user`
- `bootstrap__swarm-memory`

Keep the `bootstrap__analyze` tool only if it is useful to the playbooks. Decide this.

## The plugin stays opt-in

The plugin stays opt-in. The user runs `--plugin bootstrap`. Do not enable it by default.

## The knowledge base

The knowledge base explains how the drone software works. It is for users, not for developers.

**Decision needed:** the source of the content.

- (A) Ship the existing `docs/agents/*.md` files. They are contributor docs.
- (B) Write new user-facing content in the plugin directory.
- (C) Both. Ship new user-facing content. Reference the contributor docs for depth.

Recommended: (C).

The content must be framed around user needs. Use swarm memory to find the user-facing framing.

## The playbooks

One playbook per task. The seven playbooks:

1. Standalone agent
2. Beacon
3. Coordinator
4. Memory ingest
5. Gateway chat agents
6. Multi-agent swarm
7. Swarm project

Each playbook says: what the setup gives you, what you need, and which tools to call.

## The mechanism

1. Markdown files in the plugin directory. Example: `drone-agent/src/plugins/bootstrap/knowledge/*.md` and `.../playbooks/*.md`.
2. Copy the markdown to `dist/` at build time.
3. Two tools: `bootstrap__list` and `bootstrap__read`.
   - `bootstrap__list` lists the knowledge base items and the playbooks with descriptions.
   - `bootstrap__read` reads one item by id.
4. A `# Bootstrap` header prompt fragment. The fragment tells the agent that the knowledge base exists.
5. Resolve the content path relative to the package first. Fall back to the repo `docs/` directory. This matches the pattern of `resolveUiDistPath()`.

The design is close to the skills system. This is correct.

## Open questions

1. Which content source (A, B, or C)?
2. The exact list of knowledge base items. The playbooks are known. The reference items are not.
3. Does `bootstrap__analyze` stay?
4. Do the playbooks get an id namespace separate from the knowledge base items, or one shared list?
5. The install path: package-relative first, repo `docs/` fallback. Confirm.

## Related

- The `roadmap` memory, Workstream 6.
- `plan-cron-plugin` — the playbooks drive the tools this plugin adds.
- `plan-seed-memory-ingest-install-tool` — the memory-ingest playbook drives that tool.
---
key: plan-seed-bootstrap-kb-and-playbooks
tags:
  - plan-seed
  - beta
  - bootstrap
  - knowledge-base
  - playbooks
created: 2026-12-05T19:06:04.339Z
updated: 2026-12-05T19:06:04.339Z
---

# Plan Seed: Bootstrap Knowledge Base and Playbooks

## Status

SEED. Not ready for hand-off. The content does not exist yet. The structure needs a decision.

## Goal

Change the bootstrap plugin into two parts:

1. A knowledge base about how the drone software works.
2. A set of playbooks for common setup tasks.

## Why

The install instructions must become simple:

```bash
npx drone-agent --plugin bootstrap
```

Then the user answers the provider questions. Then the user asks the agent for help setting up the rest.

Today the bootstrap plugin holds three workflows. Jettison all three. See "Removals".

## What stays

`first-run.tsx` stays unchanged. It ensures the user has an LLM. It is separate from the bootstrap plugin. Do not change it.

## Removals

Remove these workflows from the bootstrap plugin:

- `bootstrap__project`
- `bootstrap__user`
- `bootstrap__swarm-memory`

Keep the `bootstrap__analyze` tool only if it is useful to the playbooks. Decide this.

## The plugin stays opt-in

The plugin stays opt-in. The user runs `--plugin bootstrap`. Do not enable it by default.

## The knowledge base

The knowledge base explains how the drone software works. It is for users, not for developers.

**Decision needed:** the source of the content.

- (A) Ship the existing `docs/agents/*.md` files. They are contributor docs.
- (B) Write new user-facing content in the plugin directory.
- (C) Both. Ship new user-facing content. Reference the contributor docs for depth.

Recommended: (C).

The content must be framed around user needs. Use swarm memory to find the user-facing framing.

## The playbooks

One playbook per task. The seven playbooks:

1. Standalone agent
2. Beacon
3. Coordinator
4. Memory ingest
5. Gateway chat agents
6. Multi-agent swarm
7. Swarm project

Each playbook says: what the setup gives you, what you need, and which tools to call.

## The mechanism

1. Markdown files in the plugin directory. Example: `drone-agent/src/plugins/bootstrap/knowledge/*.md` and `.../playbooks/*.md`.
2. Copy the markdown to `dist/` at build time.
3. Two tools: `bootstrap__list` and `bootstrap__read`.
   - `bootstrap__list` lists the knowledge base items and the playbooks with descriptions.
   - `bootstrap__read` reads one item by id.
4. A `# Bootstrap` header prompt fragment. The fragment tells the agent that the knowledge base exists.
5. Resolve the content path relative to the package first. Fall back to the repo `docs/` directory. This matches the pattern of `resolveUiDistPath()`.

The design is close to the skills system. This is correct.

## Open questions

1. Which content source (A, B, or C)?
2. The exact list of knowledge base items. The playbooks are known. The reference items are not.
3. Does `bootstrap__analyze` stay?
4. Do the playbooks get an id namespace separate from the knowledge base items, or one shared list?
5. The install path: package-relative first, repo `docs/` fallback. Confirm.

## Related

- The `roadmap` memory, Workstream 6.
- `plan-cron-plugin` — the playbooks drive the tools this plugin adds.
- `plan-seed-memory-ingest-install-tool` — the memory-ingest playbook drives that tool.
