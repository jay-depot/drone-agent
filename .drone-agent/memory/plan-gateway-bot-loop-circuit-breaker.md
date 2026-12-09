---
key: plan-gateway-bot-loop-circuit-breaker
tags:
  - plan
  - drone-gateway
  - bug-007
  - loop-guard
  - circuit-breaker
  - multi-bot
created: 2026-12-09T23:18:40.968Z
updated: 2026-12-09T23:28:14.421Z
---

# PLAN — BUG-007: drone-gateway per-surface bot-loop circuit breaker

## 1. What and why

**What.** Add a per-surface consecutive-bot-turn circuit breaker to `drone-gateway`. It counts bot-to-bot messages in a conversation, drops the message that would exceed a budget `K`, and resets on a human message.

**Why.** The Matrix adapter drops only its own `userId` (`drone-gateway/src/adapters/matrix.ts:283` — `if (!sender || sender === this.config.userId) return;`). Bot A's post is normal inbound for adapter B. Two bots in one room can drive each other without end. ADR 250 shipped the `active`/`passive` modes that make multi-bot rooms possible. The breaker was designed 2026-10-15 but never built. Grep for `loopGuard|consecutiveBotTurn|circuitBreaker|maxConsecutiveBotTurns` in the repo returns ZERO matches, so the defect is live (verified 2026-12-09 on branch `rc/beta-1`).

**Already fixed — OUT OF SCOPE.** ADR 305 contains dispatch errors (BUG-001/G2). ADR 268 + 306 bound outbound size (BUG-002/G1). `allowedSenders` is already off by default. The breaker is the only missing piece.

## 2. Locked decisions (from user)

- D1: **Trip = drop before any turn.** The guard runs at the top of `handleMessage`, before the batch path. A dropped message makes no surface call and spends no tokens. Recovers on the next human message.
- D2: **Registry.** Derive bot ids from `config.serviceAdapters[].config.userId`, PLUS an optional `config.loopGuard.extraBotIds: string[]` (default `[]`) for cross-host peers.
- D3: **Default ON.** `loopGuard.enabled` defaults `true`. `maxConsecutiveBotTurns` defaults `4`. One adapter = one bot, so `(adapterId, conversationId)` is a per-bot-per-conversation key. A single-bot gateway cannot trip the breaker, because the adapter drops its own `userId`.
- D4: **K allowed, K+1 dropped.** Counter holds consecutive inbound bot messages. Drop when count > K. K=4 -> four bot turns pass, the fifth is dropped.
- D5: **Key `(adapterId, conversationId)`**, not room-scoped (a room-scoped key fails for a bot-only DM where each side computes a different `dm:<peer>` id).
- D6: **In-memory only.** No store, no migration. Restart clears the counter (accepted).
- D7: **Log only.** One `warn` line on the first trip. No notice posted (a notice is itself inbound stimulus).
- D8: **No new dependencies.**

## 3. Files

- `drone-gateway/src/types.ts` — add `LoopGuardConfig`; add `loopGuard?` to `GatewayConfig`.
- `drone-gateway/src/loop-guard.ts` — NEW. `LoopGuard` class + `DEFAULT_MAX_CONSECUTIVE_BOT_TURNS = 4`.
- `drone-gateway/src/config/load.ts` — add `parseLoopGuard`; set `loopGuard` on the built config.
- `drone-gateway/src/engine.ts` — build the guard; call it at the top of `handleMessage`; log the resolved config in `start()`.
- `drone-gateway/test/loop-guard.test.ts` — NEW unit tests.
- `drone-gateway/test/config-load.test.ts` — `parseLoopGuard` tests.
- `drone-gateway/test/engine.test.ts` — integration tests (drop, reset, extraBotIds).
- `docs/adr/309-gateway-bot-loop-circuit-breaker.md` — NEW ADR.
- `docs/adr/index.md` — one index row.
- `drone-gateway/CONTEXT.md` — the Loop Guard term; config block; allowedSenders note.
- `drone-gateway/README.md` — `loopGuard` in the config.json example.
- `.changeset/gateway-bot-loop-breaker.md` — NEW patch changeset.

## 4. Steps (dependency order 1->2->3->4->(5,6,7)->(8->9,10,11,12)->13)

Step 1 [coder]: types.ts — add

```ts
export interface LoopGuardConfig {
  /** Whether the breaker is armed. Default true. */
  enabled?: boolean;
  /** The consecutive-bot-turn budget (K). Default 4. */
  maxConsecutiveBotTurns?: number;
  /** Extra bot sender ids to treat as bots (cross-host peers). Default []. */
  extraBotIds?: string[];
}
```

and on `GatewayConfig` after `controlApi`:

```ts
  loopGuard?: LoopGuardConfig;
```

Step 2 [coder]: create `src/loop-guard.ts`:

```ts
import { logger } from './logger.js';

export const DEFAULT_MAX_CONSECUTIVE_BOT_TURNS = 4;
const KEY_SEPARATOR = '\u0000';

export interface LoopGuardOptions {
  enabled: boolean;
  maxConsecutiveBotTurns: number;
  botIds: ReadonlySet<string>;
}

export class LoopGuard {
  readonly enabled: boolean;
  readonly maxConsecutiveBotTurns: number;
  readonly botIds: ReadonlySet<string>;
  private readonly counts = new Map<string, number>();

  constructor(options: LoopGuardOptions) {
    this.enabled = options.enabled;
    this.maxConsecutiveBotTurns = options.maxConsecutiveBotTurns;
    this.botIds = options.botIds;
  }

  shouldDrop(
    adapterId: string,
    conversationId: string,
    senderId: string | undefined
  ): boolean {
    if (!this.enabled) return false;
    const key = `${adapterId}${KEY_SEPARATOR}${conversationId}`;
    if (senderId === undefined || !this.botIds.has(senderId)) {
      this.counts.delete(key);
      return false;
    }
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    if (next <= this.maxConsecutiveBotTurns) return false;
    if (next === this.maxConsecutiveBotTurns + 1) {
      logger.warn(
        {
          adapterId,
          conversationId,
          senderId,
          count: next,
          max: this.maxConsecutiveBotTurns,
        },
        'Bot-loop breaker tripped; dropping inbound bot message'
      );
    }
    return true;
  }
}
```

Step 3 [coder]: load.ts — import `LoopGuardConfig`; add `parseLoopGuard(raw, warn)` (mirror `parseControlApi`: absent -> undefined; non-object -> warn+undefined; `enabled` boolean; `maxConsecutiveBotTurns` positive integer; `extraBotIds` array of non-empty strings; each invalid field warned+dropped). Wire into the built config after `controlApi`: `loopGuard: parseLoopGuard(gatewayConfig.loopGuard, msg => logger.warn(`Config field ${msg}.`))`.

Step 4 [coder]: engine.ts — import `{ LoopGuard, DEFAULT_MAX_CONSECUTIVE_BOT_TURNS }`; add `private loopGuard: LoopGuard;`; in the constructor after `registerBuiltInSurfaces(...)` set `this.loopGuard = this.createLoopGuard();`; add:

```ts
  private createLoopGuard(): LoopGuard {
    const cfg = this.config.loopGuard;
    const botIds = new Set<string>();
    for (const adapter of this.config.serviceAdapters) {
      const userId = adapter.config.userId;
      if (typeof userId === 'string' && userId.trim() !== '') botIds.add(userId);
    }
    for (const id of cfg?.extraBotIds ?? []) botIds.add(id);
    return new LoopGuard({
      enabled: cfg?.enabled ?? true,
      maxConsecutiveBotTurns: cfg?.maxConsecutiveBotTurns ?? DEFAULT_MAX_CONSECUTIVE_BOT_TURNS,
      botIds,
    });
  }
```

In `start()` add a log line `'Loop guard configured'` with `{ enabled, maxConsecutiveBotTurns, botIds: [...this.loopGuard.botIds] }`. In `handleMessage`, make the guard the FIRST statement:

```ts
if (
  this.loopGuard.shouldDrop(msg.adapterId, msg.conversationId, msg.senderId)
) {
  return;
}
```

Step 5 [coder->tester]: `test/loop-guard.test.ts` (new). Cases: K allowed / (K+1)th dropped; human resets; unknown + missing sender never count; per-conversation key; per-adapter key; different bot id counts against same surface; disabled inert; logs exactly once on first trip (spy on logger.warn for text `breaker tripped`).

Step 6 [tester]: `test/config-load.test.ts` — absent -> undefined; valid block parsed; invalid `maxConsecutiveBotTurns: 0` dropped; non-array `extraBotIds` dropped; non-object `loopGuard` ignored (undefined).

Step 7 [tester]: `test/engine.test.ts` — a `describe('bot-loop breaker')`: adapter `matrix-1` with `config: { userId: '@botA:server' }`, conversation `dm:@me:server` with TWO surfaces (`swarm-console` + `persona-assignment`) to force the immediate path. Tests: 5 consecutive bot messages + 1 human => exactly 5 sends (the 5th bot msg dropped); 10 human messages => 10 sends (never dropped); `extraBotIds: ['@peer:other']` peer triggers the drop; `enabled: false` => 6 bot messages all dispatch.

Step 8 [coder]: ADR `docs/adr/309-gateway-bot-loop-circuit-breaker.md` — frontmatter tags `[decision, gateway, loop-guard, circuit-breaker, multi-bot, bug-fix]`; related `[250..., 305..., 306..., 268...]`; Context (matrix.ts drops only own userId; zero grep hits; ADR 250 modes; adjacent fixes already done); Decision D1-D9; Consequences (K+1 bound; wanted exchange still works; single-bot unchanged; not durable; wake/postMessage/injectMessage NOT gated; load.ts passes 750 lines); Related.

Step 9 [coder]: `docs/adr/index.md` — one dense one-paragraph row after the separator, above the 308 row.

Step 10 [coder]: `drone-gateway/CONTEXT.md` — add **Loop Guard** term after **Allowed Senders**; append an `allowedSenders` kill-switch sentence; add the `loopGuard?` block to the Config Layout.

Step 11 [coder]: `drone-gateway/README.md` — add the `loopGuard` block to the `config.json` jsonc example.

Step 12 [coder]: `.changeset/gateway-bot-loop-breaker.md` — `'drone-gateway': patch` + description.

Step 13 [reviewer]: run all validation. Then PROVE the tests discriminate (revert guard call -> engine drop test fails; revert `next > max` -> loop-guard boundary test fails; revert `extraBotIds` -> engine extraBotIds test fails; restore each). Then `pnpm -r run build`, `pnpm run lint`, re-read changed files, `pnpm typecheck`, `pnpm run test`.

## 5. Validation criteria (all must pass)

1. LSP clean for every changed/new file (run `pnpm -r run build` FIRST — dependents read dist/, not source).
2. `pnpm -r run build` passes, zero errors.
3. `pnpm run lint` passes, zero errors (runs eslint then prettier; prettier reformats, so re-read files before editing again).
4. `pnpm typecheck` passes (includes `tsc -p tsconfig.test.json`, the only gate that type-checks test files — ADR 299).
5. `pnpm run test` passes.
6. `pnpm --filter drone-gateway test` passes.
7. New tests exist and pass for: K/K+1 boundary, human reset, per-conversation key, per-adapter key, disabled, single-trip log, parseLoopGuard (valid/invalid/absent/non-object), engine drop, engine reset, extraBotIds peer, disabled engine.
8. Tests discriminate (step 13 revert-and-prove; a mock-satisfied assertion proves nothing).
9. K/K+1 boundary pinned by a test, not prose: K consecutive bot messages pass; the (K+1)th is dropped.
10. Docs consistent: ADR 309, index row, CONTEXT Loop Guard term + config block, README example.
11. Changeset exists, names drone-gateway as patch.
12. No dead code / unused symbols / stale imports.

## 6. Out of scope (do not build)

- G1 (size guard) / G2 (dispatch containment) — already in tree (ADR 268/306/305).
- Gating `wake` posts, internal `postMessage`, or `injectMessage`. Only inbound dispatch.
- A cross-process guard for bots not configured as adapters (`extraBotIds` is the config seam; full solution later).
- Persisting the counter across restart; a per-room budget override.
- Splitting `config/load.ts` (passes 750 lines; separate task).

## 7. Completion summary (2026-12-09)

**Status: DONE.** Commit `7eadd012` on branch `rc/beta-1`. All 13 steps executed; all validation criteria pass.

**Shipped (12 files, +647/-1):**
- `drone-gateway/src/types.ts` — `LoopGuardConfig` + `GatewayConfig.loopGuard`.
- `drone-gateway/src/loop-guard.ts` (NEW) — `LoopGuard` class + `DEFAULT_MAX_CONSECUTIVE_BOT_TURNS = 4`.
- `drone-gateway/src/config/load.ts` — `parseLoopGuard` + wiring (now 813 lines — past the 750 soft threshold; split still deferred).
- `drone-gateway/src/engine.ts` — `createLoopGuard()`, a `'Loop guard configured'` info line in `start()`, and the guard as the FIRST statement of `handleMessage` (above the batch path).
- Tests: `test/loop-guard.test.ts` (NEW, 11 cases), `parseLoopGuard` block in `test/config-load.test.ts` (8 cases), `describe('bot-loop breaker')` in `test/engine.test.ts` (4 cases).
- Docs: `docs/adr/309-gateway-bot-loop-circuit-breaker.md`, an index row above 308, a **Loop Guard** term + config block in `drone-gateway/CONTEXT.md`, a `loopGuard` example in `drone-gateway/README.md`, and `.changeset/gateway-bot-loop-breaker.md` (patch).

**Validation (all green):** `pnpm -r run build` 0 errors; `pnpm run lint` 0 errors; `pnpm typecheck` 0 errors (incl. `tsc -p tsconfig.test.json`); `pnpm --filter drone-gateway test` 732 passed; `pnpm run test` 5049 passed / 19 skipped. LSP clean.

**Revert-and-prove (all three discriminate):** reverting `next <= max` → 7 loop-guard tests fail; reverting the guard call in `handleMessage` → the engine drop test and the extraBotIds test fail; reverting the `extraBotIds` loop in `createLoopGuard` → the engine extraBotIds test fails. Each was restored from a `/tmp` backup and re-verified green.

**Deviation from plan:** none material. The plan's step-4 code sketch used `this.config.serviceAdapters[].config.userId`; implemented exactly. No design decision changed.

**Follow-up drift:** `drone-gateway/src/config/load.ts` now passes 750 lines (still a separate split task, per §6).