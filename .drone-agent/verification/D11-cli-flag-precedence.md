DEFECT: D11 / cli-flag-loses-to-config-file-in-drone-agent
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619
CLAIM: beacon keys resolve as `userSwarmConfig.beaconHost ?? config.beaconHost`, so the config file beats `--beacon-host`; contradicts cli.ts and the ADR.
SOURCE: wiki `cli-flag-loses-to-config-file-in-drone-agent` (2026-12-09)
CLAIM DATE: 2026-12-09
ANCHOR: drone-agent/src/plugins/swarm/index.ts:136-144 (symbol resolution in `swarmPlugin.register`)
INSTRUMENT: read swarm/index.ts:133-144; read cli.ts:13,238-239; read docs/adr/315-cli-over-config-beacon-precedence.md; rg -n beaconHost
READING: swarm/index.ts:136-137 `const beaconHost = config.beaconHost ?? userSwarmConfig.beaconHost ?? DEFAULT_BEACON_HOST;`. `config` is the CLI-provided SwarmConfig (index.tsx:146-151 passes `invocation.options.beaconHost`), `userSwarmConfig` is `registration.getConfig().swarm` (:133). The CLI value is tested FIRST, so the flag WINS. Same order for beaconPort (:138-139), beaconUseHttps (:140-141), beaconCertPath (:142-144). cli.ts:13 comment `Beacon host override (falls through to swarm config).` cli.ts:238-239 `else if (arg === '--beacon-host' && i + 1 < argv.length) { options.beaconHost = argv[++i]; }`. ADR 315 status "Implemented", D1: "Resolution is `config.<key> ?? userSwarmConfig.<key> ?? default` … The CLI value is checked first."
VERDICT: FIXED
EVIDENCE: drone-agent/src/plugins/swarm/index.ts:137 `config.beaconHost ?? userSwarmConfig.beaconHost ?? DEFAULT_BEACON_HOST;` (flag first). docs/adr/315-cli-over-config-beacon-precedence.md, **Status: Implemented**, D1 "The CLI flag wins." The pre-fix expression the wiki quotes (`userSwarmConfig.beaconHost ?? config.beaconHost`) is gone. Knock-on also landed: herdr/resume-argv.ts:49-62 emits `--beacon-host`, `--beacon-https`/`--no-beacon-https`, `--beacon-cert-path`.
FIX INPUTS: n/a — implemented. ADR 315 is the citation. The wiki page's "Status: still LIVE as of 2026-12-10" is stale; the fix (plan step 8) has since landed.
NOTES: The wiki claim was correct when written (2026-12-09) but is now superseded by ADR 315. The ADR is named for the fix and its body matches the code. `config.sessionId` ordering at :155 is `userSwarmConfig.sessionId ?? config.sessionId` — the opposite order — but that key is not in the D11 claim and the engine owns the session id (:150-154).
