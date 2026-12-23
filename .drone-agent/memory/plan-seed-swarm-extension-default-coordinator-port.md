---
key: plan-seed-swarm-extension-default-coordinator-port
tags:
  - plan-seed
  - networking
  - swarm
  - extensions
  - mcp-swarm
  - drone-swarm-project
  - beta
  - reopens-seed
created: 2026-12-11T20:20:56.272Z
updated: 2026-12-11T20:20:56.272Z
---

# Plan Seed: Swarm Extension Default Coordinator Port

## Status

SEED. Found during the bootstrap content-truth review (2026-12-11) but **not fixed there** — that plan was documentation-only, and changing these defaults is a behaviour change. Not ready for hand-off: one design decision, one deprecation question.

**Reopens `plan-seed-networking-edge-cases` item 6**, which records this as "confirmed as designed (do not change)". This seed is the reason to revisit that. Do not treat item 6's verdict as settled.

## The bug

Two swarm-extension packages default their coordinator URL to the coordinator's **loopback web port**:

| Package               | Default                 | Cite                                   |
| --------------------- | ----------------------- | -------------------------------------- |
| `mcp-swarm`           | `http://127.0.0.1:8080` | `mcp-swarm/src/index.ts:46`            |
| `drone-swarm-project` | `http://127.0.0.1:8080` | `drone-swarm-project/src/config.ts:52` |

Port 8080 is the coordinator's web port. It is bound to `127.0.0.1` (`DEFAULT_WEB_HOST`, `drone-coordinator/src/index.ts:88`) and a loopback caller bypasses auth (`isLocalRequest`, `drone-coordinator/src/web-auth.ts:100`). So the default works **only** when the extension and the coordinator are on the same host.

That is not an accident of history — ADR 257 designed the web port as the extension transport, and it was correct then. But ADR 258 closed the approval deadlock that made the primary port unusable, and ADR 317 gave extensions a client-certificate enrollment loop. Since then the **primary (swarm) port with mTLS + a pinned certificate + a pre-approval token** is the transport that works for a remote node, and both packages already implement it: both call `createExtensionNode`, and both accept `--pre-approval-token-path` and call `redeemPreApprovalToken` (`mcp-swarm/src/index.ts:133, 207-215`; `drone-swarm-project/src/index.ts:86, 144`).

So the packages **can** reach a remote coordinator, but their defaults point at the one port that cannot. A user who stands up a coordinator on another host and starts either package with no configuration gets a node that silently never connects.

## Why it matters more than a wrong default

This is the same defect class that cost a real gateway outage (the vault records `COORDINATOR_URL` left pointing at the web port instead of the primary/mTLS port). It also produced the documentation drift that the 2026-12-11 ingest had to work around: `modules/mcp-swarm.md`, `modules/drone-swarm-project.md`, and `modules/drone-gateway.md` all describe the web port as the transport, and those pages are _accurate about the defaults_ — which is exactly why the docs could not simply be corrected. The wiki ingest recorded this as deliberately not changed, with a follow-up pointing here.

## The good precedent already in the tree

`drone-gateway` has **no** coordinator URL default: `coordinatorUrl ?? ''` (`drone-gateway/src/config/load.ts:526`), and it errors when a surface needs the coordinator but none is configured. A user must therefore learn the address before the node silently idles. Whatever this seed decides, that is the shape to copy: **no default is better than a default that only works in one deployment shape.**

## Decisions needed before hand-off

### D1 — What should the default be?

- **(A) No default.** Require `MCP_SWARM_COORDINATOR_URL` / `DRONE_SWARM_PROJECT_COORDINATOR_URL` (or the config field), and fail loudly with a message that names both ports and which one to use. Matches the gateway.
- **(B) Default to the primary port.** `https://127.0.0.1:3456`. Keeps a zero-config same-host path and makes that path the secure one. But an HTTPS default demands a pinned certificate, so a fresh node with no trust file fails with "HTTPS peer requires a pinned certificate" (`drone-swarm-common/src/coordinator-fetch.ts:47-55`) — a worse first-run message than a connection refused.
- **(C) Keep the web-port default, document it.** Cheapest, and true today. Leaves the silent-failure trap in place.

**Recommendation: (A).** The failure mode in (B) is a confusing error for the most common first run. (C) keeps the trap. (A) fails immediately and says what to do.

### D2 — Is the web-port transport deprecated?

The web port still works and `drone-coordinator/src/index.ts:419-421` still mounts the reverse channel on both apps. Options: keep both transports indefinitely (two code paths, two trust models), or deprecate the loopback claimed-identity path with a warning now and remove it later. **Recommendation:** deprecate with a startup warning on a claim-path admission, and set a removal target. Do not remove it in this plan.

### D3 — Does a wrong-port default get a diagnostic?

Regardless of D1, a node that receives a connection refusal or a 404 on `/ws/beacon` from a port that looks like a coordinator should say "this looks like the web port; use the primary port" rather than reporting a transport error. **Recommendation:** yes — this is the cheap change that would have saved the gateway outage.

## Scope boundary

In scope: the two packages' default resolution and error messages, their READMEs, the three wiki module pages that describe the web port as the transport, and a regression test per package.

Not in scope: removing the web-port transport (D2 follow-up), the beacon's own coordinator-linking defaults, or the gateway (already has no default).

## Validation criteria (sketch)

1. With no coordinator URL set, each package fails with a message naming both ports and the token flag.
2. A same-host run with an explicit primary-port URL plus a pre-approval token connects.
3. A same-host run against an explicitly configured web-port URL still works, with the D2 deprecation warning.
4. The three wiki module pages describe the new default and the deprecation state.
5. Each new error path has a test that fails when reverted.

## Related

- `plan-seed-networking-edge-cases` — item 6 covers this topic and calls it "do not change"; this seed reopens it.
- ADR 257 — the web-port extension transport (the design this default came from).
- ADR 258 — pre-approval tokens, which removed the reason the primary port was unusable.
- ADR 317 — client-certificate enrollment, which made the primary port easy.
- ADR 320 — the content-truth gates; its wiki ingest recorded this follow-up rather than fixing it.
- `docs/agents/swarm-extensions.md` — the transport table and the pre-approval section.
