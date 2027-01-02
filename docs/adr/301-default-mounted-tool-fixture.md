---
tags: [decision, adr, tools, personas, engine]
related: [262-always-visible-and-prevent-unmount.md]
---

# 301 — The `defaultMounted` tool fixture

**Status**: Implemented

## Context

Every tool starts unmounted (`ToolRegistry.add` sets `mounted: false`), and only
a mounted tool reaches the model: `getLlmTools()` calls `engine.listTools()`,
which calls `toolRegistry.listMounted()`. The engine mounts only the three
runtime meta-tools (`runtime__list_tools`, `runtime__mount_tool`,
`runtime__unmount_tool`) in `registerRuntimeMetaTools()`.

The subagent plugin registers its `return` tool in subagent mode, but no code
mounted it. A subagent therefore relied on the implicit-return safety net: the
model could not call `subagent__return` unless it first discovered the tool and
mounted it with `runtime__mount_tool`. A fixture the model always needs should
not depend on a discovery step.

The tool flags on `DroneToolDefinition` were `defaultHidden`, `alwaysVisible`,
and `preventUnmount`. There was no flag for "mount this at start".

## Decision

**D1 — A new `defaultMounted` flag.** `DroneToolDefinition` and
`DroneToolDescriptor` gain `defaultMounted?: boolean`. A `defaultMounted` tool is
mounted at engine start and is always visible to the model. It must not also set
`defaultHidden`; the type comment states the rule.

**D2 — The engine mounts it at start.** A new `mountDefaultMountedTools()` runs
directly after `registerRuntimeMetaTools()` in `initialize()`. It calls
`mountTracked` (not `toolRegistry.mount`) so the `everMountedTools` set stays
correct for the availability disclosure.

**D3 — A `defaultMounted` tool is always visible.** The persona filter
(`getFilteredTools`) keeps a tool when it is premounted, or `alwaysVisible` or
`defaultMounted`, or matches `allowedTools`. The clause order is locked: the
premount check stays first (ADR 262).

**D4 — The persona sweep skips a protected tool.** `applyToolPremount` unmounts
every mounted tool whose name does not start with `runtime__`. It now also skips
a tool with `preventUnmount`, so a persona activation no longer emits a
`refusing to unmount ... engine-owned tool` warning for a mounted fixture.

**D5 — `subagent__return` is the only default-mounted tool.** It gains
`defaultMounted: true` and `preventUnmount: true`. No other tool is
default-mounted at this time.

**D6 — The descriptor carries the flags.** `DroneToolDescriptor` gains both
`defaultMounted` and `preventUnmount`. All four construction sites copy them:
the three in `drone-core/src/tool-registry.ts` (`listAll`, `listMounted`,
`listUnmountedWithSchemas`) and the MCP server-summary site in
`drone-agent/src/plugins/mcp/index.ts`. The type system does not catch a missed
copy — `DroneToolDescriptor` is a separate type from `DroneToolDefinition`, so a
site that omits a field compiles and silently drops the flag (ADR 262).

## Consequences

- In subagent mode the model tool list contains `subagent__return` at start,
  with no `runtime__mount_tool` call.
- A `defaultMounted` tool survives a persona with an `allowedTools` list that
  does not match it, and the persona sweep leaves it mounted.
- The flag is off by default, so the change is inert for every existing tool
  except `subagent__return`.
- A new construction site for `DroneToolDescriptor` must copy `defaultMounted`
  and `preventUnmount`, as ADR 262 requires for `alwaysVisible` and
  `preventUnmount`.

## Related

- [262-always-visible-and-prevent-unmount](262-always-visible-and-prevent-unmount.md)
