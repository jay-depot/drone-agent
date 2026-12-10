---
key: plan-tool-result-size-guard
tags:
  - plan
  - drone-agent
  - tool-results
  - tui
  - context-budget
  - adr-310
created: 2026-12-10T00:32:28.452Z
updated: 2026-12-10T00:55:16.725Z
---

# Plan: Tool-Result Size Guard (drone-agent)

## Summary

The agent has a framework-level guard against large tool results. It is ADR 096: `session.maxToolResultTokensPercent` (default 15 percent of the resolved context window). The conversation service applies it one time, in `executeToolCalls`, before the session append.

The guard has six holes. Two holes cause the reported fault. The TUI receives the raw result (the per-call emit fires before the cap). The render blocks draw the full result (they do not use the shared preview cap). One tool — `file__glob` — is the main cause.

This plan closes the holes. It adds a per-batch cap. It makes the per-result cap unconditional. It caps the `file__glob` and `file__list` results. It gives the render blocks summaries. It adds a thin backstop in the TUI bridge.

## Why

A `file__glob` result of 629 KB (from the user's session logs) overran the context window. It also drew a large block of text in the terminal. The tool returns every match with no cap and no excludes. The 15 percent cap then cut the JSON in the middle. The block could not parse the JSON. It fell back to the unbounded `✓ ${result}` path. That path is the text wall.

## Locked decisions

| ID  | Decision                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Fix both layers: the TUI render path and the session budget path.                                                                                                                      |
| D2  | Use a layered fix: cap at the producer, cap at the bridge, and summarize in the blocks. A block shows a summary of the session data. A block does not show a second full copy.         |
| D3  | Add a per-batch cap. Shed in document order. Add an omission marker. New key `session.maxToolBatchTokensPercent`, default 30.                                                          |
| D4  | Give the JSON-emitting blocks proper templates. Add a thin backstop at the bridge.                                                                                                     |
| D5  | Split the caps. Apply the per-result cap before the per-call emit. Apply the per-batch cap at the session append only. Emit a `notice` when the batch budget is exceeded.              |
| D6  | Make the guard unconditional and central. Remove the `kind === 'ok'` condition. Use one shared pure function `capToolResultContent`. Call it from the loop and from every append path. |
| D7  | Change the `file__glob` and `file__list` results: relative paths, default excludes, and a match cap with `totalMatches` and `truncated` fields.                                        |
| D8  | Add the config key `file.globMaxResults`, default 500. Add the tool argument `maxResults`. The argument can only lower the value.                                                      |
| D9  | Put the default excludes in one shared constant `drone-agent/src/shared/default-ignores.ts`. Do not change the search plugin in this work.                                             |
| D10 | Add shared helpers `summarizeLines` and `summarizeText` in `drone-agent/src/tui/shared/format.ts`.                                                                                     |
| D11 | Set the backstop limits: 2000 lines or 128 KB for the progress buffer (keep the tail). 2 MB for one result string.                                                                     |
| D12 | Include `file__list` in the same work as `file__glob`.                                                                                                                                 |

Out of scope: BUG-007 and the gateway. Do not change the excludes of the search plugin. Do not change the token estimator (H5).

## Root cause (as found)

- `drone-agent/src/plugins/file.ts` line 434: `const matches = await fg(pattern, { cwd, absolute: true });` then `JSON.stringify({ pattern, cwd, matches }, null, 2)`. No excludes. No cap. Absolute paths.
- `drone-agent/src/runtime/conversation-service.ts`: the per-call `emit({ kind: 'toolResult', ... })` is inside the `Promise.all` map. It fires before the truncation block. The TUI gets the raw content.
- The truncation block runs after `Promise.all`. It caps each result at 15 percent. It has no batch cap. It skips errors (`kind === 'ok'` only).
- The TUI blocks draw `state.result` and `state.outputLines` with no cap. The fallback path `✓ ${result}` is unbounded.
- Bypass paths (`appendSyntheticToolExchange`, slash handlers, `interactive.ts`) append results directly. They do not use the conversation loop.

## Steps

Each step is atomic and testable. Do the steps in order. Later steps depend on earlier steps.

### Step 1 — drone-core: add the batch cap key

Agent: code. Depends on: none.

1. In `drone-core/src/config-types.ts`, add to `DroneSessionConfig`:

```ts
/**
 * Maximum percentage of the context window that one batch of parallel tool
 * results may consume. Results past this budget are omitted with a marker.
 * Set to 0 to disable. Default is 30.
 */
maxToolBatchTokensPercent?: number;
```

2. In `drone-core/src/config-types.ts`, in `createDefaultAgentConfig()`, add `maxToolBatchTokensPercent: 30,` near `maxToolResultTokensPercent: 15,`.
3. In `drone-core/src/config-schema.ts`, in the `session` object, add `maxToolBatchTokensPercent: Type.Optional(Percent),`.
4. In `drone-core/src/config-keys.ts`, add `'session.maxToolBatchTokensPercent',` to the list.

### Step 2 — drone-core: add the file config block

Agent: code. Depends on: none.

1. In `drone-core/src/config-types.ts`, add a new type:

```ts
export type DroneFileConfig = {
  /** Maximum number of matches returned by file__glob. Default 500. */
  globMaxResults: number;
  /** Maximum number of entries returned by file__list. Default 500. */
  listMaxResults: number;
};
```

2. Add `file: DroneFileConfig;` to `DroneAgentConfig`.
3. Add `file: Partial<DroneFileConfig>;` to `PartialDroneAgentConfig`.
4. In `createDefaultAgentConfig()`, add `file: { globMaxResults: 500, listMaxResults: 500 },`.
5. In `drone-core/src/config-schema.ts`, add:

```ts
file: Type.Object({
  globMaxResults: Type.Optional(PositiveInteger),
  listMaxResults: Type.Optional(PositiveInteger),
}),
```

6. In `drone-core/src/config-keys.ts`, add `'file.globMaxResults',` and `'file.listMaxResults',`.

### Step 3 — runtime: the shared cap helper

Agent: code. Depends on: none.

Create `drone-agent/src/runtime/cap-tool-result.ts`:

```ts
import { estimateTextTokens } from 'drone-core';

/**
 * Cap one tool-result string to a token budget. Add a note with the original
 * size. Return the string unchanged when the budget is 0 or the string is
 * small enough.
 */
export function capToolResultContent(
  content: string,
  maxTokens: number
): string {
  if (maxTokens <= 0) return content;
  const estimatedTokens = estimateTextTokens(content);
  if (estimatedTokens <= maxTokens) return content;
  const maxChars = maxTokens * 4;
  const truncated = content.slice(0, maxChars);
  return `${truncated}\n\n[Output truncated at ~${maxTokens} tokens. Full output was ~${estimatedTokens} tokens. For file__read and similar tools, request a smaller window. For exec__run, if you need the full output, consider piping the output of the command into a temp file and reading that.]`;
}
```

This function is the moved form of `truncateToolResult`. Keep the note text the same.

### Step 4 — runtime: the batch budget helper

Agent: code. Depends on: Step 3.

Create `drone-agent/src/runtime/tool-result-budget.ts`:

```ts
import { estimateTextTokens } from 'drone-core';
import { capToolResultContent } from './cap-tool-result.js';

export const OMITTED_TOOL_RESULT_MARKER =
  '[Result omitted: the tool-result budget for this batch was exceeded. ' +
  'Ask for a smaller result.]';

/**
 * Cap a batch of results to a total token budget. Walk the results in
 * document order. Cap each result to the remaining budget. Replace each
 * result past the budget with an omission marker. Return the number of
 * omitted results.
 */
export function applyBatchBudget(
  results: Array<{ content: string }>,
  budgetTokens: number
): number {
  if (budgetTokens <= 0) return 0;
  let remaining = budgetTokens;
  let omitted = 0;
  for (const result of results) {
    const tokens = estimateTextTokens(result.content);
    if (tokens <= remaining) {
      remaining -= tokens;
      continue;
    }
    if (remaining > 0) {
      result.content = capToolResultContent(result.content, remaining);
      remaining = 0;
      continue;
    }
    result.content = OMITTED_TOOL_RESULT_MARKER;
    omitted += 1;
  }
  return omitted;
}
```

### Step 5 — conversation-service: reorder and add the caps

Agent: code. Depends on: Steps 1, 3, 4.

File: `drone-agent/src/runtime/conversation-service.ts`.

1. Remove the local `truncateToolResult` function (line ~622). Import `capToolResultContent` from `./cap-tool-result.js` and `applyBatchBudget` from `./tool-result-budget.js`.
2. Resolve the two budgets one time per batch, before the `Promise.all`:

```ts
const ctxWindow = await budgetService.resolveContextWindow();
const maxResultPct = config.session.maxToolResultTokensPercent ?? 15;
const maxBatchPct = config.session.maxToolBatchTokensPercent ?? 30;
const maxResultTokens =
  maxResultPct > 0
    ? Math.max(
        1,
        Math.floor(ctxWindow.contextWindowTokens * (maxResultPct / 100))
      )
    : 0;
const maxBatchTokens =
  maxBatchPct > 0
    ? Math.max(
        1,
        Math.floor(ctxWindow.contextWindowTokens * (maxBatchPct / 100))
      )
    : 0;
```

3. In the `Promise.all` map, inside `.then(toolResult => ...)`, cap the content before the emit. This makes the TUI content equal to the session content:

```ts
.then(toolResult => {
  toolResult.content = capToolResultContent(toolResult.content, maxResultTokens);
  emit({
    kind: 'toolResult',
    callId: toolCall.id,
    name: toolCall.name,
    arguments: toolCall.arguments,
    content: toolResult.content,
  });
  return { name: toolCall.name, toolResult, toolCallId: toolCall.id };
})
```

4. Remove the old truncation block (the `for (const r of rawResults) { if (r.toolResult.kind === 'ok') ... }` loop). This closes H4: the cap is now unconditional.
5. After `rawResults` resolve, apply the batch cap. Then emit the notice when results were omitted:

```ts
const omitted = applyBatchBudget(
  rawResults.map(r => r.toolResult),
  maxBatchTokens
);
if (omitted > 0) {
  emit({
    kind: 'notice',
    content: `Per-batch tool-result budget exceeded; ${omitted} result(s) omitted from the model context.`,
  });
}
```

6. Keep the existing `toolResultBatch` emit. It now carries the capped content.

### Step 6 — shared: cap the bypass paths

Agent: code. Depends on: Step 3.

1. File `drone-agent/src/shared/synthetic-tool-exchange.ts`: add a `maxTokens` field to `SyntheticToolExchange`. Call `capToolResultContent(exchange.content, exchange.maxTokens ?? 0)` before `appendToolResult`.
2. Callers: `drone-agent/src/plugins/skills/index.ts` (line ~447) and `drone-agent/src/plugins/swarm/session-import.ts` (line ~150). Pass the per-result budget. Get the budget from `registration.getConfig().session` and the context window. Use 15 percent of `session.contextWindowTokens` when the resolved window is not available.
3. File `drone-agent/src/interactive.ts` (line ~691): in the `appendToolResult` adapter, cap the content with the same budget.

### Step 7 — file plugin: default ignores and the two tools

Agent: code. Depends on: Step 2.

1. Create `drone-agent/src/shared/default-ignores.ts`:

```ts
export const DEFAULT_GLOB_IGNORES = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.git/**',
  '**/coverage/**',
  '**/*.tsbuildinfo',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
];
```

2. File `drone-agent/src/plugins/file.ts`, the `glob` tool:
   - Add the input property `maxResults` (number, optional): "Maximum matches to return. Cannot exceed the configured limit."
   - Add the input property `ignore` (array of string, optional): "Extra ignore patterns."
   - In `execute`, read `registration.getConfig().file`. Set `hardMax = file.globMaxResults ?? 500`. Set `requested` from `input.maxResults` or `hardMax`. Set `cap = Math.min(requested, hardMax)`.
   - Call `fg(pattern, { cwd, absolute: false, ignore: [...DEFAULT_GLOB_IGNORES, ...ignore] })`.
   - Return:

```ts
const totalMatches = matches.length;
const truncated = totalMatches > cap;
const kept = truncated ? matches.slice(0, cap) : matches;
return JSON.stringify(
  { pattern, cwd, matches: kept, totalMatches, truncated },
  null,
  2
);
```

3. The `list` tool: read `file.listMaxResults ?? 500`. Cap `items` with the same shape: `items`, `totalItems`, `truncated`.
4. Update the tool descriptions to state the cap and the excludes.

### Step 8 — TUI: the summary helpers

Agent: code. Depends on: none.

File `drone-agent/src/tui/shared/format.ts`. Add:

```ts
/** Keep the first `head` lines. Add a marker line when lines are dropped. */
export function summarizeLines(
  lines: string[],
  head: number
): { lines: string[]; omitted: number } {
  if (lines.length <= head) return { lines, omitted: 0 };
  const omitted = lines.length - head;
  return {
    lines: [...lines.slice(0, head), `… (${omitted} more lines)`],
    omitted,
  };
}

/** Cap a multi-line string to `maxLines`. Return the input when it fits. */
export function summarizeText(text: string, maxLines: number): string {
  const { lines, omitted } = summarizeLines(text.split('\n'), maxLines);
  return omitted > 0 ? lines.join('\n') : text;
}
```

### Step 9 — TUI: apply the summaries to the blocks

Agent: code. Depends on: Step 8.

Apply `summarizeLines` or `summarizeText`. Use these budgets.

| Block                          | File                                                  | Change                                                                       |
| ------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| `FileGlobBlock`                | `tui/components/FileGlobBlock.tsx`                    | Cap `matches` to 20. Show `totalMatches` and a truncated note.               |
| `FileListBlock`                | `tui/components/FileListBlock.tsx`                    | Cap `items` to 20. Show `totalItems` and a truncated note.                   |
| `GitDiffBlock`                 | `tui/components/GitDiffBlock.tsx`                     | Cap the diff lines to 40.                                                    |
| `ShowBlock`                    | `plugins/git/components/ShowBlock.tsx`                | Cap the contents lines to 40.                                                |
| `FileApplyDiffBlock`           | `tui/components/FileApplyDiffBlock.tsx`               | Cap the hunk lines to 30.                                                    |
| `SubagentDispatchBlock`        | `tui/components/SubagentDispatchBlock.tsx`            | Cap the done and error result to 15 lines.                                   |
| `MemoryManageBlock`            | `tui/components/MemoryManageBlock.tsx`                | Cap the recall value to 15 lines.                                            |
| `SkillsRecallBlock`            | `tui/components/SkillsRecallBlock.tsx`                | Cap the body to 15 lines.                                                    |
| `NotepadBlock`                 | `tui/components/NotepadBlock.tsx`                     | Cap the content to 15 lines.                                                 |
| `FileReadBlock`                | `tui/components/FileReadBlock.tsx`                    | Cap the error path and the `!parsed` fallback with `summarizeText(..., 15)`. |
| `ConfigGetBlock`, `UtilsBlock` | `tui/components/ConfigGetBlock.tsx`, `UtilsBlock.tsx` | Cap the `✓ ${result}` fallback with `summarizeText(..., 15)`.                |

Note: a capped JSON string cannot parse. The blocks must show the summary on the parse-failure path too. For a list block, when `tryParseJson` fails, show `summarizeText(result, 15)`.

### Step 10 — TUI bridge: the backstop

Agent: code. Depends on: none.

File `drone-agent/src/tui/hooks/useConversationEventBridge.tsx`.

1. Add constants:

```ts
const MAX_PROGRESS_LINES = 2000;
const MAX_PROGRESS_BYTES = 128 * 1024;
const MAX_RESULT_CHARS = 2 * 1024 * 1024;
```

2. Add a helper that keeps the tail of a line buffer:

```ts
function capProgressLines(lines: string[]): string[] {
  let bytes = 0;
  for (const line of lines) bytes += line.length;
  if (lines.length <= MAX_PROGRESS_LINES && bytes <= MAX_PROGRESS_BYTES) {
    return lines;
  }
  const kept: string[] = [];
  let keptBytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    keptBytes += lines[i].length;
    if (kept.length >= MAX_PROGRESS_LINES || keptBytes > MAX_PROGRESS_BYTES)
      break;
    kept.unshift(lines[i]);
  }
  return [`[… ${lines.length - kept.length} earlier lines omitted]`, ...kept];
}
```

3. In the `toolProgress` case, push into a capped buffer. Use `capProgressLines` when the block reads `entry.lines`.
4. In `applyToolResult`, cap the content at the entry point:

```ts
const safeContent =
  content.length > MAX_RESULT_CHARS
    ? `${content.slice(0, MAX_RESULT_CHARS)}\n\n[… output truncated in display]`
    : content;
```

Use `safeContent` in place of `content` in that function.

### Step 11 — tests

Agent: code. Depends on: Steps 1–10.

Add or extend these tests. Each test must fail when the matching source change is reverted.

1. `drone-core/test/config-*`: the new `session.maxToolBatchTokensPercent` default is 30; the new `file` block defaults are 500 and 500.
2. New `drone-agent/test/cap-tool-result.test.ts`: a large string is capped; a small string passes; a budget of 0 passes.
3. New `drone-agent/test/tool-result-budget.test.ts`: document order; the last result is omitted; the omitted count is correct; a budget of 0 does nothing.
4. `drone-agent/test/conversation-service.test.ts`: the per-call `toolResult` event carries the capped content; the batch cap omits results and emits the notice; an error result is capped (H4).
5. New `drone-agent/test/file-glob.test.ts` and `file-list.test.ts`: excludes apply; paths are relative; the cap applies; `totalMatches` and `truncated` are correct; the `maxResults` argument cannot exceed the configured limit.
6. `drone-agent/test/*block*.test.tsx`: each changed block shows a summary and a count. Use `ink-testing-library`.
7. New `drone-agent/test/conversation-event-bridge.test.tsx`: a large progress buffer keeps the tail; a large result is capped.

### Step 12 — ADR 310

Agent: code. Depends on: Steps 1–11.

1. Create `docs/adr/310-tool-result-size-guard.md`. Status: Implemented. Record the six holes (H1 to H6) and decisions D1 to D12. Note that H5 (the estimator) is deferred.
2. Add a row to `docs/adr/index.md` above the 309 row.

### Step 13 — documentation and changeset

Agent: code. Depends on: Step 12.

1. `drone-agent/CONTEXT.md`: add the terms "Per-batch tool-result budget", "Default glob ignores", and the two new config keys.
2. `drone-agent/README.md`: add the `file` config block to the example.
3. Create `.changeset/tool-result-size-guard.md`:

```md
---
'drone-agent': patch
'drone-core': patch
---

drone-agent: close the holes in the tool-result size guard (ADR 310). The TUI now receives the capped result (the per-call event fires after the cap). A new `session.maxToolBatchTokensPercent` (default 30) caps one batch of parallel results. The cap is now unconditional (errors included) and applies on every append path. `file__glob` and `file__list` return relative paths, exclude `node_modules` and build output by default, and cap the list (`file.globMaxResults`, default 500). The render blocks now show summaries.
```

### Step 14 — final validation

Agent: code, then review. Depends on: all steps.

Run the validation criteria below. Do the revert-and-prove checks. Report the result.

## Validation criteria

The work is complete only when all items pass.

1. LSP diagnostics are clean in every changed file.
2. `pnpm -r run build` passes with zero errors.
3. `pnpm run typecheck` passes with zero errors.
4. `pnpm run lint` passes with zero errors.
5. `pnpm run test` passes.
6. Revert-and-prove, each check separate:
   - Revert the per-result cap move in `conversation-service.ts`. Prove that the "per-call event carries capped content" test fails.
   - Revert the batch cap call. Prove that the "batch cap omits results" test fails.
   - Revert the `default-ignores.ts` use in `file__glob`. Prove that the "excludes apply" test fails.
   - Revert the `FileGlobBlock` cap. Prove that the "glob block shows a summary" test fails.
7. A live check: run a `file__glob` with the pattern `**/*.mjs` in this repository. The result must exclude `node_modules`, must use relative paths, and must be under 20 KB.
8. `git diff --stat` shows no change to `drone-gateway`.

## Open items (deferred, do not do now)

- H5: the `estimateTextTokens` estimator (chars/4) undercounts dense text. Give this its own ADR.
- Make the default ignores user-configurable. Fold this into the `file` config block later.

## Completion summary (2026-12-09)

Executed all 14 steps. Commit `c6fd1c7c` on branch `rc/beta-1` (49 files, +1529/-150).

Delivered:

- **drone-core**: `session.maxToolBatchTokensPercent` (default 30); `DroneFileConfig` (`globMaxResults`/`listMaxResults`, default 500) wired into types, schema, keys, and defaults.
- **drone-agent runtime**: `cap-tool-result.ts` (`capToolResultContent`, `resolveTokenBudget`, `resolveToolResultBudget`) and `tool-result-budget.ts` (`applyBatchBudget`, `OMITTED_TOOL_RESULT_MARKER`).
- **conversation-service**: both budgets resolved once per batch; per-result cap applied inside the `Promise.all` `.then()` before the per-call emit (H1); old `truncateToolResult` block deleted; batch cap at the session-append seam with a `notice`; the cap is unconditional (H4).
- **Bypass paths** (H6): `synthetic-tool-exchange`, skills recall, session import (both callers), and `interactive.ts` all share `resolveToolResultBudget`.
- **file plugin** (H2/producer): `shared/default-ignores.ts` (8 patterns); `file__glob`/`file__list` now relative paths, default excludes, `maxResults` arg (lower-only), `totalMatches`/`totalItems`/`truncated`.
- **TUI**: `summarizeLines`/`summarizeText` in `tui/shared/format.ts`; applied to 12 blocks; `useConversationEventBridge` backstop (2000 lines / 128 KB progress tail-keep, 2 MB single result).
- **Tests**: `cap-tool-result`, `tool-result-budget`, `conversation-service-tool-result-cap`, `file/glob`, `file/list`, `tool-result-blocks`, `conversation-event-bridge`; drone-core default assertions; fixed three pre-existing inline-config test literals (new required `file` field) and one truncation test that set only the per-result cap.
- **Docs**: ADR 310 + index row, `drone-agent/CONTEXT.md` (Tool-Result Budget, Default Glob Ignores), `README.md` (Tool-result size guard), changeset `.changeset/tool-result-size-guard.md`.

Validation: LSP clean; `pnpm -r run build`, `pnpm run typecheck`, `pnpm run lint`, `pnpm run test` all green (5082 passed / 19 skipped). All four revert-and-prove checks discriminate (per-result cap, batch cap, default excludes, glob block cap). Live `file__glob **/*.mjs` → 8 matches, 0.45 KB, relative paths, no `node_modules`. `git diff --stat` shows no change to `drone-gateway`.

Deferred (unchanged): H5 estimator own ADR; user-configurable excludes.