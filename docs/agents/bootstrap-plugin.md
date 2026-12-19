# Bootstrap Plugin

The `bootstrap` plugin is a knowledge base about the drone software plus a set of setup playbooks. The agent reads both through two tools. It is not enabled by default — use `--plugin bootstrap` to enable it.

## Tools

- **`bootstrap__list`** — Lists the content items. Optional `kind` filter (`reference`, `playbook`, or `template`). Returns each item's `id`, `kind`, `title`, and `description`.
- **`bootstrap__read`** — Reads one item by `id`. Returns the item's metadata plus its markdown body. A bad id throws and names the available ids.
- **`bootstrap__enable_plugin`** — Enables one or more plugins in the running session (ADR 330). Resolves the required dependency closure in one call, in dependency order. `persist: true` also writes `enabledPlugins.<id>` to a config file (`scope: 'project'` by default). It does not mount tools; the result tells the agent to mount them with `runtime__mount_tool`.

There is no install tool and no setup workflow. The playbooks drive general tools (`exec__run`, `file__write`, `cron__ensure`, `config__merge`) step by step.

## Prompt fragment

A `# Bootstrap` header fragment lists every non-template item and tells the agent to call `bootstrap__read` with an id. When the content is missing the fragment renders nothing, so the section disappears.

## Content

Items live under `plugins/bootstrap/content/`:

- `manifest.json` — the single source of the item list. Shape: `{"items": [{"id", "kind", "title", "description", "file"}, ...]}`.
- `knowledge/` — 9 reference items.
- `playbooks/` — 7 playbook items.
- `templates/` — 2 template script items (hidden from the fragment, listed by `bootstrap__list`).

## Resolution ladder

`loadBootstrapContent` resolves the content directory in exactly two steps:

1. `BOOTSTRAP_CONTENT_PATH`, when set and non-empty.
2. Otherwise `__dirname/content`.

There is no `docs/` fallback. When the manifest is missing the loader warns once, serves an empty list, and `bootstrap__read` throws a clear "content was not found" error.

## Packaging

`tsc` never copies `.md` files, so `drone-agent`'s build script runs `node scripts/copy-content.mjs` after `tsc -b`. That script reads the manifest, checks that every referenced file exists, and copies the whole content directory to `dist/plugins/bootstrap/content`.
