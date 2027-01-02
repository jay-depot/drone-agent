---
key: diagnosis-vm-local-bin-not-on-path
tags:
  - drone-agent
  - vm
  - cloud-init
  - seed
  - path
  - diagnosis
  - 2027-01-02
created: 2027-01-02T06:27:01.614Z
updated: 2027-01-02T06:27:01.614Z
---

# VM: neither user has ~/.local/bin on PATH (fixed 2027-01-02)

Branch `rc/beta-1`. Follow-up to ADR 338 (`plan-vm-image-setup-testing-2026-12-29`).

## Symptom

On the resettable VM, `~/.local/bin` is not on the `source` user's login PATH.
Operator asked whether `bare` is also affected. It is.

## Root cause

`seed.mjs` `write_files` creates `/home/<user>/.npmrc` **before** cloud-init's
`users` module runs, so cloud-init pre-creates each home directory. The `users`
module then never copies `/etc/skel` into it, so `/home/<user>/.profile` is
absent. On Debian, `/etc/skel/.profile` is exactly the file that prepends
`~/.local/bin` (and `~/bin`) to a **login shell's** PATH. Result: `npm i -g`
(D7) writes to `~/.local/bin`, but the shell cannot find the binary. Both
`bare` and `source` affected. Same mechanism as ADR 338 as-built defect 9
(home pre-created, skeleton not applied) — one file over.

Note the probe runs as `source` over a `ssh ... <cmd>` (non-login) connection,
whose PATH comes from `/etc/login.defs` ENV_PATH and never had `.local/bin`.

## Fix

- `scripts/vm/seed.mjs`: added `HOME_PROFILE` and write `/home/<user>/.profile`
  declaratively via `write_files` for both users (mirrors Debian
  `/etc/skel/.profile`'s `~/.local/bin` block). Declarative directive, not a
  shell loop — see ADR 338 defect 11.
- `scripts/vm/verify.mjs`: probe gained `profile-bare/-source` (file exists) and
  `loginpath-bare/-source` (`sudo -u <user> -H bash -lc 'printenv PATH'`, raw
  output, evaluated in Node). `evaluateProvisioning` now requires the profile
  file and `~/.local/bin` on each user's login PATH.
- `scripts/vm/verify.test.ts`, `scripts/vm/runner/vm.test.ts`: unit tests for
  the new checks + two live login-PATH tests.
- ADR 338 gained as-built amendment 5; `docs/agents/vm-testing.md` updated.

## Verification

Re-baked; live check: both users' login PATH now begins with
`/home/<user>/.local/bin:`. Bake gate all-ok. Live runner suite 12/12. Static
gates: lint/build/typecheck 0, fast suite 446 files / 5661 passed.

## Detector note

`su -l <user> -c` cannot authenticate non-interactively (needs a tty/password)
-> empty output. Use `sudo -u <user> -H bash -lc '<cmd>'` (source has
passwordless sudo).

## Discriminator

If the `.profile` write is removed from `seed.mjs`, the bake gate fails
(`profile-*=0`, login PATH without `.local/bin`) and the live runner tests fail.
