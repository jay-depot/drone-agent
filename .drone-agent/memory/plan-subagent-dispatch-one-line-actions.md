---
key: plan-subagent-dispatch-one-line-actions
tags:
  - plan
  - tui
  - subagent
  - subagent__dispatch
  - render-component
  - one-line
  - adr-297
created: 2026-12-08T18:08:28.524Z
updated: 2026-12-08T18:17:12.263Z
---

# Plan: one-line action rows in the `subagent__dispatch` progress block

## 1. Summary

The `subagent__dispatch` tool shows a live progress block in the TUI. The block shows the last 5 action rows while the subagent runs. Each action row can use more than one terminal row. A long line wraps. A line with an embedded newline wraps. The block changes height. The terminal view moves ("jumps"). The user cannot read the screen.

This plan makes every action row use exactly one terminal row. The block then has a constant height while the subagent runs. This is a **display-only** change. The tool result does not change. The event flow does not change. The child subagent does not change.

## 2. Decisions (agreed with the user)

- **D1 — One row per action.** Every row in the last-n action queue shows on one terminal row.
- **D2 — Flatten the text.** The block flattens each action text with the existing `preview()` helper (`drone-agent/src/tui/shared/format.ts`). `preview()` replaces each white-space run with one space, trims the ends, cuts at 200 characters, and adds `…`. An embedded newline cannot add a row.
- **D3 — Truncate at the container width.** The block renders each action row with Ink `wrap="truncate-end"`. Ink cuts the text at the container width. A long line cannot add a row. (A character cap alone is not sufficient. Ink also wraps on width.)
- **D4 — The `done:` row stops using `Markdown`.** The `done:` action row uses a plain `Text` element and the `info` color. The row gets a `✓ ` prefix, in the same shape as the `error` row.
- **D5 — The header row does not change.** The header keeps `wrap="wrap"` (option A). The header shows the elapsed-time suffix. The user scoped "last-n messages", not the header.
- **D6 — The committed result block does not change.** The `done` and `error` states keep the markdown-rendered result. That block is the "final message that gets released into the tail". The user excluded it.

## 3. Why this design

- `wrap="truncate-end"` alone is not sufficient. `preview()` must also run first. `truncate-end` operates on the whole string. An embedded `\n` in the string can still add a row. `preview()` removes all embedded newlines.
- `preview()` alone is not sufficient. It caps at 200 characters. A 200-character line is still wider than a narrow terminal. Ink then wraps it. `wrap="truncate-end"` stops that wrap.
- Both mechanisms together give the one-row guarantee. This is the reason for D2 **and** D3.
- `Markdown` must leave the running view. `Markdown` creates one row per paragraph and per block. Paragraph breaks add rows. A plain `Text` element is necessary for the guarantee.

## 4. Scope (files)

| File | Change |
| --- | --- |
| `drone-agent/src/tui/components/SubagentDispatchBlock.tsx` | Change `renderAction` (D1–D4). |
| `drone-agent/test/subagent-dispatch-block.test.tsx` | Add 3 regression tests. |
| `docs/adr/297-subagent-dispatch-progress-one-line-actions.md` | New ADR (D1–D6). |
| `docs/adr/index.md` | Add one row for ADR 297. |

No change to `drone-agent/src/plugins/subagent/plugin.ts`. The producer already caps tool args at 80 characters and message content at 120 characters. `preview()` caps the remaining case (reasoning) in the display layer. This keeps the change small.

## 5. Steps

| # | Step | Agent | Depends on |
| --- | --- | --- | --- |
| 1 | Change `renderAction` in `SubagentDispatchBlock.tsx`. | code | — |
| 2 | Add the 3 tests to `subagent-dispatch-block.test.tsx`. | code | 1 |
| 3 | Write ADR 297. | code | — |
| 4 | Add the ADR 297 row to `docs/adr/index.md`. | code | 3 |
| 5 | Run all validation gates (section 7). | code | 1,2,3,4 |
| 6 | (Optional) Review the diff. | review | 5 |

Steps 3 and 4 can run in parallel with steps 1 and 2.

### Step 1 — `renderAction` in `drone-agent/src/tui/components/SubagentDispatchBlock.tsx`

Replace the current `renderAction` function (near line 60) with the code below. The import of `preview` already exists (line 5). The `Markdown` import stays (the result block still uses it).

```tsx
/**
 * Render one recent action on exactly one terminal row. The text is flattened
 * with `preview()` first, so an embedded newline cannot add a row, and
 * `wrap="truncate-end"` stops a width-driven wrap. `Markdown` is not used here:
 * it creates one row per block, so it would reflow the queue.
 */
function renderAction(
  action: { kind: string; content: string },
  scheme: DroneColorScheme,
  key: number
): ReactNode {
  const text = preview(action.content);
  switch (action.kind) {
    case 'reasoning':
      return (
        <Text key={key} color={scheme.reasoning} wrap="truncate-end">
          {text}
        </Text>
      );
    case 'tool':
      return (
        <Text key={key} color={scheme.toolCall} wrap="truncate-end">
          ⚡ {text}
        </Text>
      );
    case 'msg':
      return (
        <Text key={key} color={scheme.info} wrap="truncate-end">
          {text}
        </Text>
      );
    case 'done':
      return (
        <Text key={key} color={scheme.info} wrap="truncate-end">
          ✓ {text}
        </Text>
      );
    case 'error':
      return (
        <Text key={key} color={scheme.error} wrap="truncate-end">
          ✗ {text}
        </Text>
      );
    default:
      return (
        <Text key={key} wrap="truncate-end">
          {text}
        </Text>
      );
  }
}
```

Do not change `MAX_ACTION_LINES` (5). Do not change the header `Text` element. Do not change the `done`/`error` result blocks.

### Step 2 — Tests in `drone-agent/test/subagent-dispatch-block.test.tsx`

Add 3 tests inside the existing `describe('SubagentDispatchBlock', ...)` block. Each test checks one discriminating fact. Each test fails before step 1 and passes after.

```tsx
it('keeps a multiline action on one row while running', () => {
  const state = makeState({
    arguments: { task: 'Analyze' },
    status: 'running',
    outputLines: ['msg:alpha BRAVO\ncharlie DELTA'],
  });
  const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
  const frame = lastFrame() ?? '';
  const bravoRow = frame.split('\n').find(l => l.includes('BRAVO'));
  expect(bravoRow).toBeDefined();
  expect(bravoRow).toContain('DELTA');
});

it('cuts a long action to one row while running', () => {
  const state = makeState({
    arguments: { task: 'Analyze' },
    status: 'running',
    outputLines: ['msg:' + 'x'.repeat(300) + ' ENDMARKER'],
  });
  const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
  const frame = lastFrame() ?? '';
  expect(frame).not.toContain('ENDMARKER');
  expect(frame.split('\n').filter(l => l.includes('xxx'))).toHaveLength(1);
});

it('shows the done action as one plain-text row while running', () => {
  const state = makeState({
    arguments: { task: 'Analyze' },
    status: 'running',
    outputLines: ['done:RESULT-A\nRESULT-B'],
  });
  const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
  const frame = lastFrame() ?? '';
  const aRow = frame.split('\n').find(l => l.includes('RESULT-A'));
  expect(aRow).toBeDefined();
  expect(aRow).toContain('RESULT-B');
});
```

Note: the test harness (`ink-testing-library`) reports `columns = 100`. The 300-character line is cut by `preview()` (200-char cap) and then by Ink at width 100.

### Step 3 — ADR 297

Create `docs/adr/297-subagent-dispatch-progress-one-line-actions.md`:

```markdown
---
tags: [decision, adr, tui, rendering, subagent]
related:
  [
    080-subagent-dispatch-pretty-output.md,
    289-subagent-dispatch-title-header.md,
    288-per-call-tool-result-events-and-call-id.md,
  ]
---

# 297 — Subagent dispatch progress rows are one line

**Status**: Implemented

## Context

The `subagent__dispatch` TUI block shows the last 5 action rows while the subagent runs. Each row uses `wrap="wrap"`. A long row uses more than one terminal row. A row with an embedded newline also uses more than one terminal row. The block changes height while the subagent runs. The terminal view moves. The user cannot read the screen.

## Decision

**D1** Every action row uses exactly one terminal row.

**D2** The block flattens each action text with the `preview()` helper from `drone-agent/src/tui/shared/format.ts`. `preview()` replaces each white-space run with one space, trims the ends, cuts at 200 characters, and adds `…`. An embedded newline cannot add a row.

**D3** The block renders each action row with Ink `wrap="truncate-end"`. Ink cuts the text at the container width. A long line cannot add a row.

**D4** The `done:` action row stops the `Markdown` component. The row uses a `Text` element and the `info` color. The row has a `✓ ` prefix, in the same shape as the `error` row.

**D5** The header row does not change. It keeps `wrap="wrap"`. It shows the elapsed-time suffix.

**D6** The committed result block does not change. The `done` and `error` states keep the markdown-rendered result.

## Consequences

- The block has a constant height of at most 5 action rows while the subagent runs. The terminal does not jump.
- A long action line is cut. The user reads the first part only. The child transcript keeps the full text.
- The action queue is a status view. It is not a log.
- `preview()` and `wrap="truncate-end"` are both necessary. `preview()` removes embedded newlines. `truncate-end` stops the width wrap. One mechanism alone is not sufficient.

## Related

- [080-subagent-dispatch-pretty-output](080-subagent-dispatch-pretty-output.md)
- [289-subagent-dispatch-title-header](289-subagent-dispatch-title-header.md)
- [288-per-call-tool-result-events-and-call-id](288-per-call-tool-result-events-and-call-id.md)
```

### Step 4 — Row in `docs/adr/index.md`

Add one row to the table. Put it next to the other high-number rows (near the `296-...` row).

```
| [297-subagent-dispatch-progress-one-line-actions](297-subagent-dispatch-progress-one-line-actions.md) | The `subagent__dispatch` TUI block showed up to 5 action rows while the subagent ran; each row used `wrap="wrap"`, so a long line or a line with an embedded newline used more than one terminal row and the block changed height ("jumped"). **D1** every action row uses one row. **D2** flatten each action text with `preview()`. **D3** render each row with `wrap="truncate-end"`. **D4** the `done:` row stops `Markdown` and becomes a plain `Text` row with a `✓ ` prefix. **D5** the header keeps `wrap="wrap"` and the elapsed suffix. **D6** the committed result block is unchanged. Display-only. |
```

## 6. Validation criteria

All items below must pass. The last step of the plan is to check them.

1. **LSP diagnostics are clean.** Use the `lsp.get_diagnostics` tool on `drone-agent/src/tui/components/SubagentDispatchBlock.tsx` and `drone-agent/test/subagent-dispatch-block.test.tsx`. No new errors. No new warnings.
2. **`pnpm run lint` passes with zero errors.** This runs ESLint and then Prettier. After it runs, Prettier reformats the files. Re-read each changed file before the next edit.
3. **`pnpm -r run build` passes with zero errors.**
4. **`pnpm run test` passes.** Confirm the 3 new tests run and pass. Confirm the whole `subagent-dispatch-block` suite passes (22 existing + 3 new = 25).
5. **The 3 new tests fail before step 1.** Prove this. Revert the step 1 change in a copy of the file, or read the old code again. A test that passes without the change is not a real test.
6. **The fix is present.** Search the file for `truncate-end` and for `✓ {text}`. Search for the removed text `wrap="wrap"` inside `renderAction`. Confirm each result.
7. **No dead code.** Confirm the `Markdown` import is still used (the result block). Confirm no unused variable.
8. **D5 and D6 hold.** The header still uses `wrap="wrap"`. The `done` and `error` result blocks still use `Markdown`.
9. **ADR and index.** Confirm `docs/adr/297-...md` exists and `docs/adr/index.md` has the new row.

## 7. Out of scope

- The producer (`plugins/subagent/plugin.ts`). No change to the 80-character and 120-character caps.
- The header line. No change (D5).
- The committed result block. No change (D6).
- The Obsidian project vault. The `reflect` persona ingests the ADR after the work.
- Other tool blocks. This plan changes `SubagentDispatchBlock` only.

## 8. Completion summary (2026-12-08)

Executed on branch `feat/subagent-dispatch-one-line-actions`. All steps done, all validation criteria pass.

- **Step 1** — `renderAction` in `drone-agent/src/tui/components/SubagentDispatchBlock.tsx` now flattens each action text with `preview()` and renders every row (including `done:`) as a plain `Text` with `wrap="truncate-end"`. The `done:` row lost `Markdown` and gained a `✓ ` prefix.
- **Step 2** — 3 regression tests added to `drone-agent/test/subagent-dispatch-block.test.tsx`. Suite went 22 → 25 tests.
- **Step 3** — `docs/adr/297-subagent-dispatch-progress-one-line-actions.md` created (Status: Implemented).
- **Step 4** — one row added to `docs/adr/index.md` above the 296 row.
- **Validation** — LSP clean on both files; `pnpm run lint` zero errors; `pnpm -r run build` zero errors; `pnpm run test` 4962 passed / 0 failed (targeted file 25/25). Gate 5 proven: all 3 new tests fail against the pre-change code (multiline wraps, long line wraps, `done:` renders as separate markdown rows). Fix presence confirmed: 7 × `truncate-end`, `✓ {text}` present, 0 × `wrap="wrap"` inside `renderAction`; header (D5) and result blocks (D6) keep `wrap="wrap"` / `Markdown`.

Note: `pnpm run lint` (prettier) reformatted the plan memory file's tables as a side effect. That reformat is benign.