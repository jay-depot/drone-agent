---
key: scratch-lsp-root-plan
tags:
  - scratch
  - lsp
  - plan
created: 2026-12-29T04:25:52.066Z
updated: 2026-12-29T04:25:52.066Z
---

Working notes — LSP project-root fix planning (session 2026-12-28). Goal: decide between A ("don't start project-oriented LSPs outside CWD") and B ("detect correct root and start there").
Facts: single ServerManager in drone-agent/src/plugins/lsp/server.ts; workspaceRoot = process.cwd() set in plugin.ts. Consumers of workspaceRoot: initializeClient rootUri+workspaceFolders (runtime-factory.ts), spawn cwd = cacheDir ?? workspaceRoot, detectKnownLanguageSpecs (workspaceHasMarkers), collectWorkspaceFiles (documents.ts sync), resolveTargetFilePath + parsePositionInput (path.resolve(workspaceRoot, input)), renderDiagnosticsPrompt (path.relative). serverRuntimes keyed by serverId ONLY (no root). findRuntimeForFile matches by extension only.
Classification signal already exists: KnownServerSpec.rootPatterns.length > 0 == "project-oriented" (typescript, pyright, rust-analyzer, gopls, lua, svelte, intelephense). Empty rootPatterns == "ambient" (bash, yaml, json, dockerfile, toml, css, html).
