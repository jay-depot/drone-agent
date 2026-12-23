---
tags: [decision, adr, config, swarm]
related: [302-https-default-unification.md, 313-agent-beacon-tls-pinning.md]
---

# 315 — CLI-over-config precedence for the beacon keys

**Status**: Implemented

## Context

The swarm plugin resolved the beacon connection from two sources: the
CLI-provided `SwarmConfig` (`config`) and the config-file `swarm` block
(`userSwarmConfig`). The resolution was:

```ts
userSwarmConfig.beaconHost ?? config.beaconHost ?? DEFAULT_BEACON_HOST;
```

This makes the **config-file** value win over the CLI flag. That contradicts the
comment on `CliOptions.beaconHost` ("falls through to swarm config", i.e. the
flag wins) and contradicts the ADR 302 precedence rule ("default, then
environment, then CLI flag; the CLI flag wins"). A `--beacon-host` flag silently
lost to a `swarm.beaconHost` in `config.json`.

## Decision

**D1 — The CLI flag wins.** Resolution is `config.<key> ?? userSwarmConfig.<key>
?? default` for `beaconHost`, `beaconPort`, `beaconUseHttps`, and
`beaconCertPath`. The CLI value is checked first.

**D2 — The new keys follow the same rule.** `beaconUseHttps` and
`beaconCertPath` (added by ADR 313) use the same order.

**D3 — The resume command carries the flags.** The Herdr resume argv
(`buildResumeArgv`) emits `--beacon-host`, `--beacon-port`, `--beacon-https` /
`--no-beacon-https`, and `--beacon-cert-path` when the corresponding CLI value
was explicitly set, so a resumed HTTPS agent keeps its scheme and cert path.

## Consequences

- A `--beacon-host` flag wins over a `swarm.beaconHost` value in `config.json`.
- The comment on `CliOptions.beaconHost` and the ADR 302 precedence rule are now
  true in code.

## Related

- [302-https-default-unification](302-https-default-unification.md)
- [313-agent-beacon-tls-pinning](313-agent-beacon-tls-pinning.md)
