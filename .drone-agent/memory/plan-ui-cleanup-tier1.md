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
