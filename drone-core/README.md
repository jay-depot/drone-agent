# drone-core

Shared types, contracts, config defaults, and token estimation used by every other drone package.

## Overview

`drone-core` is the foundation of the drone platform. It holds the type definitions and pure helpers that the other packages agree on: session and message types, configuration types and defaults, plugin-system contracts, provider and model configuration, persona and skill types, wiki types, and the tool registry. It has almost no runtime behaviour and only one external dependency.

Because every other package depends on these contracts, changes here ripple outward. Keep the surface stable and additive where you can.

## Install

```bash
npm install drone-core
```

## Exports

- `.` — the full public API (types, config schema, token estimation, and helpers).
- `./config-schema` — the configuration schema and parsing utilities.

## Dependencies

- **@sinclair/typebox** — schema definition and validation.

## License

MIT
