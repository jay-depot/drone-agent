---
tags: [decision, adr, networking, tls, config]
related:
  [122-beacon-coordinator-tofu-pin.md, 175-beacon-websocket-local-only.md]
---

# 302 — The coordinator link scheme and port defaults

**Status**: Implemented

## Context

A default install did not connect. The coordinator served HTTPS on port 3456,
but the beacon dialled HTTP on port 3458. The beacon logged "Running in offline
mode" and no swarm resource appeared.

Three defects caused this:

1. **The scheme differed.** The coordinator defaulted to `useHttps: true`; the
   beacon defaulted its outbound `coordinatorUseHttps` to `false`
   (`process.env.COORDINATOR_HTTPS === 'true'` is false when the variable is
   unset). The beacon also had no `--no-coordinator-https` flag, so a user could
   not choose plain HTTP the other way.
2. **The port was wrong.** The beacon computed its default coordinator port as
   its own port plus one (`DEFAULT_PORT + 1`, i.e. 3458). The correct base is the
   coordinator's port, 3456.
3. **A dead config key.** `useHttps` was declared, allowlisted, and validated in
   the server config-file schema, and no code read it. A user who set it got a
   silent no-op.

The coordinator's `--no-https` disables mTLS: the middleware logs "Primary
coordinator port is running without HTTPS — mTLS is disabled and the API is
unauthenticated", and it lets every `/api` request through. Defaulting the
coordinator to HTTP would therefore drop authentication from the beacon-facing
API. The coordinator default stays on HTTPS.

## Decision

**D1 — One shared constant.** A new module
`drone-swarm-common/src/coordinator-defaults.ts` holds `DEFAULT_COORDINATOR_PORT`
(3456) and `DEFAULT_COORDINATOR_USE_HTTPS` (`true`). The coordinator (server)
and the beacon (client) both import it, so the two defaults cannot drift apart.

**D2 — The beacon default scheme is HTTPS.** `coordinatorUseHttps` defaults to
the shared constant. A new `--no-coordinator-https` flag turns it off. A small
`readBoolEnv` helper reads `COORDINATOR_HTTPS` with the constant as the fallback
and warns on an unparsable value.

**D3 — The beacon default coordinator port is 3456.** A beacon started with
`--coordinator-host` and no port uses the shared constant.

**D4 — The coordinator default scheme is unchanged.** It stays HTTPS, and no
environment variable is added for it. The `--https` and `--no-https` flags
remain.

**D5 — The dead config key is removed.** `useHttps` is deleted from the
`ServerConfigFile` type, the `ALLOWED_KEYS` set, and the validator. A config
file that contains it is now rejected with `unknown key "useHttps"`.

**D6 — Precedence for the coordinator link scheme.** Default, then environment,
then CLI flag. The CLI flag wins. There is no config-file layer for this key; a
key that nothing reads is a false statement.

**D7 — The beacon has no default `coordinatorHost`.** A beacon with no
coordinator is a valid setup. The beacon builds its coordinator client only when
a host is present.

## Consequences

- A default coordinator and a beacon with `--coordinator-host <host>` and no
  other flags connect over HTTPS on port 3456. The beacon registers and does not
  log "Running in offline mode".
- The beacon logs "Coordinator protocol: HTTPS" at startup (was HTTP).
- The coordinator keeps HTTPS and mTLS on its primary port.
- A user who wants plain HTTP starts the coordinator with `--no-https` and the
  beacon with `--no-coordinator-https`.
- The bootstrap knowledge base and playbooks were corrected: the three removed
  bugs are gone, and the pages state the new defaults.

## Related

- [122-beacon-coordinator-tofu-pin](122-beacon-coordinator-tofu-pin.md)
- [175-beacon-websocket-local-only](175-beacon-websocket-local-only.md)
