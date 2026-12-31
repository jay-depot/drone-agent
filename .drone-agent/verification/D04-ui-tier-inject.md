PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619

DEFECT: D4 / D04-ui-tier-inject
CLAIM: resolveToolSelections does not check `exposed`, so a `ui`-tier
capability is injected as an agent tool and only 403s on use. Tier
enforced at invoke, not at inject.
SOURCE: vault bugs.md BUG-004 (~/Obsidian/drone-agent-project/bugs.md)
CLAIM DATE: bugs.md committed 2026-12-30
ANCHOR: drone-coordinator/src/beacon-ws.ts:259 (resolveToolSelections, used at
:215); drone-coordinator/src/routes/extensions.ts:59 (invoke check);
drone-agent/src/plugins/extensions/tools.ts:100 (buildToolDefinition);
drone-core/src/extension-types.ts:36 (`exposed` field)
INSTRUMENT: (a) awk NR 255-276 of beacon-ws.ts (full function body); (b) grep
`exposed` in beacon-ws.ts (expect none); (c) awk NR 30-90 of
routes/extensions.ts (the 403); (d) grep `exposed` across
drone-coordinator/src and drone-swarm-project/src.
READING: beacon-ws.ts:259-276 resolveToolSelections body reads only
`manifest?.capabilities.find(c => c.name === t.capability)` and returns
`{ capability, description, paramSchema }` or `{ capability }`.
`grep -n exposed drone-coordinator/src/beacon-ws.ts` -> exit 1, no match:
the inject path never reads `exposed`.
routes/extensions.ts:59 `  if (caller === 'agent' && cap.exposed === 'ui') {`
-> :60 `return reply.code(403).send({ error: 'Capability is not
               agent-callable', code: 'CAPABILITY_NOT_AGENT_CALLABLE' });`
grep `exposed` in drone-coordinator/src: ONLY routes/extensions.ts:59.
grep `exposed` in drone-swarm-project/src: only the extension's OWN
declarations (capabilities.ts) and its self-filter
(capabilities.ts:314 `capability => capability.exposed !== 'ui'`) and
handlers.ts:104.
VERDICT: CONFIRMED-OPEN
EVIDENCE: drone-coordinator/src/beacon-ws.ts:259-276 (enriches capability, never
reads `exposed`); drone-coordinator/src/routes/extensions.ts:59-64
(`caller === 'agent' && cap.exposed === 'ui'` -> 403). The coordinator's
only `exposed` check is on the invoke route.
FIX INPUTS: (1) Inject path = beacon-ws.ts `resolveToolSelections` (called at :215
to build the forwarded `tools` payload); it must filter `ui`-tier
selections so the caller-aware layer, not the extension, decides what
reaches an agent. (2) The 403 lives at extensions.ts:59, in `invoke`,
caller-aware (`caller === 'agent'`). (3) Agent-side tool construction is
drone-agent/src/plugins/extensions/tools.ts `buildToolDefinition` (:100):
it maps any selection -> a tool definition, with no tier field to consult.
(4) `exposed?: 'mcp' | 'ui'` is typed at drone-core/src/extension-types.ts:36.
NOTES: Not a tier bypass — the tier still holds at invoke, so a `ui` capability
cannot be USED. It is an inject-time defense-in-depth gap: the tool is
advertised into the agent's tool list and only fails at invoke. The
reference extension (drone-swarm-project) filters on its own side
(capabilities.ts:314), so nothing enforces it at the coordinator inject
layer.
