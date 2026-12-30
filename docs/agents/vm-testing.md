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
| `run.pid`, `run.sock` | The running machine's pid and monitor socket.                   |

## The module layout

The scripts live in `scripts/vm/`.

| File         | Concern                                                               |
| ------------ | --------------------------------------------------------------------- |
| `config.mjs` | The constants, the user list, and the QEMU argument builder. Generic. |
| `path.mjs`   | Locate the QEMU binaries.                                             |
| `state.mjs`  | Read and write the run state.                                         |
| `keys.mjs`   | Make the per-user SSH keys.                                           |
| `seed.mjs`   | Write and serve the cloud-init seed. Debian-specific.                 |
| `bake.mjs`   | Build the base image. Debian-specific.                                |
| `up.mjs`     | Boot the machine.                                                     |
| `down.mjs`   | Stop the machine.                                                     |
| `reset.mjs`  | Rebuild the overlay and sync.                                         |
| `sync.mjs`   | Copy the source into `source@vm`.                                     |
| `ssh.mjs`    | Open a shell as a user.                                               |
| `vm.mjs`     | The command dispatcher.                                               |
| `qmp.mjs`    | Send one QMP command to QEMU.                                         |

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
