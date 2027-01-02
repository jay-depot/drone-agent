PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619

DEFECT: D18 / D18-persona-frontmatter
CLAIM: (BUG-008) persona frontmatter was parsed by TWO duplicate regexes and
both degraded silently; an unclosed fence silently produced an
`undefined` tool allowlist. FOLD-IN: a `\w+` key regex could not match
hyphenated plugin ids (`self-improvement:`), silently dropping the key
and its tool lines (reflect lost `principle`, `mark_examined`).
SOURCE: wiki `drone-agent-persona-frontmatter-single-parser-bug-008` (BUG-008);
wiki `drone-agent-persona-loader-hyphenated-key-defect` (fold-in);
ledger `lobster-assimilation-bug-reports-batch-2026-12-09`
CLAIM DATE: BUG-008 page updated 2026-12-10; hyphenated-key page updated 2026-12-10
ANCHOR: drone-agent/src/plugins/persona/loader.ts:10,64,138 (adapter);
drone-common/src/persona-frontmatter.ts:49,57 (shared parser);
drone-swarm-common/src/persona-metadata.ts:12,24 (re-implemented, no RE);
drone-coordinator/src/default-assets.ts:250,259-267,269 (seed);
docs/adr/311-persona-frontmatter-validation.md; docs/adr/index.md:35
INSTRUMENT: Per sub-claim read + one live parse:
(1) grep import/parsePersonaFrontmatter in loader.ts; read body;
(2) grep -rn FRONTMATTER_RE --include=_.ts (repo, non-node_modules);
(3) awk NR 244-272 default-assets.ts;
(4) same block, inspect tool bullets;
(5) ls docs/adr/311_, grep 311 docs/adr/index.md;
(6) node -e over BUILT drone-common/dist/persona-frontmatter.js,
parsing a premountedTools block with plugin id `self-improvement`,
plus a live parse of ~/.drone-agent/personas/reflect/persona.md.
READING: (1) loader.ts:10 `import { parsePersonaFrontmatter } from 'drone-common';`;
:64 `const { fields, body } = parsePersonaFrontmatter(content);`;
:138 same call in loadPersonasFromDir; the body maps `fields.*` onto
DronePersonaDefinition. Loader is an adapter over the shared parser.
(2) `grep FRONTMATTER_RE` -> hits ONLY drone-coordinator-ui/src/lib/
wiki-frontmatter.ts:16 (a different, UI-only parser) and
drone-common/src/persona-frontmatter.ts:49,57 (the shared parser).
ZERO hits in drone-swarm-common. persona-metadata.ts:12
`import { parsePersonaFrontmatter } from 'drone-common';`
:24 `const { fields } = parsePersonaFrontmatter(systemPrompt);`.
(3) default-assets.ts:250 `systemPrompt: \`---`(opens fence);
                   :269 a line that is exactly`---`(closes fence); body follows.
               (4) :259` - swarm__wiki_read`, up to :267 ` - file__glob`— all
                   prefixed. No bare`wiki_read`/`session_list`/`session_get_log`in
                   the coordinator-admin tools block. (PHANTOM_TOOL_REFERENCES at
                   :34-38 lists the old bare names only as a validation constant.)
               (5) docs/adr/311-persona-frontmatter-validation.md exists (Status:
                   Implemented); docs/adr/index.md:35 has the full row.
               (6) parse of`{self-improvement:`block ->
                  `{"self-improvement":["insight","principle","mark_examined"],"file":["read"]}`,
                   valid:true, no diagnostics. Live parse of the installed reflect
                   persona -> premount keys include `self-improvement`with
                  `["insight","principle","mark_examined"]`, valid:true.
VERDICT:       PARTIAL — per sub-claim below; overall the shared-parser BUG-008 class is
               FIXED, and no sub-claim is absent.
SUBCLAIMS:     (1) shared parser + loader-as-adapter  -> PRESENT
               (2) FRONTMATTER_RE gone from drone-swarm-common -> PRESENT
               (3) coordinator-admin fence closes -> PRESENT
               (4) coordinator-admin tool names prefixed, no phantom tools -> PRESENT
               (5) ADR 311 exists + index.md row -> PRESENT
               (6) hyphenated-key symptom closed -> PRESENT
EVIDENCE:      (1) drone-agent/src/plugins/persona/loader.ts:10,64,138;
               drone-common/src/persona-frontmatter.ts:59 parsePersonaFrontmatter.
               (2) drone-swarm-common/src/persona-metadata.ts:12,24; grep shows no
               FRONTMATTER_RE under drone-swarm-common.
               (3) drone-coordinator/src/default-assets.ts:250 `---`, :269 `---`.
               (4) drone-coordinator/src/default-assets.ts:259-267 (prefixed bullets).
               (5) docs/adr/311-persona-frontmatter-validation.md; docs/adr/index.md:35.
               (6) parser key regex drone-common/src/persona-frontmatter.ts:130
               `line.match(/^(\s*)([\w-]+):(.*)$/)`(the widened class); live parse
               retained`self-improvement`.
FIX INPUTS:    Nothing to fix — the class is closed. For any future change: the single
               parser is drone-common/src/persona-frontmatter.ts (key class `[\w-]+`at
               :130); the loader (drone-agent) and the swarm-meta deriver
               (drone-swarm-common) are both adapters over it; ADR 311 D10 required the
               FRONTMATTER_RE deletion, ADR 312 covers the CodeQL re-anchoring.
NOTES:         The`[\w-]+` fix suggested in the hyphenated-key page IS the shipped
behaviour, but it shipped VIA the shared parser rewrite (BUG-008), not
by patching the old standalone scanner — that page correctly marks its
own suggested patch OBSOLETE. The FRONTMATTER_RE symbol still exists,
but only in the coordinator-UI's unrelated wiki-frontmatter.ts and in
the shared parser itself; the drone-swarm-common copy named by BUG-008
is deleted. ADR 312 also exists (docs/adr/312-codeql-polynomial-regex-
frontmatter-parsers.md) and has an index row.
