---
key: plan-swarm-shared-macros
tags:
  - plan
  - macros
  - swarm
  - drone-beacon
  - drone-coordinator
  - drone-coordinator-ui
  - slash-commands
  - ADR-284
created: 2026-11-29T20:48:16.715Z
updated: 2026-11-29T20:49:54.042Z
---

# Plan — Swarm-shared macros

**Status**: Ready for execution. No branch set. Use a feature branch (for example `feat/swarm-shared-macros`).
**Executor**: persona `code`. One reviewer pass at the end.

## 1. Summary — what and why

A macro is a user-authored slash command. It is defined in a `.macro` file. The macros plugin replays the macro's steps: each step is a slash command or a chat prompt.

Today macros are agent-local. They load from `~/.drone-agent/macros/*.macro` and `<cwd>/.drone-agent/macros/*.macro`. No other machine sees them.

This plan shares macros across the swarm. A macro authored in the coordinator UI becomes available to every agent. The distribution path copies the skills/personas path: coordinator DB → beacon mirror → agent provider → slash command.

**This plan does not make the model aware of macros.** The LLM never sees a macro. A human types a macro. This is deliberate. The model-awareness question is deferred (see section 7).

The plan also fixes a latent bug. The macros plugin registers each macro as a slash command **once**, at startup. It cannot unregister. `/macro reload` re-reads the files but does **not** register new commands. So a `.macro` file added after startup is not invokable. Swarm macros arrive **after** connect, so this must be fixed first.

## 2. Decisions (locked with the user)

- **D1 — Distribution only.** Macros are shared plumbing. The model does not learn that macros exist. The model cannot invoke a macro.
- **D2 — Store.** Shared macros live in the coordinator DB. They mirror to each beacon. This matches skills.
- **D3 — Precedence.** A macro command resolves by the scope ladder. The lower number wins. The order is: project (`PRECEDENCE_PROJECT` = 2000), then user (`PRECEDENCE_USER` = 3000), then coordinator (`PRECEDENCE_COORDINATOR` = 4000), then beacon (`PRECEDENCE_SWARM` = 5000). The first provider that supplies the command wins. Reuse the existing `PRECEDENCE_*` constants.
- **D4 — Coordinator UI.** Add a `/macros` page. It lists, creates, edits, and deletes macros. This matches the skills page.
- **D5 — Not persona-ownable.** A macro has no owner. No `personaId`. No owned writer. A macro is a user shortcut, not persona knowledge.
- **D6 — Dynamic slash commands.** Add runtime register **and** unregister for macro slash commands. This fixes the reload bug and lets swarm macros arrive after connect.
- **D7 — Reserved names.** A macro must not shadow a built-in slash command. The plugin skips a reserved macro and warns. The server rejects a reserved macro with HTTP 400.
- **D8 — Body is the source of truth.** The DB stores the raw `.macro` file body. The description is derived from the body. This matches the persona precedent (ADR 228: store the blob, parse on read).

## 3. Data model

### 3.1 The macro domain type (`drone-core/src/domain-types.ts`)

```ts
export type Macro = {
  /** Public macro id: the command name WITHOUT the leading slash. */
  id: string;
  /** Derived from the `#!` line of `body`. */
  description: string;
  /** The raw `.macro` file body. This is the source of truth. */
  body: string;
  scope: 'local' | 'coordinator';
  createdAt: number;
  updatedAt: number;
};

export type CreateMacroRequest = {
  id: string;
  body: string;
};
```

### 3.2 The runtime definition type (`drone-core/src/macro-types.ts`, new)

This moves `DroneMacroStep` and `DroneMacroDefinition` from the macros plugin to drone-core. ADR 087 moved them **out** of `plugin-system.ts`. A dedicated drone-core module is different, and the beacon and coordinator now need the parser. See ADR 284.

```ts
export type DroneMacroStep =
  { kind: 'slashCommand'; line: string } | { kind: 'chatPrompt'; text: string };

export type DroneMacroDefinition = {
  /** Slash command name, with the leading slash. Example: "/deploy". */
  command: string;
  description: string;
  /** Source path, or a synthetic origin for a DB row. */
  filePath: string;
  steps: DroneMacroStep[];
  argSpec: { position: number; required: boolean }[];
  hasCatchAll: boolean;
  catchAllOptional: boolean;
  /** Where this macro came from. */
  source: 'user' | 'project' | 'beacon' | 'coordinator';
  /** Provider precedence. Lower number wins. */
  precedence?: number;
};

/** Slash-command names that a macro must not shadow. */
export const RESERVED_MACRO_COMMANDS: readonly string[] = [
  '/exit',
  '/quit',
  '/help',
  '/clear',
  '/plugins',
  '/tools',
  '/systemprompt',
  '/tool',
  '/exec',
  '/debug',
  '/steer',
  '/btw',
];

/** Add the leading slash to a macro id. */
export function macroCommandName(id: string): string {
  return id.startsWith('/') ? id : `/${id}`;
}

/** Remove the leading slash from a macro command. */
export function macroId(command: string): string {
  return command.startsWith('/') ? command.slice(1) : command;
}
```

### 3.3 The macro parser moves to drone-core (`drone-core/src/macro-parser.ts`, new)

Move `parseMacroFile` and `substituteMacroArgs` from `drone-agent/src/plugins/macros/parser.ts` to `drone-core/src/macro-parser.ts`. The code does not change. The servers need `parseMacroFile` to validate a macro body and derive the description.

### 3.4 The provider type (`drone-core/src/provider-types.ts`)

```ts
export type DroneMacroProvider = {
  id: string;
  /** Precedence. Lower number wins. */
  precedence: number;
  getMacros: () => DroneMacroDefinition[];
  /** `command` includes the leading slash. */
  getMacro: (command: string) => DroneMacroDefinition | undefined;
  reloadMacros: () => Promise<void>;
};
```

### 3.5 The capability (`drone-core/src/capabilities.ts`)

```ts
export type DroneMacrosCapability = {
  getMacros: () => DroneMacroDefinition[];
  getMacro: (command: string) => DroneMacroDefinition | undefined;
  /** Reload every provider, then re-register the slash commands. */
  reloadMacros: () => Promise<void>;
  registerProvider: (provider: DroneMacroProvider) => void;
  unregisterProvider: (providerId: string) => void;
};
```

### 3.6 The engine registration (`drone-core/src/plugin-system.ts`)

Add two **optional** members to `DronePluginRegistration`. Optional members do not break existing test mocks.

```ts
  /** Unregister one slash command of this plugin. Returns true when removed. */
  unregisterSlashCommand?: (command: string) => boolean;
  /** List every registered slash command (built-in and plugin). */
  listSlashCommands?: () => DroneSlashCommand[];
```

### 3.7 DB tables

Coordinator `macros` table:

```sql
CREATE TABLE IF NOT EXISTS macros (
  id TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'local',
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
```

The beacon table is the same. No `key` column. No `personaId` column. Macros are not ownable.

## 4. Order of work and dependencies

- Phase 1 (drone-core + engine) is first. Everything depends on it.
- Phase 2 (macros broker) needs Phase 1.
- Phase 3 (swarm providers) needs Phase 1 and Phase 2.
- Phase 4 (beacon) and Phase 5 (coordinator) are independent of Phase 2 and 3. They need Phase 1.
- Phase 6 (UI) needs Phase 5.
- Phase 7 (docs) needs the code to be final.
- Phase 8 is validation.

Run `pnpm -r run build` after Phase 1. Dependent packages read `drone-core` from `dist/`.

---

## Phase 1 — drone-core types and the engine slash-command registry

### Step 1 — Add the macro types to drone-core [agent: code]

**New file**: `drone-core/src/macro-types.ts`

Add the code in section 3.2.

### Step 2 — Move the macro parser to drone-core [agent: code]

**New file**: `drone-core/src/macro-parser.ts`

1. Copy `parseMacroFile` and `substituteMacroArgs` from `drone-agent/src/plugins/macros/parser.ts`. Change the import of the types to `./macro-types.js`.
2. **Delete** `drone-agent/src/plugins/macros/parser.ts`.
3. Update every import of the deleted file. Search: `grep -rn "macros/parser" drone-agent/src drone-agent/test`.

### Step 3 — Add the provider type and the capability [agent: code]

1. **File**: `drone-core/src/provider-types.ts` — add `DroneMacroProvider` (section 3.4).
2. **File**: `drone-core/src/capabilities.ts` — add `DroneMacrosCapability` (section 3.5).
3. **File**: `drone-core/src/domain-types.ts` — add `Macro` and `CreateMacroRequest` (section 3.1).
4. **File**: `drone-core/src/plugin-system.ts` — add the two optional members to `DronePluginRegistration` (section 3.6).
5. **File**: `drone-core/src/index.ts` — export `macro-types.js`, `macro-parser.js`, and the new types. Follow the existing export style.

### Step 4 — Re-export the macro types from the plugin [agent: code]

**File**: `drone-agent/src/plugins/macros/types.ts`

Replace the file body with a re-export:

```ts
export type { DroneMacroStep, DroneMacroDefinition } from 'drone-core';
```

### Step 5 — Implement unregister and list in the engine [agent: code]

**File**: `drone-agent/src/runtime/plugin-engine.ts`

1. Add the two methods to the `registration` object. Put them next to `registerSlashCommand` (near line 894).

```ts
      unregisterSlashCommand: (command: string) => {
        const existing = slashCommands.get(plugin.metadata.id);
        if (!existing) return false;
        const idx = existing.findIndex(cmd => cmd.command === command);
        if (idx === -1) return false;
        existing.splice(idx, 1);
        if (existing.length === 0) slashCommands.delete(plugin.metadata.id);
        return true;
      },
      listSlashCommands: () => [
        ...[...slashCommands.values()].flat(),
        ...builtInSlashCommands,
      ],
```

2. Confirm that the engine object type matches `DronePluginRegistration`.

### Step 6 — Build drone-core [agent: code]

```bash
pnpm -r run build
```

### Step 7 — Test the engine unregister [agent: test]

**New file**: `drone-agent/test/plugins/macros/slash-unregister.test.ts`

Cover:

- `registerSlashCommand` then `unregisterSlashCommand` removes the command.
- `unregisterSlashCommand` of an unknown command returns `false`.
- `listSlashCommands` includes built-in commands and plugin commands.
- A re-register after unregister succeeds. It must not throw "already registered".

---

## Phase 2 — the macros broker

The macros plugin becomes a broker. It keeps an internal disk provider for user scope and one for project scope. It exposes `registerProvider` for the swarm plugin. It registers and unregisters the per-macro slash commands at runtime.

**Design note (document in the ADR).** Skills use **separate** provider plugins. Macros use **internal** disk providers. Reason: macros are `defaultEnabled: true`. Skills are opt-in. Two new default-on provider plugins would add surface for no gain. The provider mechanism is the same.

### Step 8 — Add the disk provider factory [agent: code]

**New file**: `drone-agent/src/plugins/macros/provider.ts`

```ts
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  DroneLogger,
  DroneMacroDefinition,
  DroneMacroProvider,
} from 'drone-core';
import { parseMacroFile } from 'drone-core';

export type DiskMacroProviderOptions = {
  id: string;
  precedence: number;
  source: 'user' | 'project';
  dir: string;
  logger?: DroneLogger;
};

export function createDiskMacroProvider(
  options: DiskMacroProviderOptions
): DroneMacroProvider {
  const { id, precedence, source, dir, logger } = options;
  let macros = new Map<string, DroneMacroDefinition>();

  async function reloadMacros(): Promise<void> {
    let entries: string[] = [];
    try {
      entries = await readdir(dir);
    } catch {
      macros = new Map();
      return;
    }
    const next = new Map<string, DroneMacroDefinition>();
    for (const entry of entries) {
      if (!entry.endsWith('.macro')) continue;
      const filePath = path.join(dir, entry);
      try {
        const content = await readFile(filePath, 'utf-8');
        const definition = parseMacroFile(content, filePath);
        definition.source = source;
        definition.precedence = precedence;
        next.set(definition.command, definition);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger?.warn(`Skipping invalid macro file "${filePath}": ${message}`);
      }
    }
    macros = next;
  }

  return {
    id,
    precedence,
    getMacros: () => [...macros.values()],
    getMacro: command => macros.get(command),
    reloadMacros,
  };
}
```

### Step 9 — Rewrite the macros broker [agent: code]

**File**: `drone-agent/src/plugins/macros/index.ts`

Replace the file. The new structure:

```ts
import os from 'node:os';
import path from 'node:path';
import type {
  DroneMacroDefinition,
  DroneMacroProvider,
  DroneMacrosCapability,
  DronePlugin,
  DroneSlashCommandContext,
} from 'drone-core';
import {
  PRECEDENCE_PROJECT,
  PRECEDENCE_USER,
  RESERVED_MACRO_COMMANDS,
  insertSortedByPrecedence,
  removeById,
  substituteMacroArgs,
} from 'drone-core';
import { createDiskMacroProvider } from './provider.js';

export const macrosPlugin: DronePlugin = {
  metadata: {
    id: 'macros',
    name: 'Macros',
    version: '1.0.0',
    description: 'Custom slash commands from .macro files',
    defaultEnabled: true,
  },
  register: async registration => {
    const { logger, registerSlashCommand, unregisterSlashCommand, offer } =
      registration;
    const projectDir = process.cwd();

    const providers: DroneMacroProvider[] = [];
    const registeredCommands = new Set<string>();

    // ... formatMacroUsage / formatMacroHelp (unchanged) ...

    function getAllMacros(): DroneMacroDefinition[] {
      const seen = new Set<string>();
      const result: DroneMacroDefinition[] = [];
      for (const provider of providers) {
        for (const macro of provider.getMacros()) {
          if (seen.has(macro.command)) continue;
          seen.add(macro.command);
          result.push(macro);
        }
      }
      return result;
    }

    function makeHandler(macro: DroneMacroDefinition) {
      return async (ctx: DroneSlashCommandContext) => {
        // ... the current per-macro handler body, unchanged ...
        return true;
      };
    }

    function syncSlashCommands(): void {
      for (const command of [...registeredCommands]) {
        unregisterSlashCommand?.(command);
      }
      registeredCommands.clear();

      const taken = new Set(
        (registration.listSlashCommands?.() ?? []).map(cmd => cmd.command)
      );

      for (const macro of getAllMacros()) {
        if (RESERVED_MACRO_COMMANDS.includes(macro.command)) {
          logger.warn(
            `Macro "${macro.command}" skipped: it shadows a built-in command.`
          );
          continue;
        }
        if (registeredCommands.has(macro.command)) continue;
        if (taken.has(macro.command)) {
          logger.warn(
            `Macro "${macro.command}" skipped: the command is already in use.`
          );
          continue;
        }
        registerSlashCommand({
          command: macro.command,
          description: macro.description,
          handler: makeHandler(macro),
        });
        registeredCommands.add(macro.command);
      }
    }

    async function reloadMacros(): Promise<void> {
      for (const provider of providers) {
        await provider.reloadMacros();
      }
      syncSlashCommands();
    }

    // Internal disk providers. Order does not matter; the registry sorts.
    insertSortedByPrecedence(
      providers,
      createDiskMacroProvider({
        id: 'macro-provider-project',
        precedence: PRECEDENCE_PROJECT,
        source: 'project',
        dir: path.join(projectDir, '.drone-agent', 'macros'),
        logger,
      })
    );
    insertSortedByPrecedence(
      providers,
      createDiskMacroProvider({
        id: 'macro-provider-user',
        precedence: PRECEDENCE_USER,
        source: 'user',
        dir: path.join(os.homedir(), '.drone-agent', 'macros'),
        logger,
      })
    );

    await reloadMacros();

    const capability: DroneMacrosCapability = {
      getMacros: () => getAllMacros(),
      getMacro: command => getAllMacros().find(m => m.command === command),
      reloadMacros,
      registerProvider: provider => {
        insertSortedByPrecedence(providers, provider);
      },
      unregisterProvider: providerId => {
        removeById(providers, providerId);
      },
    };
    offer<DroneMacrosCapability>(capability);

    registration.hooks.onPluginsLoaded(async () => {
      await reloadMacros();
      logger.info(`loaded ${getAllMacros().length} macro(s)`);
    });

    // The /macro command keeps list, show, reload. Add providers.
    registerSlashCommand({
      command: '/macro',
      description: 'Manage macros: list, show, reload, providers.',
      busyBehavior: true,
      handler: async ctx => {
        const subcommand = ctx.args[0] ?? '';
        if (subcommand === 'list') {
          const all = getAllMacros();
          ctx.logger.info(
            all.length === 0
              ? 'No macros loaded.'
              : `Loaded macros:\n${all.map(m => formatMacroHelp(m)).join('\n')}`
          );
          return true;
        }
        if (subcommand === 'reload') {
          await reloadMacros();
          ctx.logger.info(`Reloaded ${getAllMacros().length} macro(s).`);
          return true;
        }
        if (subcommand === 'show') {
          const name = ctx.args.slice(1).join(' ');
          const macro = capability.getMacro(
            name.startsWith('/') ? name : `/${name}`
          );
          ctx.logger.info(
            macro
              ? `Macro: ${macro.command}\nDescription: ${macro.description}\nSource: ${macro.source}\nSteps: ${macro.steps.length}`
              : `Unknown macro: ${name}`
          );
          return true;
        }
        if (subcommand === 'providers') {
          ctx.logger.info(
            providers
              .map(
                p =>
                  `${p.id} (precedence ${p.precedence}): ${p.getMacros().length}`
              )
              .join('\n')
          );
          return true;
        }
        ctx.logger.warn(
          'Unknown macro command. Try: /macro list, /macro show <name>, /macro reload, /macro providers'
        );
        return true;
      },
    });

    // Keep the reload workflow. Keep the help snippets. Update the help text.
  },
};
```

**Notes for the executor**:

- Keep `formatMacroUsage`, `formatMacroHelp`, the help snippets, and the `reload` workflow. Update the help text to mention `providers`.
- Keep the `emitEvent({ kind: 'macroExecuted', command })` call in the handler.
- Remove the local `MacrosCapability` type. Use `DroneMacrosCapability`.
- `getMacro` on the capability does a linear scan. The map is small. This is acceptable. If you prefer, keep a merged `Map` that `syncSlashCommands` rebuilds.

### Step 10 — Test the macros broker [agent: test]

**New file**: `drone-agent/test/plugins/macros/broker.test.ts`

Use a mock `DronePluginRegistration`. Capture the registered slash commands.

Cover:

- A disk macro registers a slash command.
- `reloadMacros` picks up a new `.macro` file and registers a new command.
- `reloadMacros` removes a deleted `.macro` file's command.
- A changed macro body re-registers the command with the new handler.
- A macro named `/exit` is skipped, and a warning is logged.
- Precedence: a project macro and a user macro with the same command resolve to the project macro.
- `registerProvider` adds a provider. Its macros appear.
- `unregisterProvider` removes a provider. Its macros disappear.

Use a temporary directory for the disk files. Use `mkdtemp` from `node:fs/promises`.

---

## Phase 3 — the swarm macro providers

### Step 11 — Extend the swarm context [agent: code]

**File**: `drone-agent/src/plugins/swarm/context.ts`

Add three fields to `SwarmContext`:

```ts
  beaconMacros: Map<string, DroneMacroDefinition>;
  coordinatorMacros: Map<string, DroneMacroDefinition>;
  /** The macros broker capability, when the macros plugin is enabled. */
  macrosCap?: DroneMacrosCapability;
```

Initialize the two maps in `createSwarmContext`.

### Step 12 — Add the macro providers [agent: code]

**File**: `drone-agent/src/plugins/swarm/providers.ts`

Add:

```ts
interface BeaconMacro {
  id: string;
  description: string;
  body: string;
  scope: 'local' | 'coordinator';
}

async function reloadMacrosFromBeacon(ctx: SwarmContext): Promise<void> {
  try {
    const res = await fetch(`${ctx.baseUrl}/macros`);
    if (!res.ok) {
      ctx.registration.logger.error(
        `Failed to load macros from beacon: ${res.status}`
      );
      return;
    }
    const rows = (await res.json()) as BeaconMacro[];
    const beacon = new Map<string, DroneMacroDefinition>();
    const coordinator = new Map<string, DroneMacroDefinition>();
    for (const row of rows) {
      let definition: DroneMacroDefinition;
      try {
        definition = parseMacroFile(row.body, `beacon:${row.id}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.registration.logger.warn(
          `Skipping invalid macro "${row.id}" from beacon: ${message}`
        );
        continue;
      }
      if (row.scope === 'coordinator') {
        definition.source = 'coordinator';
        coordinator.set(definition.command, definition);
      } else {
        definition.source = 'beacon';
        beacon.set(definition.command, definition);
      }
    }
    ctx.beaconMacros = beacon;
    ctx.coordinatorMacros = coordinator;
  } catch (err) {
    ctx.registration.logger.error(`Failed to load macros from beacon: ${err}`);
  }
}

export function registerMacroProviders(
  ctx: SwarmContext,
  macrosCap: DroneMacrosCapability
): void {
  const beaconProvider: DroneMacroProvider = {
    id: 'swarm-macro-beacon',
    precedence: PRECEDENCE_SWARM,
    getMacros: () => [...ctx.beaconMacros.values()],
    getMacro: command => ctx.beaconMacros.get(command),
    reloadMacros: () => reloadMacrosFromBeacon(ctx),
  };
  const coordinatorProvider: DroneMacroProvider = {
    id: 'swarm-macro-coordinator',
    precedence: PRECEDENCE_COORDINATOR,
    getMacros: () => [...ctx.coordinatorMacros.values()],
    getMacro: command => ctx.coordinatorMacros.get(command),
    reloadMacros: () => reloadMacrosFromBeacon(ctx),
  };
  macrosCap.registerProvider(beaconProvider);
  macrosCap.registerProvider(coordinatorProvider);
}
```

Import `parseMacroFile` from `drone-core`. Import the types from `drone-core`.

### Step 13 — Wire the swarm plugin [agent: code]

**File**: `drone-agent/src/plugins/swarm/index.ts`

1. Add `{ id: 'macros', optional: true }` to the plugin `dependencies`.
2. After `registerSkillProviders(ctx, skillsCap)`, add:

```ts
const macrosCap = registration.request<DroneMacrosCapability>('macros');
if (macrosCap) {
  registerMacroProviders(ctx, macrosCap);
  ctx.macrosCap = macrosCap;
} else {
  registration.logger.warn(
    'macros broker not available; swarm macros will not be loaded'
  );
}
```

### Step 14 — Reload macros on connect [agent: code]

**File**: `drone-agent/src/plugins/swarm/connect.ts`

In `connectToBeacon`, after `await reloadFromBeacon(ctx);`, add:

```ts
await ctx.macrosCap?.reloadMacros();
```

This reloads the swarm providers and re-registers the slash commands.

### Step 15 — Test the swarm macro providers [agent: test]

**New file**: `drone-agent/test/plugins/swarm/macro-providers.test.ts`

Build a real `createSwarmContext(...)`. Stub `fetch`.

Cover:

- `reloadMacrosFromBeacon` splits rows by `scope` into the two maps.
- A `scope: 'coordinator'` row lands in `coordinatorMacros`. A `local` row lands in `beaconMacros`.
- The map key is the command with the leading slash.
- An invalid macro body is skipped with a warning, and the other rows still load.
- `registerMacroProviders` registers two providers with precedence `PRECEDENCE_SWARM` and `PRECEDENCE_COORDINATOR`.

---

## Phase 4 — the beacon

### Step 16 — Add the macros table [agent: code]

**File**: `drone-beacon/src/db/init.ts`

Add the `CREATE TABLE IF NOT EXISTS macros` statement from section 3.7. Put it next to the `skills` table. No migration is needed. This is a new table.

### Step 17 — Add the beacon macro DB module [agent: code]

**New file**: `drone-beacon/src/db/macros.ts`

Mirror `drone-beacon/src/db/skills.ts`. Use the shared `listRows` helper from `drone-swarm-common`.

```ts
import {
  parseMacroFile,
  macroId,
  type CreateMacroRequest,
  type Macro,
} from 'drone-core';
import { getDatabase } from './init.js';
import { listRows } from 'drone-swarm-common';

export type CreateMacroOptions = { scope?: 'local' | 'coordinator' };

/** Parse and validate a macro body. Throws on an invalid body. */
export function deriveMacroDescription(body: string): string {
  return parseMacroFile(body, '(request)').description;
}

export function createMacro(
  req: CreateMacroRequest,
  opts: CreateMacroOptions = {}
): Macro {
  const parsed = parseMacroFile(req.body, '(request)');
  if (macroId(parsed.command) !== req.id) {
    throw new Error(
      `Macro id "${req.id}" does not match the command "${parsed.command}" in the body.`
    );
  }
  const now = Date.now();
  const macro: Macro = {
    id: req.id,
    description: parsed.description,
    body: req.body,
    scope: opts.scope ?? 'local',
    createdAt: now,
    updatedAt: now,
  };
  const stmt = getDatabase().prepare(`
    INSERT INTO macros (id, description, body, scope, createdAt, updatedAt)
    VALUES (@id, @description, @body, @scope, @createdAt, @updatedAt)
  `);
  stmt.run(macro);
  return macro;
}

export function getMacro(id: string): Macro | undefined {
  /* SELECT * FROM macros WHERE id = ? */
}
export function listMacros(): Macro[] {
  return listRows<Macro>(getDatabase, 'macros', { orderBy: 'id' });
}
export function listLocalMacros(): Macro[] {
  /* WHERE scope = 'local' */
}
export function updateMacro(
  id: string,
  req: Partial<CreateMacroRequest>
): Macro | undefined {
  /* re-parse body; UPDATE description, body, updatedAt */
}
export function deleteMacro(id: string): boolean {
  /* DELETE FROM macros WHERE id = ? */
}
export function upsertMacroFromCoordinator(macro: Macro): void {
  /* INSERT OR REPLACE */
}
export function deleteCoordinatorMacrosNotIn(ids: Set<string>): number {
  /* DELETE WHERE scope='coordinator' AND id NOT IN (...) */
}
```

**Note**: `updateMacro` re-parses the body and re-derives the description. It validates the id, as `createMacro` does.

### Step 18 — Export the beacon macro DB module [agent: code]

**File**: `drone-beacon/src/db/index.ts`

Add `export * from './macros.js';`.

### Step 19 — Add the beacon macro routes [agent: code]

**New file**: `drone-beacon/src/routes/macros.ts`

Mirror `drone-beacon/src/routes/skills.ts`. Global macros only. No persona-owned routes.

| Method | Path          | Action                                                                                             |
| ------ | ------------- | -------------------------------------------------------------------------------------------------- |
| POST   | `/macros`     | `db.createMacro(body, { scope: 'local' })`, then `pushGlobalMacro`                                 |
| GET    | `/macros`     | `db.listMacros()`                                                                                  |
| GET    | `/macros/:id` | `db.getMacro(id)`; 404 when absent                                                                 |
| PUT    | `/macros/:id` | `db.updateMacro(id, body)`; 404 when absent; then `pushGlobalMacro`                                |
| DELETE | `/macros/:id` | `db.getMacro(id)`, then `db.deleteMacro(id)`; 404 when absent; then `pushDeleteMacroOnCoordinator` |

1. Wrap `createMacro` and `updateMacro` in `try/catch`. On a validation error, return `reply.code(400).send({ error: message })`.
2. Reject a reserved id. Check `RESERVED_MACRO_COMMANDS.includes(macroCommandName(id))`. Return 400.
3. Add the two push helpers. Mirror `pushGlobalSkill` and `pushDeleteOnCoordinator`:

```ts
function pushGlobalMacro(macro: Macro): void {
  if (macro.scope !== 'local') return;
  const client = getCoordinatorClient();
  if (client) {
    client.pushMacro(macro).catch(err => {
      logger.warn(`Failed to push macro to coordinator: ${err}`);
    });
  }
}
```

`pushDeleteMacroOnCoordinator` calls `client.deleteMacro(existing.id)`.

### Step 20 — Register the beacon macro routes [agent: code]

**File**: `drone-beacon/src/routes/index.ts`

Add `import macros from './macros.js';` and `macros(app);`.

### Step 21 — Add the beacon coordinator-client methods [agent: code]

**File**: `drone-beacon/src/coordinator-client.ts`

Add three methods to the interface and the implementation. Mirror `fetchSkills`, `pushSkill`, and `deleteSkill`.

```ts
async fetchMacros(): Promise<Macro[]> {
  if (!coordinatorTrusted()) return [];
  const res = await cfetch(`${baseUrl}/api/macros`);
  if (!res.ok) throw new Error(`Failed to fetch macros: ${res.status}`);
  const macros = (await res.json()) as Macro[];
  return macros.map(m => ({ ...m, scope: 'coordinator' as const }));
}
```

`pushMacro` and `deleteMacro` use `sendFireAndForget` with kinds `'pushMacro'` and `'deleteMacro'`. Endpoints: `POST /api/macros` and `DELETE /api/macros/:id`.

### Step 22 — Pull and reconcile macros on sync [agent: code]

**File**: `drone-beacon/src/routes/context.ts`

In `triggerCoordinatorSync`, after the skills block, add:

```ts
const macros = await client.fetchMacros();
for (const macro of macros) {
  db.upsertMacroFromCoordinator(macro);
}
if (macros.length > 0) {
  db.deleteCoordinatorMacrosNotIn(new Set(macros.map(m => m.id)));
}
```

Add `macros.length` to the final `logger.info` line.

### Step 23 — Test the beacon macros [agent: test]

**New files**: `drone-beacon/test/macros-routes.test.ts` and `drone-beacon/test/macros-db.test.ts`

Use the harness in `drone-beacon/test/app-helper.ts` and `test/setup.ts`.

Cover:

- POST `/macros` returns 201 and stores the row. The description is derived from the body.
- POST with an invalid body returns 400.
- POST with a reserved id returns 400.
- GET `/macros` returns the row. GET `/macros/:id` returns 404 for an unknown id.
- PUT updates the body and the description. PUT returns 404 for an unknown id.
- DELETE removes the row. DELETE returns 404 for an unknown id.
- A local macro push calls `client.pushMacro`. A coordinator-scoped row does not push.
- `upsertMacroFromCoordinator` and `deleteCoordinatorMacrosNotIn` behave as described.

---

## Phase 5 — the coordinator

### Step 24 — Add the coordinator macros table [agent: code]

**File**: `drone-coordinator/src/db/init.ts`

Add the `CREATE TABLE IF NOT EXISTS macros` statement from section 3.7. No migration is needed.

### Step 25 — Add the coordinator macro DB module [agent: code]

**New file**: `drone-coordinator/src/db/macros.ts`

Mirror `drone-coordinator/src/db/skills.ts`, but simpler (no owner).

```ts
export function createMacro(req: CreateMacroRequest): Macro {
  /* scope: 'coordinator' */
}
export function getMacro(id: string): Macro | undefined {
  /* SELECT * FROM macros WHERE id = ? */
}
export function listMacros(): Macro[] {
  /* listRows, orderBy id */
}
export function updateMacro(
  id: string,
  req: Partial<CreateMacroRequest>
): Macro | undefined {
  /* re-parse body */
}
export function deleteMacro(id: string): boolean {
  /* DELETE FROM macros WHERE id = ? */
}
```

`createMacro` and `updateMacro` validate the body and the id, as the beacon does. Put the shared validation in one place. **Extract a shared helper** into `drone-swarm-common` (for example `buildMacroRow(id, body, scope)`), and call it from both the beacon and the coordinator. Do not write the rule twice.

### Step 26 — Export and register [agent: code]

1. **File**: `drone-coordinator/src/db/index.ts` — add `export * from './macros.js';`.
2. **File**: `drone-coordinator/src/types.ts` — re-export `Macro` and `CreateMacroRequest` from `drone-core`.
3. **New file**: `drone-coordinator/src/routes/macros.ts` — mirror `skills.ts`. Routes: POST `/macros`, GET `/macros`, GET `/macros/:id`, PUT `/macros/:id`, DELETE `/macros/:id`. Return 400 on a validation error.
4. **File**: `drone-coordinator/src/routes/index.ts` — add `import macros from './macros.js';` and `macros(api);`.

### Step 27 — Test the coordinator macros [agent: test]

**New files**: `drone-coordinator/test/routes/macros.test.ts` and `drone-coordinator/test/macros-db.test.ts`

Use `test/app-helper.ts` and `test/setup.ts`.

Cover:

- POST returns 201. The row has `scope: 'coordinator'`.
- POST with an invalid body or a reserved id returns 400.
- GET list and GET by id. GET by id returns 404 for an unknown id.
- PUT updates the body and the description. PUT returns 404 for an unknown id.
- DELETE removes the row. DELETE returns 404 for an unknown id.

---

## Phase 6 — the coordinator UI

### Step 28 — Add the UI types [agent: code]

**File**: `drone-coordinator-ui/src/lib/types.ts`

```ts
export interface Macro {
  id: string;
  description: string;
  body: string;
  scope: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateMacroRequest {
  id: string;
  body: string;
}
```

### Step 29 — Add the macros list page [agent: code]

**New file**: `drone-coordinator-ui/src/pages/macros.tsx`

Copy `drone-coordinator-ui/src/pages/skills.tsx`. Change the fields:

- Fetch `GET /api/macros`.
- Show `id`, `description`, `scope`, `updatedAt`.
- Search matches `id` and `description`.
- Delete calls `DELETE /api/macros/:id`.
- The "New Macro" button navigates to `/macros/new`.

### Step 30 — Add the macro editor page [agent: code]

**New file**: `drone-coordinator-ui/src/pages/macro-editor.tsx`

Copy `drone-coordinator-ui/src/pages/skill-editor.tsx`. Change the fields:

- Fields: `id` and `body` (a textarea, `font-mono`).
- No `scope` select. The scope is always `coordinator`.
- Auto-fill `id` from the body's `#!` line when possible. Keep `id` editable on create. Disable it on edit.
- Create: `POST /api/macros`. Edit: `PUT /api/macros/:id`.
- Show an inline `ErrorBanner` on failure.
- Add a short help block that shows the `.macro` DSL: the `#!` line, slash-command steps, chat-prompt steps, and the argument placeholders.

### Step 31 — Add the macro detail page [agent: code]

**New file**: `drone-coordinator-ui/src/pages/macro-detail.tsx`

Copy `drone-coordinator-ui/src/pages/skill-detail.tsx`. Show `id`, `description`, `scope`, `updatedAt`, and the `body` in a `<pre>`. Add Edit and Delete buttons.

### Step 32 — Add the routes and the nav entry [agent: code]

**File**: `drone-coordinator-ui/src/App.tsx`

1. Add the imports for the three pages.
2. Add the nav item: `{ to: '/macros', label: 'Macros', icon: '⌘' }`. Put it after the Skills item.
3. Add the routes **before** the catch-all route:

```tsx
<Route path="/macros" element={<MacrosPage />} />
<Route path="/macros/new" element={<MacroEditorPage />} />
<Route path="/macros/:id" element={<MacroDetailPage />} />
<Route path="/macros/:id/edit" element={<MacroEditorPage />} />
```

### Step 33 — Test the UI pages [agent: test]

**New files**: `drone-coordinator-ui/src/pages/macros.test.tsx`, `macro-editor.test.tsx`, `macro-detail.test.tsx`

Copy the skills page tests. Use Vitest, `@testing-library/react`, and `@testing-library/user-event`. Stub `fetch`.

Cover:

- The list renders macros and shows the empty state.
- Delete opens the dialog and calls `DELETE /api/macros/:id`.
- The editor creates a macro and navigates on success.
- The editor shows an inline error on failure.
- The detail page renders the body and the delete dialog.

Also update `drone-coordinator-ui/src/App.test.tsx` to cover the new nav item and routes.

---

## Phase 7 — documentation

### Step 34 — Write the ADR [agent: code]

**New file**: `docs/adr/284-swarm-shared-macros.md`

Content:

- **Context.** Macros are agent-local. The `MacrosCapability` had no consumer. `registerSlashCommand` was append-only, so `/macro reload` could not register a new command. A macro added after startup was not invokable.
- **Decision.** State D1 to D8 from section 2.
- **Note.** ADR 087 moved `DroneMacroStep` and `DroneMacroDefinition` out of `plugin-system.ts`. This ADR moves them into a dedicated `drone-core/src/macro-types.ts` module, and moves the parser into `drone-core/src/macro-parser.ts`, because the beacon and the coordinator now parse macro bodies. This refines ADR 087. It does not contradict it.
- **Note.** Skills use separate provider plugins. Macros use internal disk providers, because macros are default-on.
- **Note.** The engine gained `unregisterSlashCommand` and `listSlashCommands` on `DronePluginRegistration`, both optional.
- **Consequences.** The model still does not see macros. The model-awareness question is deferred to the remote-spawn overhaul (see section 7).
- **Does not amend** an earlier ADR. It extends ADR 226's scope-ladder idea to macros.

### Step 35 — Update the ADR index and the agent docs [agent: code]

1. **File**: `docs/adr/index.md` — add the row for 284 at the top. Run the duplicate check:

```bash
ls docs/adr | grep -E '^[0-9]{3}-' | sed 's/-.*//' | sort | uniq -d   # must be empty
sed -n '1,3p' docs/adr/index.md                                       # no prose above the table
```

2. **File**: `docs/agents/swarm-plugin.md` — add a short section. Describe the shared macros: the coordinator table, the beacon mirror, the provider, and the precedence ladder. Reference ADR 284.

### Step 36 — Update the project wiki [agent: code]

Vault: `/home/unleet/Obsidian/drone-agent-project`.

1. Add the pointer stub `decisions/284-swarm-shared-macros.md`. Match the shape of another `decisions/NNN-*.md` stub.
2. Add the 284 row to `decisions/index.md`.
3. Update `index.md`. Add a `concepts/…` or `modules/…` line for shared macros.
4. Append an entry to `log.md`.
5. Update `meta.json`.

---

## Phase 8 — validation

### Step 37 — Check the work against the validation criteria [agent: test]

Run every command in section 6. Do not mark the work done until all pass.

---

## 6. Validation criteria

All of these must pass.

1. **LSP** — no errors or warnings on every changed file. Use the connected TypeScript LSP. After a `drone-core` change, run `pnpm -r run build` first, because dependent packages read `drone-core` from `dist/`.
2. **Build** — `pnpm -r run build` exits 0.
3. **Typecheck** — `pnpm typecheck` exits 0.
4. **Lint** — `pnpm run lint` exits 0. ESLint runs first, then Prettier. Prettier reformats files. Re-read every file before a later edit.
5. **Fast test suite** — `pnpm test` passes.
6. **UI test suite** — `pnpm --filter drone-coordinator-ui test` passes.
7. **Regression proof** — prove that the new tests fail before the change and pass after. Use file backups in `/tmp`. Do **not** use `git stash`. On this host, `git stash push` with a pathspec that does not match exits 0 and stashes nothing. A chained `stash pop` then grabs the wrong stash.
8. **Behaviour** — manual check, or covered by tests:
   - A `.macro` file added after startup becomes invokable after `/macro reload`.
   - A deleted `.macro` file's command stops working after `/macro reload`.
   - A macro named `/exit` is skipped, and a warning is logged.
   - A macro created in the coordinator UI appears on an agent after the next connect or session recycle.
   - The precedence ladder holds: a project macro wins over a user macro with the same command.
9. **No model exposure** — no prompt fragment mentions macros. The LLM tool list has no macro tool. Confirm with a search for `macro` in the prompt-fragment renderers.
10. **Reserved list in sync** — a test asserts that `RESERVED_MACRO_COMMANDS` equals `BUILT_IN_SLASH_COMMANDS.map(c => c.command)`.
11. **Docs** — ADR 284 exists. The index row is present. The swarm agent doc is updated. The wiki stub exists.
12. **Memory committed** — commit the project memory, the insights, and the new files on the feature branch, not on `main`.

## 7. Deferred — the model-awareness question

This plan does not make the model aware of macros. The follow-up question is: "does the LLM learn that macros exist, and can it invoke them?"

A note for this question is already in the project wiki, on the remote-spawn concept page. See `/home/unleet/Obsidian/drone-agent-project/concepts/swarm-remote-spawn-lifecycle.md`, section "Follow-ups". The remote-spawn overhaul is the likely first consumer: a caller drives a spawned agent with a structured instruction, and a macro is that shape.

That question is a trust-boundary change. A shared macro can drive an agent's slash commands and chat prompts. Any design must add a confirmation step, an allowlist of invokable macros, and an author-trust model. It needs its own ADR and its own plan.

## 8. Out of scope

- **Model-invocable macros.** Deferred (section 7).
- **Persona-owned macros.** A macro has no owner (D5).
- **Agent-authored macros.** Only the coordinator UI authors shared macros. The agent does not write a macro to the beacon.
- **A `/coordinator/macros` write proxy.** Not needed. The agent only reads. The beacon's `GET /macros` returns both scopes.
- **Live push of macro changes to a running agent.** Refresh is pull-only. It happens at connect, at reconnect, and at session recycle. This matches skills.
- **A macro-vs-other-plugin-command guard.** The guard covers built-in commands and already-registered commands. A macro may still shadow another plugin's command if the load order changes. This is a known limitation.
- **Repair of the `docs/adr/index.md` duplicates.** Tracked as project memory `followup-adr-index-duplicate-rows-and-missing-entries`.

## 9. Key file list

**drone-core**: `src/macro-types.ts` (new), `src/macro-parser.ts` (new), `src/provider-types.ts`, `src/capabilities.ts`, `src/domain-types.ts`, `src/plugin-system.ts`, `src/index.ts`.

**drone-agent**: `src/runtime/plugin-engine.ts`, `src/plugins/macros/types.ts`, `src/plugins/macros/provider.ts` (new), `src/plugins/macros/index.ts`, `src/plugins/macros/loader.ts`, `src/plugins/macros/parser.ts` (deleted), `src/plugins/swarm/context.ts`, `src/plugins/swarm/providers.ts`, `src/plugins/swarm/index.ts`, `src/plugins/swarm/connect.ts`.

**drone-beacon**: `src/db/init.ts`, `src/db/macros.ts` (new), `src/db/index.ts`, `src/routes/macros.ts` (new), `src/routes/index.ts`, `src/routes/context.ts`, `src/coordinator-client.ts`.

**drone-coordinator**: `src/db/init.ts`, `src/db/macros.ts` (new), `src/db/index.ts`, `src/routes/macros.ts` (new), `src/routes/index.ts`, `src/types.ts`.

**drone-coordinator-ui**: `src/lib/types.ts`, `src/pages/macros.tsx` (new), `src/pages/macro-editor.tsx` (new), `src/pages/macro-detail.tsx` (new), `src/App.tsx`.

**drone-swarm-common**: the shared macro-row validation helper (new).

**docs**: `docs/adr/284-swarm-shared-macros.md` (new), `docs/adr/index.md`, `docs/agents/swarm-plugin.md`.

**wiki**: `decisions/284-swarm-shared-macros.md` (new stub), `decisions/index.md`, `index.md`, `log.md`, `meta.json`.
