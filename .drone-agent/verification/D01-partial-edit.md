DEFECT: D1 / BUG-001
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619
CLAIM: a partially-applied edit returns success:false but the write landed and the diff/summary are dropped.
SOURCE: vault bugs.md BUG-001
CLAIM DATE: (bugs.md undated; registry row status "Discovered (unfixed)")
ANCHOR: drone-agent/src/shared/patch-applier/edit-body.ts:108-118 (symbol `applyEditToBody`, field `partialFailureMessage`)
INSTRUMENT: read edit-body.ts:36-118; read the 3 consumers memory/index.ts:303-306, notepad.ts:142-147, swarm/tools-wiki.ts:175-180; rg -n partialFailureMessage
READING: edit-body.ts:108-118 returns `{ status:'applied', value, diff, summary, partialFailureMessage: result.success ? undefined : ... }`. Each consumer writes the value first, then on a set partialFailureMessage returns `{ success:false, error: partialFailureMessage }` and omits diff+summary.

- memory/index.ts:303-306 `if (partialFailureMessage) { return JSON.stringify({ success: false, key, error: partialFailureMessage }, null, 2); }` — write happened at :65 inside capability.edit.
- notepad.ts:140-147 `state.currentNotepad = outcome.value;` then `if (outcome.partialFailureMessage) { return JSON.stringify({ success:false, error: outcome.partialFailureMessage }); }`.
- tools-wiki.ts:150-176: the `PUT` (`method: 'PUT'`, body `content: patchedContent ?? page.content`) fires BEFORE the partial check at :175-180, which returns `{ success:false, error: partialFailureMessage }`.
  VERDICT: CONFIRMED-OPEN
  EVIDENCE: drone-agent/src/shared/patch-applier/edit-body.ts:110 `partialFailureMessage: result.success` (undefined on full success, message on partial); drone-agent/src/plugins/memory/index.ts:305 `{ success: false, key, error: partialFailureMessage }`; drone-agent/src/plugins/notepad.ts:145 `error: outcome.partialFailureMessage`; drone-agent/src/plugins/swarm/tools-wiki.ts:178 `error: partialFailureMessage`. All three partial paths omit `diff` and `summary`; all three write before returning.
  FIX INPUTS: The partial path carries `value` (patched body), `diff` (rendered plain), `summary` (DiffSummary), and `partialFailureMessage`. A fix must (a) keep the write, (b) surface diff+summary on the partial path, (c) replace the flat `success:false` with an explicit partial status. One shared change in edit-body.ts plus the three caller result shapes. memory's write is at index.ts:65 (capability.edit), notepad's at :142, wiki's PUT at :150-167.
  NOTES: Anchor lines re-derived by symbol search; memory's cited :263 matches the `let partialFailureMessage` declaration. bug says "wiki_edit's PUT happens before the partial check" — confirmed (PUT at :150, check at :175). No drift.
