---
key: plan-subagent-dispatch-title
tags:
  - plan
  - drone-agent
  - tui
  - subagent
  - renderComponent
  - pending
created: 2026-12-05T20:15:10.561Z
updated: 2026-12-05T20:21:36.242Z
---

# Plan: subagent__dispatch title header in the TUI

## 1. Purpose of this feature

The `subagent__dispatch` tool shows a live block in the TUI while a subagent runs. Today the block shows the full kickoff prompt as Markdown. The kickoff prompt is usually long. The block is therefore wordy. The useful information is hard to read.

This plan changes the block. The block shows a short title line. The block does not show the full kickoff prompt.

## 2. The design that the user agreed to

We use two mechanisms:

- **A — a new `title` argument.** The `subagent__dispatch` tool accepts a new optional string argument, `title`. The schema instruction tells the model to keep it short. The TUI shows this title in the block header.
- **C — a fallback.** If the model does not send a `title`, the TUI shows the first line of the `task` argument.

The TUI caps the displayed title text at 80 characters. We use the existing `preview()` helper from `drone-agent/src/tui/shared/format.ts` for this cap.

The `task` argument does not change. The child subagent still receives the full `task` on its standard input.

We do **not** use an LLM round to summarize the kickoff prompt. That option adds latency, adds cost, and is non-deterministic.

## 3. The display rules

Header line:

- With a persona and a title: `… subagent__dispatch - <persona> · <title>`
- With no persona: `… subagent__dispatch · <title>`
- With no title text at all: `… subagent__dispatch - <persona>` (or `… subagent__dispatch`)

The indicator stays the same: `…` while running, `✓` when done, `✗` on error. The elapsed-time indicator stays the same. The header color stays the same.

The thin rule (`─────`):

- The running state does not show the rule.
- The done state shows the rule.
- The error state shows the rule.

The full `task` Markdown block is removed in all three states.

## 4. Files that we change

| File | Change |
|------|--------|
| `drone-agent/src/plugins/subagent/plugin.ts` | Add the `title` property to the `dispatch` tool `inputSchema`. |
| `drone-agent/src/tui/components/SubagentDispatchBlock.tsx` | Add `deriveHeaderTitle`. Show the title in the header. Remove the task Markdown block. Move the rule. |
| `drone-agent/test/subagent-dispatch-block.test.tsx` | Update one test. Add new render tests. Add pure tests for `deriveHeaderTitle`. |
| `docs/adr/289-subagent-dispatch-title-header.md` | New ADR. |
| `docs/adr/index.md` | Add the ADR row. |

## 5. Steps

### Step 1 — Add the `title` argument to the schema

Owner: coder. Depends on: nothing.

Change `drone-agent/src/plugins/subagent/plugin.ts`. Find the `dispatch` tool registration in the main-agent branch (the `else` branch, main-agent mode). Add the `title` property at the top of `properties`.

```ts
inputSchema: {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description:
        'A short, one-line summary of the task for the TUI header. ' +
        'Keep it under 60 characters. Always send this.',
    },
    task: {
      type: 'string',
      description: 'The prompt to send to subagent',
    },
    persona: {
      type: 'string',
      description: 'Optional persona override',
    },
    timeout: {
      type: 'number',
      description:
        'Activity timeout in ms (default: 300000). Resets on any progress. Hard cap of 1 hour always applies.',
    },
  },
  required: ['task'],
  additionalProperties: false,
},
```

Do not change `required`. It stays `['task']`.

### Step 2 — Add `deriveHeaderTitle` and change the render block

Owner: coder. Depends on: nothing (the block reads `state.arguments`). Keep this order for a clear diff.

Change `drone-agent/src/tui/components/SubagentDispatchBlock.tsx`.

a) Add the import at the top of the file:

```ts
import { preview } from '../shared/format.js';
```

b) Add a constant near `MAX_ACTION_LINES`:

```ts
/** Maximum characters shown in the block header title. */
const HEADER_MAX = 80;
```

c) Add and export a pure helper. This helper makes the title rule testable without rendering.

```ts
/**
 * Pick the header text: the `title` argument if the model sent one, else the
 * first line of the `task`, capped to one short header line.
 */
export function deriveHeaderTitle(args: Record<string, unknown>): string {
  const raw =
    typeof args.title === 'string' && args.title.trim()
      ? args.title
      : typeof args.task === 'string'
        ? args.task.split('\n')[0]
        : '';
  return preview(raw, HEADER_MAX);
}
```

d) In the component body, remove the `task` constant. Then add:

```ts
const title = deriveHeaderTitle(state.arguments);
```

e) Build the header with the title:

```ts
const header = `subagent__dispatch${persona ? ` - ${persona}` : ''}${
  title ? ` · ${title}` : ''
}`;
```

f) Remove the task Markdown line:

```tsx
<Markdown color={scheme.info}>{task}</Markdown>
```

g) Show the rule only when the state is not `running`. Replace the unconditional `<Text>{DIVIDER}</Text>` with:

```tsx
{state.status !== 'running' && <Text>{DIVIDER}</Text>}
```

The rest of the component does not change.

### Step 3 — Update and add tests

Owner: coder. Depends on: Step 2.

Change `drone-agent/test/subagent-dispatch-block.test.tsx`.

a) In the test "shows running state with task and persona", remove the rule assertion. The running state no longer shows the rule.

```ts
// remove:
expect(frame).toContain('─────────────────────────────────────');
```

b) Import `deriveHeaderTitle` from the component.

c) Add pure tests for `deriveHeaderTitle`:

```tsx
describe('deriveHeaderTitle', () => {
  it('prefers the title argument', () => {
    expect(deriveHeaderTitle({ title: 'Find TODOs', task: 'x' })).toBe(
      'Find TODOs'
    );
  });

  it('falls back to the first task line', () => {
    expect(deriveHeaderTitle({ task: 'line one\nline two' })).toBe('line one');
  });

  it('uses the task when the title is empty', () => {
    expect(deriveHeaderTitle({ title: '  ', task: 'line one' })).toBe(
      'line one'
    );
  });

  it('caps the title at 80 characters', () => {
    expect(deriveHeaderTitle({ title: 'a'.repeat(80) + 'ZZZ' })).toBe(
      'a'.repeat(80) + '…'
    );
  });

  it('returns an empty string when no title or task is given', () => {
    expect(deriveHeaderTitle({})).toBe('');
  });
});
```

d) Add a render test for the explicit title:

```tsx
it('shows the title argument instead of the task while running', () => {
  const state = makeState({
    arguments: {
      title: 'Find TODOs',
      task: 'Search the codebase for TODO comments',
    },
    status: 'running',
  });
  const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
  const frame = lastFrame();
  expect(frame).toContain('· Find TODOs');
  expect(frame).not.toContain('Search the codebase');
});
```

e) Add a render test for the fallback:

```tsx
it('falls back to the first task line when no title is given', () => {
  const state = makeState({
    arguments: {
      task: 'Short first line\nanother line that the block must not show',
    },
    status: 'running',
  });
  const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
  const frame = lastFrame();
  expect(frame).toContain('Short first line');
  expect(frame).not.toContain('another line');
});
```

f) Add a render test for the rule position:

```tsx
it('shows the rule only in the terminal states', () => {
  const running = makeState({
    arguments: { task: 'Do it' },
    status: 'running',
  });
  const runningFrame = render(
    <SubagentDispatchBlock state={running} />
  ).lastFrame();
  expect(runningFrame).not.toContain('─────');

  const done = makeState({
    arguments: { task: 'Do it' },
    status: 'done',
    result: JSON.stringify({ result: 'done' }),
  });
  const doneFrame = render(
    <SubagentDispatchBlock state={done} />
  ).lastFrame();
  expect(doneFrame).toContain('─────');
});
```

### Step 4 — Add the ADR

Owner: coder. Depends on: Step 2.

Create `docs/adr/289-subagent-dispatch-title-header.md`. Use the same structure as `docs/adr/080-subagent-dispatch-pretty-output.md`.

The ADR must state:

- The kickoff prompt in the TUI block is wordy. The block shows a short title instead.
- The `subagent__dispatch` tool gains an optional `title` argument. The argument is for display only.
- The fallback is the first line of `task`.
- The text caps at 80 characters. The code uses `preview()`.
- The full `task` Markdown block is removed from all three states.
- The rule shows only in the done state and the error state.
- The `task` argument stays required and does not change. The child subagent still receives the full task.
- This corrects ADR 080, section "SubagentDispatchBlock Component".

Add the ADR row to `docs/adr/index.md`. Put the row above the ADR 288 row.

### Step 5 — Check the work

Owner: reviewer. Depends on: Steps 1–4.

Run all checks in section 6. Then read the block against the display rules in section 3.

## 6. Validation criteria

All checks must pass.

1. LSP diagnostics: no errors and no warnings. (The `typescript` LSP server is connected.)
2. `pnpm run lint` passes with no errors. (This runs ESLint, then Prettier.)
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. The tests in `drone-agent/test/subagent-dispatch-block.test.tsx` pass.
6. The running state does not show the rule. The done state and the error state show the rule.
7. The header shows the `title` argument when the model sends it.
8. The header shows the first line of `task` when the model does not send a `title`.
9. The header title stops at 80 characters.
10. The full `task` Markdown block is absent in all three states.
11. The `task` argument is still `required` in the `inputSchema`. The plugin still writes the full `task` to the child's standard input.

## 7. Notes and risks

- **`required` is advisory.** The runtime does not validate tool input against `inputSchema`. The model can omit `title`. The fallback handles this. Do not report the `title` requirement as enforced.
- **The 80-character cap is a display cap only.** The schema instruction says "under 60 characters", but the model can ignore it. The cap protects the layout.
- **The scrollback text fallback is unchanged.** `app.tsx` builds the scrollback text with `preview(JSON.stringify(tc.arguments))`. This text now includes the `title`. This text is a fallback only, because the live component node goes to the scrollback. Leave it.
- **Out of scope.** `swarm_spawn`, and any spawn display in the beacon, the coordinator, or the gateway. The roadmap Workstream 4 item 3 work. The `task` that the child receives.
- **Current branch.** `fix/tui-tool-call-feedback`. The working tree is clean. This plan is adjacent to roadmap Workstream 4 item 3.

## 8. Execution summary (completed 2026-12-05)

All steps executed as written on branch `fix/tui-tool-call-feedback`.

- **Step 1** — `drone-agent/src/plugins/subagent/plugin.ts`: added the optional `title` property at the top of the `dispatch` tool `properties` (description: "A short, one-line summary of the task for the TUI header. Keep it under 60 characters. Always send this."). `required` stays `['task']`.
- **Step 2** — `drone-agent/src/tui/components/SubagentDispatchBlock.tsx`: imported `preview` from `../shared/format.js`; added `HEADER_MAX = 80`; added and exported the pure helper `deriveHeaderTitle(args)`; removed the `task` constant; header is now `subagent__dispatch[ - <persona>][ · <title>]`; removed the `<Markdown>{task}</Markdown>` line; the rule renders only when `state.status !== 'running'`.
- **Step 3** — `drone-agent/test/subagent-dispatch-block.test.tsx`: removed the rule assertion from the "running state with task and persona" test; added render tests for the explicit title, the first-line fallback, and the rule position; added five pure tests for `deriveHeaderTitle`. File now has 22 tests, all pass.
- **Step 4** — new `docs/adr/289-subagent-dispatch-title-header.md` (corrects ADR 080, section "SubagentDispatchBlock Component"); added the 289 row to `docs/adr/index.md`, directly above the 288 row.
- **Step 5** — all validation criteria pass: LSP clean (no errors/warnings); `pnpm run lint` clean (no reformat needed); `pnpm -r run build` clean; `pnpm run test` 4886 passed / 19 skipped (375 files); the target test file 22/22. Behavioral checks: rule shown only in done/error, title shown when present, first-line fallback when absent, 80-char cap, task block absent in all states, `required: ['task']` unchanged, and the child still receives the full `task` (`task: input.task` at plugin.ts:215, written to the child's stdin).

Assumption that turned out wrong: the first insertion-only `apply_diff` hunk for Step 1 was rejected as ambiguous (two identical `properties: {` preambles in `plugin.ts`). Fixed by anchoring on the existing `task` property with a `-`/`+` replace. Logged as a project and persona insight.