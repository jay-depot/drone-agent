---
key: plan-seed-premount-checkin
tags:
  - plan-seed
  - beta
  - tools
  - personas
created: 2026-12-05T19:06:04.340Z
updated: 2026-12-08T22:49:36.805Z
---

# Plan Seed: Tool Pre-Mount Check-In

## Status

RESOLVED (2026-12-08). The policy is the new `defaultMounted` tool flag (ADR 301, plan `plan-ws7-https-defaults-and-premount`). `subagent__return` is the only default-mounted tool. The engine mounts it at start (`mountDefaultMountedTools`), it is always visible, and the persona sweep skips a `preventUnmount` tool. Kept while the beta milestone is open.

## Goal

Decide if some tools must be always available. This is roadmap item 5.8.

## Why

Every tool starts unmounted. Only the runtime meta-tools are auto-mounted:

- `runtime__list_tools`
- `runtime__mount_tool`
- `runtime__unmount_tool`

A persona can pre-mount tools with the `premountedTools` field. There is no global default pre-mount policy.

## What exists today

- The list and mount mechanism works (`drone-agent/src/plugins/persona/index.ts:77-148`).
- Personas opt in per persona with `premountedTools`.
- No global default policy exists.
- No check-in step exists anywhere.

## The question

Should some tools be always available? Candidates:

- `git__status`
- `git__diff`
- `file__read`

## Why this is a seed

The roadmap notes this item needs real-world observation. Do not decide the policy from first principles. Watch how the agent works. Then decide.

## Open questions

1. Which tools, if any, are always available?
2. Is the policy global, or per persona?
3. Does the check-in happen at install, at first run, or on demand?
4. Does a prompt fragment tell the agent about the policy?

## Related

- The `roadmap` memory, Workstream 7, item 3.
- Roadmap item 5.8.

---

key: plan-seed-premount-checkin
tags:

- plan-seed
- beta
- tools
- personas
  created: 2026-12-05T19:06:04.340Z
  updated: 2026-12-05T19:06:04.340Z

---

# Plan Seed: Tool Pre-Mount Check-In

## Status

SEED. Not ready for hand-off. Needs real-world observation first.

## Goal

Decide if some tools must be always available. This is roadmap item 5.8.

## Why

Every tool starts unmounted. Only the runtime meta-tools are auto-mounted:

- `runtime__list_tools`
- `runtime__mount_tool`
- `runtime__unmount_tool`

A persona can pre-mount tools with the `premountedTools` field. There is no global default pre-mount policy.

## What exists today

- The list and mount mechanism works (`drone-agent/src/plugins/persona/index.ts:77-148`).
- Personas opt in per persona with `premountedTools`.
- No global default policy exists.
- No check-in step exists anywhere.

## The question

Should some tools be always available? Candidates:

- `git__status`
- `git__diff`
- `file__read`

## Why this is a seed

The roadmap notes this item needs real-world observation. Do not decide the policy from first principles. Watch how the agent works. Then decide.

## Open questions

1. Which tools, if any, are always available?
2. Is the policy global, or per persona?
3. Does the check-in happen at install, at first run, or on demand?
4. Does a prompt fragment tell the agent about the policy?

## Related

- The `roadmap` memory, Workstream 7, item 3.
- Roadmap item 5.8.
