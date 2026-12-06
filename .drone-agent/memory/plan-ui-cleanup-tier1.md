---
key: plan-ui-cleanup-tier1
tags:
  - plan
  - beta
  - ui
  - coordinator-ui
created: 2026-12-05T19:05:43.388Z
updated: 2026-12-06T06:27:34.489Z
---

# Plan: Coordinator UI Cleanup (Tier 1)

## Goal

Fix the visible defects and the packaging defects in `drone-coordinator-ui` before the beta. Do not do the refactors. Those go to the backlog.

## Why

The UI is complete. All 20 pages work. But it has defects a new user can see, and it has dead weight. This plan fixes only the beta blockers.

## Scope

Do these eight items. Do not merge the duplicate list pages. Do not extract hooks. Do not merge the skill editors. Those are Tier 2. See the backlog in the `roadmap` memory.

## Steps

### Step 1 — Fix the settings page status

Open `drone-coordinator-ui/src/pages/settings.tsx`. Line 63 shows the coordinator status as a hardcoded `"ok"`. Read the status from the health payload instead. The page already fetches the health payload. Use the `status` field from that payload.

Add a test for the settings page. No test exists for it today.

### Step 2 — Fix the favicon

Open `drone-coordinator-ui/index.html`. Line 5 links `/vite.svg`. No `public/` directory exists. The request returns 404. Do one of these:

- Add a favicon file and link it. Or
- Remove the link on line 5.

### Step 3 — Untrack the build output

The directory `drone-coordinator-ui/dist` is in the working tree. Remove it from version control. Add `dist/` to the UI package `.gitignore`, or confirm the root `.gitignore` covers it.

### Step 4 — Remove the unused dependencies

Remove these from `drone-coordinator-ui/package.json`:

- `lucide-react` — no import exists.
- `postcss` — no PostCSS pipeline exists. Tailwind v4 uses the Vite plugin.
- `autoprefixer` — same reason.
- `shadcn` — this is a generator CLI, not a runtime dependency.

Run `pnpm install` after the change. Confirm the build still passes.

### Step 5 — Remove one animation library

`drone-coordinator-ui/src/index.css` imports two animation libraries:

- `tw-animate-css` at line 2
- `tailwindcss-animate` at line 6

Keep one. Remove the other. Remove the matching dependency from `package.json`. Confirm the build and the animations still work.

### Step 6 — Delete the unused scroll-area component

Delete `drone-coordinator-ui/src/components/ui/scroll-area.tsx`. Nothing imports it.

### Step 7 — Delete the unused tabs component

Delete `drone-coordinator-ui/src/components/ui/tabs.tsx`. Nothing imports it.

### Step 8 — Fix the misnamed test

The file `drone-coordinator-ui/src/pages/trust.test.tsx` tests no page named "trust". It tests `beacon-detail` and `topology`. Those pages already have tests. Do one of these:

- Delete the file. Or
- Rename it and remove the duplicate coverage.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. `pnpm --filter drone-coordinator-ui run build` passes.
6. Start the UI. Open the settings page. The status shows the real value.
7. Start the UI. The browser console shows no 404 for the favicon.

## Order

- Step 1, Step 2, Step 8: no order constraint.
- Step 3: no order constraint.
- Step 4 and Step 5: do these together. Run `pnpm install` after each.
- Step 6 and Step 7: no order constraint.

## Risks

- Step 4 and Step 5 remove dependencies. A dependency may have a hidden use. Grep for each package name before you remove it.
- The `dist/` removal in Step 3 can break a running dev server. Stop the server first.

---

## Work Summary (completed 2026-12-06, commit 7cc3c629)

All eight steps done and validated. Branch: feat/ui-cleanup-tier1.

1. settings.tsx now reads `status` and `tlsFingerprint` from the `/health`
   payload instead of a hardcoded `"ok"`. The plan named only the `status`
   field, but the TLS row was ALSO wrong: it read `health.fingerprint` while
   the endpoint returns `tlsFingerprint`, and the "Web UI port" row read
   `health.webPort` which the endpoint never returns. Fixed both; removed the
   dead port row. Added settings.test.tsx (4 tests); the discriminating test
   feeds `status: 'degraded'`, so a re-introduced hardcoded value fails.
2. Favicon: used `src/assets/favicon.svg` (NOT `public/`) + link
   `href="/src/assets/favicon.svg"`. Reason: the coordinator serves only
   `/assets/*` plus the SPA fallback, so a `public/` root asset would 404 in
   production. Vite hashes it into `dist/assets/favicon-*.svg` and rewrites
   index.html. Verified in the built output and in a browser (200, svg).
3. `dist/` was already untracked and covered by the root `.gitignore` `dist/`
   rule — no change needed (confirmed with `git ls-files` / `git check-ignore`).
4. Removed `lucide-react`, `postcss`, `autoprefixer`. KEPT `shadcn`: it is
   load-bearing — `@import 'shadcn/tailwind.css'` supplies the
   `data-horizontal`/`data-vertical`/`data-active` custom variants that
   separator.tsx needs. Proven by deleting the import and rebuilding: the
   `[data-orientation=horizontal]` rules dropped from 10 to 0.
5. Removed the legacy `tailwindcss-animate` plugin and its `@plugin` line;
   kept the v4-native `tw-animate-css`. Both had emitted duplicate
   `.animate-in` rules. Animation utilities verified equivalent in the build.
6. Deleted `src/components/ui/scroll-area.tsx` (no importers).
7. Deleted `src/components/ui/tabs.tsx` (no importers).
8. `trust.test.tsx` was misnamed but its 5 tests were NOT duplicates — they
   covered the verification code, approve-by-ID, and the awaiting-confirmation
   CTA. Relocated them into `beacon-detail.test.tsx` (+2) and
   `topology.test.tsx` (+3), then deleted `trust.test.tsx`. Coverage retained.

Extra fix (not in the plan): added `/health` to the Vite dev proxy in
`vite.config.ts`. The settings page fetches `/health`, but the proxy only
forwarded `/api` and `/ws`, so in `pnpm dev` the request hit the SPA fallback
and returned HTML — validation 6 ("status shows the real value") could not pass
in the dev workflow without this.

Validation: LSP clean; `pnpm run lint` passes; `pnpm -r run build` passes;
`pnpm run test` 4914 passed / 19 skipped; `pnpm --filter drone-coordinator-ui
run build` passes. Manual in a real browser against the coordinator-served UI:
settings shows the real status; favicon 200 with zero console errors.

Tier 2 refactors (merge duplicate list pages, extract hooks, merge skill
editors) were explicitly out of scope and remain in the `roadmap` backlog.

---

key: plan-ui-cleanup-tier1
tags:

- plan
- beta
- ui
- coordinator-ui
  created: 2026-12-05T19:05:43.388Z
  updated: 2026-12-05T19:05:43.388Z

---

# Plan: Coordinator UI Cleanup (Tier 1)

## Goal

Fix the visible defects and the packaging defects in `drone-coordinator-ui` before the beta. Do not do the refactors. Those go to the backlog.

## Why

The UI is complete. All 20 pages work. But it has defects a new user can see, and it has dead weight. This plan fixes only the beta blockers.

## Scope

Do these eight items. Do not merge the duplicate list pages. Do not extract hooks. Do not merge the skill editors. Those are Tier 2. See the backlog in the `roadmap` memory.

## Steps

### Step 1 — Fix the settings page status

Open `drone-coordinator-ui/src/pages/settings.tsx`. Line 63 shows the coordinator status as a hardcoded `"ok"`. Read the status from the health payload instead. The page already fetches the health payload. Use the `status` field from that payload.

Add a test for the settings page. No test exists for it today.

### Step 2 — Fix the favicon

Open `drone-coordinator-ui/index.html`. Line 5 links `/vite.svg`. No `public/` directory exists. The request returns 404. Do one of these:

- Add a favicon file and link it. Or
- Remove the link on line 5.

### Step 3 — Untrack the build output

The directory `drone-coordinator-ui/dist` is in the working tree. Remove it from version control. Add `dist/` to the UI package `.gitignore`, or confirm the root `.gitignore` covers it.

### Step 4 — Remove the unused dependencies

Remove these from `drone-coordinator-ui/package.json`:

- `lucide-react` — no import exists.
- `postcss` — no PostCSS pipeline exists. Tailwind v4 uses the Vite plugin.
- `autoprefixer` — same reason.
- `shadcn` — this is a generator CLI, not a runtime dependency.

Run `pnpm install` after the change. Confirm the build still passes.

### Step 5 — Remove one animation library

`drone-coordinator-ui/src/index.css` imports two animation libraries:

- `tw-animate-css` at line 2
- `tailwindcss-animate` at line 6

Keep one. Remove the other. Remove the matching dependency from `package.json`. Confirm the build and the animations still work.

### Step 6 — Delete the unused scroll-area component

Delete `drone-coordinator-ui/src/components/ui/scroll-area.tsx`. Nothing imports it.

### Step 7 — Delete the unused tabs component

Delete `drone-coordinator-ui/src/components/ui/tabs.tsx`. Nothing imports it.

### Step 8 — Fix the misnamed test

The file `drone-coordinator-ui/src/pages/trust.test.tsx` tests no page named "trust". It tests `beacon-detail` and `topology`. Those pages already have tests. Do one of these:

- Delete the file. Or
- Rename it and remove the duplicate coverage.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. `pnpm --filter drone-coordinator-ui run build` passes.
6. Start the UI. Open the settings page. The status shows the real value.
7. Start the UI. The browser console shows no 404 for the favicon.

## Order

- Step 1, Step 2, Step 8: no order constraint.
- Step 3: no order constraint.
- Step 4 and Step 5: do these together. Run `pnpm install` after each.
- Step 6 and Step 7: no order constraint.

## Risks

- Step 4 and Step 5 remove dependencies. A dependency may have a hidden use. Grep for each package name before you remove it.
- The `dist/` removal in Step 3 can break a running dev server. Stop the server first.