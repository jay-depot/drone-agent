# Troubleshooting

This page gives a method for diagnosing a problem, then a dated list of known
issues and their workarounds.

## How to diagnose a problem

Start by naming the shape of the failure. Most problems fall into one of three
shapes.

### A config that is not live

Symptom: you changed a config file and nothing changed.

A server reads its config file only when it starts with `--config-file <path>`.
The agent reads `.drone-agent/config.json`, not the server files, and only reads
each layer once at startup.

Check:

- Confirm the process was started with `--config-file` and the path you expect.
- Confirm the exact file path. The beacon and coordinator files are under
  `~/.drone-beacon/` and `~/.drone-coordinator/`.
- Print what the running process actually loaded: start it with `--debug config`
  and read the startup log.
- Restart the process. A config change does not apply to a running process.

### A transport error versus a credential error

Symptom: a call between two processes fails.

- A **transport error** means the connection never opened (wrong host, wrong
  port, wrong protocol, firewall, or the process is not running).
- A **credential error** means the connection opened and was refused (bad token,
  bad TLS fingerprint, or a beacon that is not approved).

Check:

- Is the target listening? Run `ss -tln` and look for the port.
- Is the address reachable? Run `curl` against the base URL. `curl` reports a
  connection failure for a transport error, and an HTTP status for a credential
  error.
- Read the log with `--debug` on the process that made the call.

### An HTTPS or port mismatch

Symptom: one process uses `https://` and the other listens on `http://`, or the
two use different ports.

Check:

- Confirm the protocol on both sides. The coordinator defaults to HTTPS, and the
  beacon dials the coordinator over HTTPS by default. A beacon that talks to a
  plain-HTTP coordinator needs `--no-coordinator-https`.
- Confirm the port on both sides. The coordinator listens on 3456, and the
  beacon dials 3456 by default. The beacon listens on 3457. The gateway also
  dials 3456, because it is an extension node on the swarm port. The web port,
  8080 by default, is for the coordinator web interface and for an extension on
  the coordinator host.
- Run `ss -tln` on the host to see which port is actually open, then run `curl`
  with the matching scheme.

## Known issues (as of 2026-12)

These are current bugs with workarounds. Each one has a symptom and a fix.

1. **The beacon stops on a musl system.**
   - Symptom: the beacon cannot start the embedding backend on Alpine or another
     musl system, and the startup log shows an ONNX or glibc error.
   - Workaround: set `embedding.enabled` to `false`, or switch the embedding
     backend to `ollama`.
2. **An unset environment variable at startup.**
   - Symptom: the agent stops with the message
     `references unset environment variable <NAME>` while it reads a config
     file.
   - Fix: a config value uses `${NAME}` but the variable is empty. Put
     `NAME=value` in the env file, `~/.drone-agent/env`, or export it in the
     shell that starts the agent. The first-run setup writes a cloud API key
     there for you.
