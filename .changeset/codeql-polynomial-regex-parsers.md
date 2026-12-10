---
'drone-common': patch
'drone-agent': patch
---

Clear the CodeQL "Polynomial regular expression used on uncontrolled data"
alerts (ADR 312). Six regexes lose a redundant whitespace quantifier or gain a
non-whitespace anchor: `drone-common/src/persona-frontmatter.ts` (lines 119,
132), `drone-agent/src/plugins/skills/loader.ts` (lines 59, 74), and
`drone-agent/src/plugins/memory/store.ts` (lines 117, 125). The behavior is
unchanged for all real input. One delta is accepted: a whitespace-only list
bullet is no longer captured.
