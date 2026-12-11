---
tags:
  [adr, drone-agent, bootstrap, knowledge-base, playbooks, testing, gates, docs]
related:
  [
    294-bootstrap-kb-and-playbooks.md,
    257-extension-node-web-port-transport.md,
    258-pre-approval-tokens.md,
    302-https-default-unification.md,
    316-tls-pinning-via-ca.md,
  ]
---

# 320 — Bootstrap content truth: shipped knowledge is gated against the code

## Context

ADR [294](294-bootstrap-kb-and-playbooks.md) replaced the bootstrap workflows
with a shipped knowledge base: 9 reference items and 7 playbooks under
`drone-agent/src/plugins/bootstrap/content/`, read by the agent through
`bootstrap__list` and `bootstrap__read`. That content is the **only** copy of
the setup guidance a beta user ever reads, because the published tarball carries
no `docs/`.

Nothing checked the content against the code. It drifted, and the drift was not
cosmetic:

- Two items told the reader to run `drone-beacon
--confirm-coordinator-fingerprint`. No such flag parses, and the function
  behind it does not exist in any source file. The beacon's real trust path is a
  loopback certificate read or a `--pre-approval-token-path` redemption.
- Three items told the reader to connect an agent with `--swarm.beacon-url`.
  The CLI parses `--<plugin>.<flag>` into `pluginFlags` and the swarm plugin
  never reads it, so the flag was **silently ignored** and the default
  `localhost:3457` masked the failure.
- Four items told the reader to start the agent with `--plugin swarm` and
  nothing else. `swarm` declares a **non-optional** dependency on `persona`, so
  the engine throws at startup.
- The gateway playbook and `drone-gateway/README.md` both pointed `coordinatorUrl`
  at the loopback web port. The gateway is an extension node: it needs the
  primary port, a pinned certificate, and a pre-approval token.

The last one was the costly one. It is the same defect recorded in the vault as
a live gateway outage, where `COORDINATOR_URL` pointed at the web port instead
of the primary/mTLS port.

The gate ADR 294 D9 shipped — "extract every `<plugin>__<tool>` token and assert
the engine knows that tool" — could not catch any of this. It asserts
**registration**, not availability: the test enabled `file` and `cron` itself, so
a playbook that forgot to tell the reader to enable them stayed green. And it
only read tool tokens, so a wrong flag or a wrong port was invisible to it.

## Decisions

**D1 — The shipped content is gated, in two checks with different questions.**
`playbook-tools.test.ts` asks whether a tool is reachable in the session the
playbook describes. `content-truth.test.ts` asks whether a retired command has
come back. Two questions, two files; a single test answering both would blur
which one failed.

**D2 — Availability, not registration.** A playbook's tool token is checked
against the plugin that owns it: the plugin must be default-enabled, required,
the host plugin itself, or named with `--plugin <id>` in that playbook's own
body. The old check enabled the prerequisites itself, which made the assertion
vacuous.

**D3 — Retired commands are an explicit deny-list.** `content-truth.test.ts`
holds a `RETIRED` array of `{ pattern, reason }`. A removed flag or slash command
is added to it in the same change that removes it. This is the cheap, durable
part: the reason string tells a future reader what to use instead, so the gate
also serves as migration guidance.

**D4 — Assert at the size of the thing that can be wrong.** The plugin-requirement
check runs per **command block**, not per page. The first version scanned each
page as a whole, so `beacon.md` passed because `persona` appeared correctly in
step 6 while a broken `--plugin swarm` line elsewhere on the page was excused.
`helpers.ts` exports `commandBlocks()`, which splits a body at fenced code
blocks, list items, and blank lines.

**D5 — One shared parse of `--plugin`.** Both gates need to read
`--plugin <id>` out of prose, including comma-separated and repeated forms.
`helpers.ts` owns `namedPlugins()`, `isAlwaysAvailable()`, `readManifest()`,
`contentFileBody()`, and `itemsByKind()`. Two copies of that parse would drift
the way the content drifted.

**D6 — Prove a gate by injecting the failure it claims to catch.** A gate that
passes on a broken input proves nothing. Each check is verified by injecting the
break, observing the failure, and restoring: a retired flag appended to
`swarm.md`, `--plugin file` removed from `memory-ingest.md`, and `--plugin
persona` removed from one line of `beacon.md`. D4 exists because that third
injection is what exposed the toothless per-page version.

**D7 — The docs that describe the content are corrected in the same change.**
`docs/agents/bootstrap-plugin.md` now says 9 references. ADR 294 D3's "8
references" gains a note that it is a record of the decision and that
`content/manifest.json` is the source of truth for counts. A count stated in
prose is a claim that drifts.

**D8 — Extension transport is documented as the code has it.** The correction
that motivated this ADR also fixes the same stale claim in
`docs/agents/swarm-extensions.md`, `docs/agents/dynamic-plugin-enabling.md`, and
`mcp-swarm/README.md`: an extension connects to the coordinator's **primary
(swarm) port** with mTLS and a pre-approval token
([258](258-pre-approval-tokens.md), [316](316-tls-pinning-via-ca.md)), not the
loopback web port ([257](257-extension-node-web-port-transport.md), which
remains only as the older same-host transport).

## Consequences

- A playbook that omits a prerequisite, or names a retired flag, fails the
  build. The failure names the file and the token.
- The gates cover the 7 playbooks for tool availability and all 18 items for
  retired patterns. They do **not** verify ports, prose accuracy, or whether a
  described behaviour exists — those were caught by review, not by a test.
- When a flag is removed anywhere in the repo, add it to `RETIRED` in the same
  change. That list is the only place the content and the parser are kept
  honest.
- `helpers.ts` is a test-only module; nothing in `src/` imports it, so the gates
  add no runtime surface.
- Content edits are now cheap to verify but not free: adding an item still
  changes `manifest.json`, the `toHaveLength(18)` assertion in
  `content-manifest.test.ts`, and the count in `docs/agents/bootstrap-plugin.md`.
- Known residual: `knowledge/troubleshooting.md` carries a dated known-issues
  list, which must be re-read against the code when the networking fixes land
  (a named dependency ADR 294 already recorded).
