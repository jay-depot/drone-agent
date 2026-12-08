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

- Confirm the protocol on both sides. The coordinator defaults to HTTPS; the
  beacon defaults to HTTP.
- Confirm the port on both sides. The beacon's default coordinator port is not
  the coordinator's listening port (see the known issues).
- Run `ss -tln` on the host to see which port is actually open, then run `curl`
  with the matching scheme.

## Known issues (as of 2026-12)

These are current bugs with workarounds. Each one has a symptom and a fix.

1. **The coordinator uses HTTPS by default and the beacon does not.**
   - Symptom: the beacon cannot connect to a default coordinator, and the error
     looks like a TLS or connection failure.
   - Workaround: start the coordinator with `--no-https` for a local, trusted
     network, or start the beacon with `--coordinator-https`.

2. **The `useHttps` config key has no reader.**
   - Symptom: you set `useHttps` in a beacon or coordinator config file and the
     protocol does not change.
   - Workaround: set the protocol on the command line instead. Use `--https` or
     `--no-https` for the beacon's own server, and `--coordinator-https` on the
     beacon for its connection to the coordinator.

3. **The beacon default coordinator port is 3458 and the coordinator listens on 3456.**
   - Symptom: a beacon with `--coordinator-host` set and no coordinator port
     tries port 3458, and the coordinator is not there.
   - Workaround: pass `--coordinator-port 3456` on the beacon, or start the
     coordinator on 3458.
4. **The beacon stops on a musl system.**
   - Symptom: the beacon cannot start the embedding backend on Alpine or another
     musl system, and the startup log shows an ONNX or glibc error.
   - Workaround: set `embedding.enabled` to `false`, or switch the embedding
     backend to `ollama`.

_This list is dated. Delete it when the fixes land._
