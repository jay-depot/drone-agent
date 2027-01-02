---
tags: [decision, vm, qemu, testing, setup, out-of-box, cloud-init, scripts, adr]
related:
  [
    decisions/298-beta-packaging-and-first-publish.md,
    decisions/299-cli-help-and-test-typecheck-gap.md,
    decisions/300-integration-test-readiness-gating.md,
    decisions/307-executable-resolution-standard-dirs.md,
    decisions/327-first-run-env-file.md,
    decisions/329-first-run-cloud-model-discovery-and-activation.md,
  ]
---

# 338 — A resettable VM for out-of-box setup testing

**Status**: Implemented

## Context

The 0.1.x line exists to test the first-install experience on a clean computer.
The project had no clean-machine test. The existing test infrastructure (the
Docker smoke and integration suites) does not help: a container has no init and
no per-user systemd, so it cannot reproduce the condition the setup process
depends on — a machine with no systemd user units.

The project runs the beacon and the coordinator as user-scoped systemd units
(`README.md`). The requirement "the initialized state has no systemd user units"
is therefore a real precondition, and it is untestable in a container.

A resettable virtual machine gives a reproducible clean machine. The operator
resets the machine after each test.

## Decision

**D1 — Substrate: rootless QEMU/KVM.** The machine is a real VM. `/dev/kvm` is
world-writable on the host, so `-enable-kvm` and QEMU slirp networking work as
the user without root. There is no libvirt and no daemon. The host needs one
operator install: `sudo pacman -S qemu-base`. A drone session cannot sudo on
this host, so the operator runs that command.

**D2 — Base image: Debian 13 (trixie) genericcloud, baked once.**
`pnpm vm:bake` builds `base.qcow2` from the pinned image URL and records its
sha256. Cloud-init creates the two users, installs Node.js 22, and sets the npm
user-scope prefix. Debian 13 has cloud-init, apt, and per-user systemd.

**D3 — Cloud-init delivery: NoCloud over HTTP, no seed ISO.** The host serves
the seed with a Node HTTP server. QEMU passes
`-smbios type=1,serial=ds=nocloud-net;s=http://10.0.2.2:<port>/`. The guest reads
the seed at `10.0.2.2` (the slirp host address). No `cloud-localds`,
`genisoimage`, or `xorriso` is needed, so the host needs only `qemu-base`.

**D4 — Reset: copy-on-write overlay.** `base.qcow2` is frozen. Each run uses
`overlay.qcow2` with `base.qcow2` as its backing file
(`qemu-img create -f qcow2 -F qcow2 -b base.qcow2 overlay.qcow2`).
`pnpm vm:reset` deletes and recreates the overlay from the base, so the whole
disk returns to the initialized state: the operating system, both home
directories, and any user units. The reset is instant and uses no extra disk
space at rest. `pnpm vm:down` stops the machine and keeps state. `pnpm vm:up`
starts an existing machine, or creates one from the base on the first run.

**D5 — Two users, two install paths.** `bare` has no source and tests the
published-registry install path (`npm i -g drone-agent@beta` or
`npx drone-agent@beta`). `source` has the current source copied in and tests the
build-from-source path; it is also the user who edits the setup code and runs it
again. Work on `source` may also test a registry install.

**D6 — Source isolation.** The source is copied into `~source/drone-agent` by
`rsync` over SSH, as the `source` user. `/home/source` is mode `0700` and is
owned by `source:source`, so `bare` cannot traverse it. There is no host mount
and no shared filesystem, so no channel to the source exists for `bare` to find.

**D7 — Node: Node.js 22 at system level, npm user-scope at `~/.local`.** The
workspace `engines` field is `>=22.0.0`, and the tested line is `22.x`. Node and
npm install at system level during the bake. The npm global prefix is `~/.local`,
so `npm i -g` writes to `~/.local/bin`, which is on Debian's default PATH and on
the standard-install-directory list of ADR
[307](307-executable-resolution-standard-dirs.md).

**D8 — Login: SSH over a slirp host-forward.** QEMU forwards a host port to
guest port 22. The operator logs in as either user:
`ssh -p 2222 bare@127.0.0.1` or `ssh -p 2222 source@127.0.0.1`. Each user has
one SSH key, generated at bake time and placed in `authorized_keys`.

**D9 — Initialized machine is minimal.** The machine has only the base OS,
OpenSSH, Node.js 22, the `bare` user, and the `source` user. It has no beacon,
no coordinator, no gateway, and no drone-agent, and no systemd user units.
Installing any of these would defeat the purpose of testing the setup process.

**D10 — sudo: passwordless for both users.** Both users are in the `sudo`
group, with a passwordless sudoers entry. This is realistic for a fresh machine,
and it lets a scripted setup step run a system-level command.

**D11 — Resources and network.** 2 vCPU, 4096 MB RAM, a 20 GB overlay disk, and
a headless console. (Amended from 2048 MB: a from-source `pnpm install` — the
native `node-pty` build and `onnxruntime-node` — is OOM-killed at 2048 MB.)
Networking is slirp user-mode with one host-forward for SSH. The machine reaches
the internet through the host with no host configuration.

## Implementation

- `scripts/vm/config.mjs` — the generic constants, the `USERS` list, and the
  QEMU argument builder `sshArgs`.
- `scripts/vm/path.mjs`, `state.mjs`, `keys.mjs`, `qmp.mjs`, `remote.mjs` —
  binary resolution, the run state, the key generation, the QMP client, and the
  shared SSH helpers.
- `scripts/vm/shutdown.mjs` — the shared ACPI, then SIGTERM, then SIGKILL stop
  path (`bake` and `down` both use it); `scripts/vm/verify.mjs` — the
  provisioning gate and its failure formatters.
- `scripts/vm/seed.mjs`, `bake.mjs` — the Debian and cloud-init specific layer,
  the boot-level module.
- `scripts/vm/up.mjs`, `down.mjs`, `reset.mjs`, `sync.mjs`, `ssh.mjs` — the
  lifecycle commands.
- `scripts/vm/vm.mjs` — the command dispatcher behind the six
  `pnpm vm:*` scripts.
- `scripts/vm/config.test.ts` and `scripts/vm/runner/vm.test.ts` — the pure unit
  tests and the live runner tests.
- `docs/agents/vm-testing.md` — the operator documentation.
- `vitest.config.ts` — the pure test joins the default suite; the runner tests
  join only when `RUN_VM_TESTS=1`.
- `tsconfig.test.json` — `allowJs: true` and the `scripts/vm` includes, so the
  test type-check covers the `.mjs` helpers and the tests that import them.
- `.gitignore` — `.drone-agent/vm/`, so no image is committed.

There are two levels. `config.mjs` is the generic clone level and holds no
distro knowledge. `seed.mjs` and `bake.mjs` are the boot level and hold all the
Debian and cloud-init knowledge. A second distro adds a second boot-level
module and does not change the clone level.

## Consequences

- The operator tests the setup process on a reproducible clean machine, and
  returns to the initialized state with one command.
- The source isolation property holds by directory permission, not by a mount,
  so the property is provable and the runner test proves it.
- `pnpm vm:bake` needs the network (the Debian image and the NodeSource setup
  script) and takes a few minutes. It is a one-time step.
- The reset is whole-disk. Work the operator wants to keep must be exported
  before `pnpm vm:reset`, or the operator uses `pnpm vm:down` instead.
- The runner tests need the base image and KVM, so they are excluded from CI and
  from the default `pnpm test`.

## As-built amendments (2026-12-30)

Four defects were found after the initial ship. The first three were exposed
by giving the commands specific failure reporting instead of a bare timeout
message; the fourth by holding `vm:sync` to the same standard.

1. **A re-bake corrupts every overlay from a previous bake.** `vm:bake` replaces
   `base.qcow2`, but an overlay's backing file is the base it was created from;
   booting an old overlay over the new base corrupts the rootfs by construction,
   and the guest panics at init (`Kernel panic - not syncing: Attempted to kill
init!`). What looks like "SSH did not come up" is a dead guest. Fix: `bake`
   refuses to run under a live VM and removes the stale overlay after a
   re-bake; the next `vm:up` creates a fresh one.
2. **The QMP client never completed its handshake.** QEMU's greeting is
   `{"QMP": {...}}` — the key is the literal string `QMP`; the client checked a
   `greeting` field that does not exist, so `qmp_capabilities` was never sent
   and **every** QMP command timed out (10 s) from the first ship: `down`'s ACPI
   powerdown always fell back to SIGTERM, and `bake`'s `quit` silently failed
   (leaving a stray QEMU holding the host port). Fix: check `message.QMP`; the
   timeout error names the socket path.
3. **Failures now report specifics.** `up` captures the guest serial console to
   `.drone-agent/vm/vm-console.log`, classifies how far the guest booted
   (`diagnose.mjs`: no-output / pre-kernel / kernel / userspace / multi-user /
   kernel-panic), verifies the slirp forward bound, and on failure prints a
   diagnostics block (stage, port probe, pid, last console lines,
   stage-specific next steps) and **leaves the VM running** for inspection.
   `up` is idempotent (a second run exits 0 when the machine is healthy). `down`
   escalates ACPI → SIGTERM → SIGKILL, reports each step, and warns that a
   forced stop can dirty the overlay. `ssh` pre-checks the VM state and maps
   exit 255 to its causes. The SSH wait is 120 s (`VM_SSH_TIMEOUT_MS`
   overrides).
4. **The bake sealed the base image before the guest finished provisioning.**
   `bake` waited for the guest's `DRONE_VM_BAKE_READY` final message and then
   issued QMP `quit` — which, once the greeting fix made it work, cut power
   instantly. The guest's last seconds of writes were still in its page cache:
   the provisioning runcmd's late items (the `~/.local` directories, the home
   ownership, the completion marker) and cloud-init's own completion record
   were lost, so both homes stayed `root:root` and `vm:sync` failed with
   `mkdir /home/source/drone-agent: Permission denied`. The earlier bakes had
   been kept intact _by the greeting bug_ — the broken `quit` left QEMU running
   long enough for the guest to flush. Fix: `bake` waits for cloud-init's
   completion record (`/var/lib/cloud/data/result.json`), runs a verification
   gate over SSH (`verify.mjs`: marker present, each home owned by its user,
   source home `0700`, both `.npmrc` files, Node 22), flushes the guest
   (`sync`), and powers it down through the clean ACPI path — and `sync`
   pre-flights the same gate so a bad base is named before rsync runs.

5. **Neither user had `~/.local/bin` on PATH.** `write_files` creates
   `/home/<user>/.npmrc` before the `users` module runs, so cloud-init
   pre-creates each home directory and the `users` module never copies
   `/etc/skel` into it. The omitted skeleton includes `~/.profile`, which on
   Debian is the file that prepends `~/.local/bin` to a login shell's PATH — so
   an `npm i -g` write landed in `~/.local/bin` (D7) but the shell could not
   find the binary. `bare` and `source` were both affected; the same mechanism
   as defect 9, one file over. Fix: the seed writes `/home/<user>/.profile`
   declaratively (a deliberate second use of the pattern defect 11 recommends),
   and the bake gate (`verify.mjs`) now probes for the profile file and for
   `~/.local/bin` on a login shell's PATH (`sudo -u <user> -H bash -lc
   'printenv PATH'`), evaluated in Node. The live runner suite gained a login
   PATH test per user.

## Considered and Rejected

- **Container (docker/podman/distrobox).** Rejected. No init and no per-user
  systemd, so the requirement "no systemd user units" is untestable.
- **Cloud-init seed ISO.** Rejected. It needs `cloud-localds` or `genisoimage`,
  an extra host package, for no gain over the SMBIOS `nocloud-net` path.
- **Debootstrap / mmdebstrap.** Rejected. It needs `mmdebstrap` and a
  hand-written partitioning and bootloader, for a higher chance of error.
- **libvirt + virt-install.** Rejected. More packages, a daemon, and rootful
  configuration, for a local test VM.
- **Mounting the source from the host (virtiofs/9p).** Rejected. A mount is a
  kernel object, not a directory permission. A copy into a `0700`,
  `source`-owned home directory is a cleaner proof of the D6 isolation property.

## Related

- [298-beta-packaging-and-first-publish](298-beta-packaging-and-first-publish.md)
  — the beta publish this VM serves to test.
- [327-first-run-env-file](327-first-run-env-file.md) and
  [329-first-run-cloud-model-discovery-and-activation](329-first-run-cloud-model-discovery-and-activation.md)
  — first-run behaviours the VM exercises.
- [307-executable-resolution-standard-dirs](307-executable-resolution-standard-dirs.md)
  — the standard-install-directory list that `~/.local/bin` joins.
- [299-cli-help-and-test-typecheck-gap](299-cli-help-and-test-typecheck-gap.md)
  — the `tsconfig.test.json` gate this change extends.
- [300-integration-test-readiness-gating](300-integration-test-readiness-gating.md)
  — the sibling test-infrastructure decision.
