---
tags: [decision, adr, testing, docker, ci]
related:
  [
    137-integration-test-isolation.md,
    159-test-runner-baked-provider-config.md,
  ]
---

# 300 — Integration tests gate on service readiness

**Status**: Implemented

## Context

The `integration-tests` CI job was intermittently red. It was a flake, not a
regression: the same commit `02384284` failed on one run and passed on a re-run,
and an earlier commit from a different session showed the identical split. Of
the last forty runs, thirty-four passed and every failure was a first attempt.

The swarm suites (`e2e-swarm`, `agent-beacon`, `spawn`, `inter-agent`,
`coordinator-sync`) call `waitForService(url, maxAttempts=30, intervalMs=1000)`
in `beforeAll` (about a thirty-second window), then `throw new Error("<X>
service not available")`. `docker/docker-compose.integration-test.yaml` declared
no `healthcheck:` on any service and gated the test-runner with a plain
`depends_on:`, which orders container *start* and never *readiness*. On a cold or
loaded runner a service — the beacon especially, with TLS generation, SQLite
init, and plugin load — could exceed the thirty-second window, `beforeAll`
threw, and the whole suite failed.

## Decision

**D1 — A healthcheck on every service.** Each of the five services declares a
`healthcheck:`, and every dependent waits on `condition: service_healthy`. A
dependent does not start until its dependencies report healthy.

**D2 — Probes use `node -e`.** No image ships `curl` (`node:22-alpine` has
`wget`; `node:22-slim` has neither), but every image has `node`. Each probe
fetches `<service>/health` with node's built-in `fetch`. The coordinator serves
**HTTPS** on its primary port with a self-signed certificate, so its probe uses
`require('https').request(url, { rejectUnauthorized: false })`. Its `/health`
route is exempt from the mTLS middleware.

**D3 — The results artifact is a bind mount.** The compose file replaces the
named volume `test-results:/results` with a bind mount `../test-results:/results`,
and the integration vitest config adds a `json` reporter that writes
`$INTEGRATION_RESULTS_DIR/integration-results.json` (default `./test-results`
locally). Before this, the workflow's `upload-artifact path: test-results/`
found nothing, because a named volume never appears on the runner.

## Consequences

- All services reach `healthy` before the test-runner starts; the race is
  closed. Verified locally: the gate order is `echo-llm Healthy` →
  `coordinator Waiting → Healthy` → `beacon Waiting → Healthy` → `dummy-agent
  Healthy`, then nine files pass (82 passed / 4 skipped) and the runner exits 0.
- The artifact now exists on the runner; the "No files were found" warning is
  gone (the integration job's annotation count is zero).
- The suites still `throw` from `beforeAll` when a service is unavailable. The
  healthchecks make that path unreachable, but a future readiness gap would
  still fail a whole file rather than skip. Converting it to a readiness-probe
  `describe.skipIf` is a possible later refinement.

## Related

- [137-integration-test-isolation](137-integration-test-isolation.md)
- [159-test-runner-baked-provider-config](159-test-runner-baked-provider-config.md)
