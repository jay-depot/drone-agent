---
tags:
  [
    decision,
    drone-agent,
    coordinator-ui,
    dependencies,
    favicon,
    tailwind,
    testing,
  ]
related:
  [
    186-coordinator-ui-pagination-and-search-fixes.md,
    204-coordinator-ui-error-display-sweep-and-ws-initial-fix.md,
    291-coordinator-ui-bundle.md,
    292-file-tool-result-rendering.md,
  ]
---

# 295 — Coordinator UI cleanup (Tier 1)

**Summary**

The pre-beta cleanup of the `drone-coordinator-ui` package. A status shown as a
hardcoded literal, a 404ing favicon, three unused dependencies, a duplicate
animation library, two unimported components, and a misnamed test file are
fixed or removed. No refactor: the Tier 2 refactors (merge the duplicate list
pages, extract a `useDeleteResource` hook, merge the two skill editors) stay in
the backlog.

**Status**: Implemented (branch `feat/ui-cleanup-tier1`, 2026-12-06)

## Context

The plan `plan-ui-cleanup-tier1` (roadmap Workstream 3) listed eight defects a
new user can see before the beta plus some dead weight. The plan text carried a
warning that a dependency can have a hidden use; two of the eight items turned
out to be that case and were resolved by investigation, not by the plan's
default action.

## Decisions

**D1 — The Settings status comes from the health payload.** `settings.tsx`
showed the coordinator status as a hardcoded `"ok"`. It now reads `status` and
`tlsFingerprint` from `GET /health` (the two values the endpoint returns). Two
sibling bugs were fixed with it: the TLS row read `health.fingerprint` while the
endpoint returns `tlsFingerprint`, and the "Web UI port" row read
`health.webPort`, a field the endpoint never returns — so that row was removed.
A new `settings.test.tsx` (4 tests) covers the page; the discriminating test
feeds a non-`ok` status, so a re-introduced hardcoded value fails.

**D2 — The favicon lives in `src/assets/`, not `public/`.** `index.html`
pointed at `/vite.svg`, which 404s. The favicon is added as
`src/assets/favicon.svg` and referenced as `/src/assets/favicon.svg`; Vite
hashes it into `dist/assets/favicon-*.svg` and rewrites the HTML reference. A
`public/` copy is **wrong** here: the coordinator serves only `/assets/*` plus
the SPA fallback, so a root-level `/favicon.svg` would fall through to
`index.html` in production.

**D3 — `/health` is added to the Vite dev proxy.** The Settings page fetches
`/health`, but the dev proxy (`vite.config.ts`) forwarded only `/api` and
`/ws`, so in `pnpm dev` the request hit the SPA fallback and returned HTML, and
`res.json()` threw. Production was already correct (`/health` is registered at
the root).

**D4 — Remove unused dependencies; keep `shadcn`.** `lucide-react`,
`postcss`, and `autoprefixer` are removed (no import; no PostCSS pipeline —
Tailwind v4 uses the Vite plugin). `shadcn` is **kept**: `@import
'shadcn/tailwind.css'` in `src/index.css` supplies the `data-horizontal` /
`data-vertical` / `data-active` custom variants (used by `separator.tsx` and the
deleted `tabs.tsx`) plus the `no-scrollbar` / `scroll-fade` / `shimmer`
utilities. Removing the import drops the `[data-orientation=horizontal]` rules
from the built CSS (measured: 10 → 0). The package is a CSS source, not only a
generator CLI.

**D5 — One animation library.** `tw-animate-css` (v4-native) is kept; the legacy
`tailwindcss-animate` plugin and its `@plugin` line are removed. Both had
emitted a duplicate `.animate-in` rule. The emitted animation utilities were
compared before and after; they are equivalent.

**D6 — Two dead components deleted.** `src/components/ui/scroll-area.tsx` and
`src/components/ui/tabs.tsx` have no importers.

**D7 — The misnamed test file is relocated, not deleted.** `src/pages/trust.test.tsx`
tested no page named "trust". Its five tests were **not** duplicates of the
`beacon-detail`/`topology` suites — they covered the bidirectional verification
code, approve-by-ID, and the awaiting-confirmation CTA — so they were relocated
into `beacon-detail.test.tsx` (+2) and `topology.test.tsx` (+3), and the file
was deleted.

## Consequences

- The Settings page shows the live coordinator status; the favicon resolves in
  both the dev server and the packaged coordinator.
- The UI dependency set is smaller and its CSS is no longer doubled.
- `shadcn` is load-bearing (a CSS source); it must stay in `package.json`.
- No production code path outside `drone-coordinator-ui` changes; the two
  relocated test files keep their coverage.

## Related

- [186-coordinator-ui-pagination-and-search-fixes](186-coordinator-ui-pagination-and-search-fixes.md) — the earlier coordinator-UI fix batch this follows
- [204-coordinator-ui-error-display-sweep-and-ws-initial-fix](204-coordinator-ui-error-display-sweep-and-ws-initial-fix.md) — the `ErrorBanner` the Settings page uses
- [291-coordinator-ui-bundle](291-coordinator-ui-bundle.md) — why the coordinator serves only `/assets/*` + the SPA fallback (the favicon constraint)
- [292-file-tool-result-rendering](292-file-tool-result-rendering.md) — the TUI-side rendering sibling of this UI cleanup
