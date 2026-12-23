# drone-swarm-common

Shared utilities for the drone swarm packages (beacon and coordinator).

## Overview

`drone-swarm-common` holds the code that the `drone-beacon` and `drone-coordinator` both need: the server configuration file types and validation, wiki filesystem storage, the FTS5 keyword index and search helpers, TLS certificate handling, swarm identity lookup, the agent spawner, database helpers, and the coordinator fetch client. Splitting it out keeps the two servers from growing separate copies of the same rules.

## Install

```bash
npm install drone-swarm-common
```

## Exports

- `.` — the main entry, re-exporting the shared modules (config file, wiki storage, FTS, TLS, identity, database helpers, spawner, and related utilities).
- `./spawner` — the agent spawner.
- `./wiki-storage` — the wiki filesystem storage layer.
- `./tls` — TLS certificate management.

## Dependencies

- **drone-core** — shared core types.
- **drone-common** — dependency-free shared code.
- **pino** — logging.
- **ws** — WebSocket client used by the swarm servers.

## License

MIT
