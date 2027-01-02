DEFECT: D8 / followup-mcp-server-allowlist-unenforced
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619
CLAIM: `mcp.servers.<id>.allowedTools` is computed into a `serverAllowlists` map and never read (write-only), so the per-server MCP tool allowlist is unenforced; `filteredToolCount` overstates filtering.
SOURCE: memory `followup-mcp-server-allowlist-unenforced` (open since 2026-10-08)
CLAIM DATE: 2026-10-08
ANCHOR: drone-agent/src/plugins/mcp/index.ts:186 (declaration) and :706 (write)
INSTRUMENT: rg -n serverAllowlists over the whole workspace; rg -n filteredToolCount; read plugin-engine.ts:1110-1125
READING: `rg -n serverAllowlists drone-agent/src/` returns exactly two hits, both writes:

- drone-agent/src/plugins/mcp/index.ts:186 `const serverAllowlists = new Map<string, Set<string> | undefined>();`
- drone-agent/src/plugins/mcp/index.ts:706 `serverAllowlists.set(serverId, allowedToolSet);`
  No `.get`/`.has`/iteration anywhere. Workspace-wide `rg` adds only doc hits (ADR 240, ADR 336). `filteredToolCount` is still computed at :713 `connection.state.filteredToolCount = tools.length - allowlistedCount;` and initialized at :446 / client.ts:1385. CONTRAST: per-persona `allowedTools` IS enforced — plugin-engine.ts:1114-1122 `personaCap.getFilteredTools(descriptors)` at the `runtime__list_tools` seam.
  VERDICT: CONFIRMED-OPEN
  EVIDENCE: drone-agent/src/plugins/mcp/index.ts:186 and :706 are the only two `serverAllowlists` references in drone-agent/src — both writes. drone-agent/src/plugins/mcp/index.ts:713 `connection.state.filteredToolCount = tools.length - allowlistedCount;`. drone-agent/src/runtime/plugin-engine.ts:1122 `? personaCap.getFilteredTools(descriptors)` (persona allowlist enforced).
  FIX INPUTS: `allowedToolSet` feeds only `allowlistedCount` (:707-710) → `filteredToolCount` (:713). Enforcement was lost when ADR 105 deleted the per-server `__mount_tool` meta-tools. Fix options: enforce at the `runtime__list_tools`/persona seam, enforce at mount, or delete the field. Do not use `filteredToolCount` as an "available tool count".
  NOTES: Memory cited :178 and :332; re-derived to :186 and :706 (drift of +8 / +374 lines — file grew). ADR 240 and ADR 336 both independently record the write-only status, corroborating the finding. `mcp__server_status` still reports the misleading count.
