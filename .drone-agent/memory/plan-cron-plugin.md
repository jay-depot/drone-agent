---
key: plan-cron-plugin
tags:
  - plan
  - beta
  - plugin
  - cron
created: 2026-12-05T19:05:43.388Z
updated: 2026-12-05T19:05:43.388Z
---

# Plan: Add the Cron Plugin

## Goal

Add a new `cron` plugin. It manages crontab entries in an idempotent, marker-based way. It offers a `schedule` capability and three tools.

## Why

The bootstrap memory-ingest workflow installs a cron entry. Today it appends the line without a check. A second run adds a duplicate. The code is a local function. Nothing else can use it.

Make a general primitive. Use it for the memory-ingest install and for any later scheduled job.

## Scope

Crontab only. Do not add systemd timers. Do not add other schedulers.

## Design

- Every entry gets a marker comment. Example: `# drone-agent: memory-ingest`.
- The marker identifies entries that the drone manages.
- `ensureEntry` replaces an entry with the same marker. It does not append a duplicate.
- The plugin does not touch entries with no drone marker.

## Steps

### Step 1 — Create the plugin directory

Create `drone-agent/src/plugins/cron/`. Add these files:

- `crontab.ts` — the pure functions.
- `index.ts` — the plugin definition.

### Step 2 — Write the crontab functions

Write these functions in `crontab.ts`. Use `execFile` from `node:child_process` with the `crontab` binary. Do not use a shell string.

```ts
export interface CronEntry {
  marker: string;
  line: string;
}

export async function readCrontab(): Promise<string[]>;
export async function hasEntry(marker: string): Promise<boolean>;
export async function ensureEntry(entry: CronEntry): Promise<void>;
export async function removeEntry(marker: string): Promise<void>;
```

Behavior:

- `readCrontab` runs `crontab -l`. If no crontab exists, return an empty array.
- `hasEntry` returns true when a line carries the marker.
- `ensureEntry` reads the crontab. If a line carries the marker, replace that line. If not, append the line and the marker. Write the result with `crontab -`. Use an atomic write to a temp file, then load it.
- `removeEntry` removes the line and the marker. Keep the other lines.
- Each entry is two lines: the marker comment, then the cron line.

### Step 3 — Write the plugin

Write `index.ts`. Follow the shape of the small utility plugins (`focus`, `wakelock`).

```ts
export const cronPlugin: DronePlugin = {
  metadata: {
    id: 'cron',
    name: 'Cron',
    description: 'Manage crontab entries.',
    defaultEnabled: false,
  },
  register(registration) {
    registration.offer({ readCrontab, hasEntry, ensureEntry, removeEntry });
    registration.registerTool({ /* cron__list */ });
    registration.registerTool({ /* cron__ensure */ });
    registration.registerTool({ /* cron__remove */ });
  },
};
```

The tools:

- `cron__list` — no input. Returns all drone-managed entries.
- `cron__ensure` — input `{ marker: string, line: string }`. Calls `ensureEntry`.
- `cron__remove` — input `{ marker: string }`. Calls `removeEntry`.

### Step 4 — Register the plugin

Add `cronPlugin` to the `staticBuiltInPlugins` array in `drone-agent/src/plugins/index.ts`.

### Step 5 — Add the capability type

Add the `schedule` capability type to `drone-core`. Export it from `drone-core/src/index.ts`.

### Step 6 — Add tests

Add `drone-agent/test/cron.test.ts`. Test these cases:

- `ensureEntry` adds a new entry.
- `ensureEntry` replaces an existing entry with the same marker. It does not duplicate.
- `removeEntry` removes the entry and the marker.
- The functions do not touch entries with no drone marker.

Mock the `crontab` binary. Do not write to the real crontab in a test.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. Run `cron__ensure` two times with the same marker. The crontab has one entry, not two.
6. Run `cron__remove`. The entry is gone. The other crontab lines remain.

## Order

1. Step 1, then Step 2, then Step 3, then Step 4.
2. Step 5 can run in parallel with Step 2.
3. Step 6 needs Step 3.

## Risks

- The `crontab` binary may be absent on some hosts. Return a clear error.
- `crontab -` replaces the whole crontab. A race with another writer can lose data. Read, change, and write in one step. Use a lock if needed.
- Do not use a shell string. Use `execFile` to avoid injection.

## Related

- `plan-seed-memory-ingest-install-tool` uses this plugin.
---
key: plan-cron-plugin
tags:
  - plan
  - beta
  - plugin
  - cron
created: 2026-12-05T19:05:43.388Z
updated: 2026-12-05T19:05:43.388Z
---

# Plan: Add the Cron Plugin

## Goal

Add a new `cron` plugin. It manages crontab entries in an idempotent, marker-based way. It offers a `schedule` capability and three tools.

## Why

The bootstrap memory-ingest workflow installs a cron entry. Today it appends the line without a check. A second run adds a duplicate. The code is a local function. Nothing else can use it.

Make a general primitive. Use it for the memory-ingest install and for any later scheduled job.

## Scope

Crontab only. Do not add systemd timers. Do not add other schedulers.

## Design

- Every entry gets a marker comment. Example: `# drone-agent: memory-ingest`.
- The marker identifies entries that the drone manages.
- `ensureEntry` replaces an entry with the same marker. It does not append a duplicate.
- The plugin does not touch entries with no drone marker.

## Steps

### Step 1 — Create the plugin directory

Create `drone-agent/src/plugins/cron/`. Add these files:

- `crontab.ts` — the pure functions.
- `index.ts` — the plugin definition.

### Step 2 — Write the crontab functions

Write these functions in `crontab.ts`. Use `execFile` from `node:child_process` with the `crontab` binary. Do not use a shell string.

```ts
export interface CronEntry {
  marker: string;
  line: string;
}

export async function readCrontab(): Promise<string[]>;
export async function hasEntry(marker: string): Promise<boolean>;
export async function ensureEntry(entry: CronEntry): Promise<void>;
export async function removeEntry(marker: string): Promise<void>;
```

Behavior:

- `readCrontab` runs `crontab -l`. If no crontab exists, return an empty array.
- `hasEntry` returns true when a line carries the marker.
- `ensureEntry` reads the crontab. If a line carries the marker, replace that line. If not, append the line and the marker. Write the result with `crontab -`. Use an atomic write to a temp file, then load it.
- `removeEntry` removes the line and the marker. Keep the other lines.
- Each entry is two lines: the marker comment, then the cron line.

### Step 3 — Write the plugin

Write `index.ts`. Follow the shape of the small utility plugins (`focus`, `wakelock`).

```ts
export const cronPlugin: DronePlugin = {
  metadata: {
    id: 'cron',
    name: 'Cron',
    description: 'Manage crontab entries.',
    defaultEnabled: false,
  },
  register(registration) {
    registration.offer({ readCrontab, hasEntry, ensureEntry, removeEntry });
    registration.registerTool({/* cron__list */});
    registration.registerTool({/* cron__ensure */});
    registration.registerTool({/* cron__remove */});
  },
};
```

The tools:

- `cron__list` — no input. Returns all drone-managed entries.
- `cron__ensure` — input `{ marker: string, line: string }`. Calls `ensureEntry`.
- `cron__remove` — input `{ marker: string }`. Calls `removeEntry`.

### Step 4 — Register the plugin

Add `cronPlugin` to the `staticBuiltInPlugins` array in `drone-agent/src/plugins/index.ts`.

### Step 5 — Add the capability type

Add the `schedule` capability type to `drone-core`. Export it from `drone-core/src/index.ts`.

### Step 6 — Add tests

Add `drone-agent/test/cron.test.ts`. Test these cases:

- `ensureEntry` adds a new entry.
- `ensureEntry` replaces an existing entry with the same marker. It does not duplicate.
- `removeEntry` removes the entry and the marker.
- The functions do not touch entries with no drone marker.

Mock the `crontab` binary. Do not write to the real crontab in a test.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. Run `cron__ensure` two times with the same marker. The crontab has one entry, not two.
6. Run `cron__remove`. The entry is gone. The other crontab lines remain.

## Order

1. Step 1, then Step 2, then Step 3, then Step 4.
2. Step 5 can run in parallel with Step 2.
3. Step 6 needs Step 3.

## Risks

- The `crontab` binary may be absent on some hosts. Return a clear error.
- `crontab -` replaces the whole crontab. A race with another writer can lose data. Read, change, and write in one step. Use a lock if needed.
- Do not use a shell string. Use `execFile` to avoid injection.

## Related

- `plan-seed-memory-ingest-install-tool` uses this plugin.
