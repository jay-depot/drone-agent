# VM Testing — The Out-of-Box Setup Test Machine

This document describes a resettable virtual machine. The machine gives a clean
install of drone-agent. The purpose is to test the setup process on a clean
computer.

The operator starts the machine and resets the machine with one command each.

## One-time setup

1. Install the QEMU binaries. This is one operator command. A drone session
   cannot run it because `sudo` is blocked for drone sessions on this host.

   ```
   sudo pacman -S qemu-base
   ```

2. Bake the base image. This downloads the Debian 13 cloud image, installs
   Node.js 22, and makes the two users. It takes a few minutes and needs the
   network.

   ```
   pnpm vm:bake
   ```

   A **re-bake** replaces the base image and removes the overlay left by the
   previous bake. An overlay's backing file is the base it was created from, so
   reusing an overlay across a re-bake corrupts the guest (it panics at init).
   The next `pnpm vm:up` creates a fresh overlay automatically.

   The bake waits for cloud-init to finish, verifies the initialized state over
   SSH (the completion marker, the home ownership, the npm user-scope files,
   each user's `~/.profile`, `~/.local/bin` on each user's login PATH, and
   Node 22), flushes the guest, and powers it down cleanly before it seals the
   image. A bake that fails any of those steps exits non-zero and names the
   missing piece, instead of sealing a half-provisioned base.

## The daily loop

| Command              | Effect                                                       |
| -------------------- | ------------------------------------------------------------ |
| `pnpm vm:up`         | Start the machine. Create it from the base on the first run. |
| `pnpm vm:ssh bare`   | Open a shell as the `bare` user.                             |
| `pnpm vm:ssh source` | Open a shell as the `source` user.                           |
| `pnpm vm:down`       | Stop the machine. Keep its state.                            |
| `pnpm vm:reset`      | Return the machine to the initialized state, then sync.      |
| `pnpm vm:sync`       | Copy the current source into `source@vm` without a reset.    |

The usual test is:

1. `pnpm vm:reset` — a clean machine with the current source.
2. `pnpm vm:ssh bare` — test the published-registry install path.
3. `pnpm vm:ssh source` — test the build-from-source path.

`pnpm vm:up` is safe to run twice. When the machine is already up and accepting
SSH, the second run prints the login lines and exits 0.

The SSH wait inside `pnpm vm:up` is 120 seconds. A cold first boot of a freshly
created overlay can outwait a shorter timeout on a busy host. Override it with
the `VM_SSH_TIMEOUT_MS` environment variable (tests use small values).

## The two users

| User     | Source code     | Install path to test                                                           |
| -------- | --------------- | ------------------------------------------------------------------------------ |
| `bare`   | none            | The published registry: `npm i -g drone-agent@beta` or `npx drone-agent@beta`. |
| `source` | `~/drone-agent` | Build from source: `corepack enable && pnpm install && pnpm build`.            |

Work on the `source` user may also test a registry install. No rule prevents it.

Each user has a password that is the same as its name. Each user has an SSH key
at `.drone-agent/vm/keys/<user>`. The `vm:ssh` command uses that key.

## The reset

`pnpm vm:reset` discards the whole disk and rebuilds it from the base image.
The operating system, both home directories, the npm prefix, and any systemd
user units are all removed. The result is the initialized state, plus a fresh
copy of the source.

`pnpm vm:down` is different. It stops the machine and keeps its state. Use it
when you want to keep the work in the machine.

## The source isolation rule

The `bare` user must not see the source code. The rule holds because:

- The source is copied into `~source/drone-agent` by `rsync` over SSH, as the
  `source` user.
- `/home/source` is mode `0700` and is owned by `source:source`. The `bare`
  user cannot traverse the directory, so it cannot read the source.
- There is no host mount and no shared filesystem. The source exists only inside
  the machine's disk image.

This rule covers the source inside the machine. It does not cover a case where
an agent that runs as `bare` finds the source through some other channel. That
case is out of scope, and it is probably the machine working correctly.

## Troubleshooting

When a command fails, it names the cause it observed. The guest serial console
is always at `.drone-agent/vm/vm-console.log` — read its last lines first.

| Symptom                                            | What it means                                                                                                                                                                                                                                     | What to do                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `up` prints a diagnostics block                    | The SSH wait timed out. The block names the boot stage reached, the forward-port state, the VM process id, and the last console lines.                                                                                                            | Wait ~30s and retry `pnpm vm:ssh bare`; the failed `up` **leaves the VM running**. `pnpm vm:down` stops it. |
| The diagnostics block says `kernel-panic`          | The guest kernel died (`Attempted to kill init!` is the classic signature). This is what a **stale overlay** looks like: the base was re-baked while an overlay from the previous bake survived, and its backing file was replaced underneath it. | Waiting will not help. `pnpm vm:down`, then `pnpm vm:reset`.                                                |
| `ssh` says `Connection reset`                      | The host forward is bound, but the guest sshd is not accepting yet (still booting).                                                                                                                                                               | Wait ~30s and retry.                                                                                        |
| `ssh` says `Connection refused`                    | Nothing is bound on the forward port; the slirp forward is gone.                                                                                                                                                                                  | `pnpm vm:down`, then `pnpm vm:up`.                                                                          |
| `up` says the port is still in use                 | A process other than the VM holds port 2222.                                                                                                                                                                                                      | Find it: `fuser -v 2222/tcp`.                                                                               |
| `up` says the forward did not bind                 | QEMU is running but its slirp forward never came up.                                                                                                                                                                                              | `pnpm vm:down`, then `pnpm vm:up`; if it repeats, check the console log.                                    |
| `down` says it used SIGTERM or SIGKILL             | The guest ignored the ACPI powerdown.                                                                                                                                                                                                             | The overlay may be dirty. Run `pnpm vm:reset` if the guest misbehaves.                                      |
| `down` says it could not reach the monitor         | The QEMU monitor socket is closed.                                                                                                                                                                                                                | `down` falls back to signals automatically.                                                                 |
| `sync` says the guest is not correctly provisioned | The base image was sealed before cloud-init finished, so there is nowhere to copy the source (the pre-flight probe names what is missing).                                                                                                        | `pnpm vm:bake` again; the bake now waits for cloud-init and verifies before it seals.                       |

The boot stages the diagnostics report, in order: `no-output` (the guest never
started), `pre-kernel` (firmware or GRUB only), `kernel` (no userspace yet),
`userspace` (systemd up, sshd not started), `multi-user` (sshd configured but
SSH still fails — the forward or the network path is the fault), and
`kernel-panic`.

## Where the artifacts live

All image files live under `.drone-agent/vm/`, which is git-ignored. No image is
committed to the repository.

| File                  | Purpose                                                         |
| --------------------- | --------------------------------------------------------------- |
| `base.qcow2`          | The frozen base image.                                          |
| `overlay.qcow2`       | The per-run copy-on-write overlay.                              |
| `base.json`           | The image URL, the sha256, the Node version, and the bake time. |
| `keys/<user>`         | The SSH key pair for each user.                                 |
| `seed/`               | The cloud-init seed files.                                      |
| `vm-console.log`      | The guest serial console of the running machine.                |
| `run.pid`, `run.sock` | The running machine's pid and monitor socket.                   |

## The module layout

The scripts live in `scripts/vm/`.

| File           | Concern                                                               |
| -------------- | --------------------------------------------------------------------- |
| `config.mjs`   | The constants, the user list, and the QEMU argument builder. Generic. |
| `path.mjs`     | Locate the QEMU binaries.                                             |
| `state.mjs`    | Read and write the run state.                                         |
| `keys.mjs`     | Make the per-user SSH keys.                                           |
| `seed.mjs`     | Write and serve the cloud-init seed. Debian-specific.                 |
| `bake.mjs`     | Build the base image. Debian-specific.                                |
| `up.mjs`       | Boot the machine.                                                     |
| `down.mjs`     | Stop the machine.                                                     |
| `reset.mjs`    | Rebuild the overlay and sync.                                         |
| `sync.mjs`     | Copy the source into `source@vm`.                                     |
| `ssh.mjs`      | Open a shell as a user.                                               |
| `diagnose.mjs` | Classify a failed boot from the console text and format the report.   |
| `verify.mjs`   | The bake verification gate and its failure formatters.                |
| `shutdown.mjs` | The shared ACPI, then SIGTERM, then SIGKILL stop path.                |
| `vm.mjs`       | The command dispatcher.                                               |
| `qmp.mjs`      | Send one QMP command to QEMU.                                         |

## The extension point

There are two levels.

- **The clone level is generic.** `config.mjs` holds only the constants and the
  QEMU arguments. It holds no distro knowledge.
- **The boot level is Debian-specific.** `seed.mjs` and `bake.mjs` hold the
  distro knowledge: the package names, the user list, and the Node install.

To change the users, edit the `USERS` list in `config.mjs`. To use a second
distro, add a second boot-level module. The clone level does not change.

## The tests

The pure tests run in the default suite:

```
pnpm test
```

The live tests need the base image and KVM. They boot the machine. Run them
with:

```
RUN_VM_TESTS=1 pnpm test
```

The live tests check the two Node installs, the empty user-unit list for each
user, the source isolation, and the npm user-scope prefix.
