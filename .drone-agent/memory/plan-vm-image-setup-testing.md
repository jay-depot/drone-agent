---
key: plan-vm-image-setup-testing
tags:
  - plan
  - vm
  - qemu
  - testing
  - setup
  - out-of-box
  - bake
created: 2026-12-29T20:57:02.852Z
updated: 2026-12-30T16:04:39.778Z
---

# Plan: A Resettable VM for Out-of-Box Setup Testing

## Goal

Build a disposable virtual machine. The machine gives a clean install of drone-agent for testing the setup process. The operator can start the machine and reset the machine with one `pnpm run` command each.

This plan records every decision. A different agent can execute it without this conversation.

## Why

The 0.1.x line exists to test the first-install experience (the "out-of-box" experience) on a clean computer. Today the project has no clean-machine test. A resettable VM gives a reproducible clean machine. The operator resets the machine after each test.

## Decisions

These decisions are locked.

- **D1 — Substrate: rootless QEMU/KVM.** The project runs the beacon and the coordinator as user-scoped systemd units (`README.md` line 68 recommends this). A container has no init and no per-user systemd, so a container cannot test the requirement "no systemd user units in the initialized state". Therefore the machine is a real VM. `/dev/kvm` is world-writable on the host, so `-enable-kvm` and QEMU slirp networking work as the `unleet` user without root. There is no libvirt and no daemon. The host needs one operator install: `sudo pacman -S qemu-base` (11.1.2-1 is in `extra`). A drone session cannot sudo on this host, so the operator runs this command.
- **D2 — Base image: Debian 13 (trixie) genericcloud, baked once.** Build `base.qcow2` one time with cloud-init: create the two users, install OpenSSH, install Node.js 22, and set the npm user-scope prefix. `vm:bake` is the one-time, reproducible build. It downloads the image from a pinned URL and checks its sha256. Debian 13 matches the operator's Pi fleet and has cloud-init, apt, and per-user systemd.
- **D3 — Cloud-init delivery: NoCloud over HTTP, no seed ISO.** The host serves the seed with a small Node command. QEMU passes `-smbios type=1,serial=ds=nocloud-net;s=http://10.0.2.2:<PORT>/`. The guest reads the seed at `10.0.2.2` (the slirp host address). No `cloud-localds`, `genisoimage`, or `xorriso` is needed. Therefore the host needs only `qemu-base`.
- **D4 — Reset: copy-on-write overlay.** `base.qcow2` is frozen. Each run uses `overlay.qcow2` with `base.qcow2` as its backing file (`qemu-img create -f qcow2 -F qcow2 -b base.qcow2 overlay.qcow2`). `vm:reset` deletes and recreates the overlay from the base. This changes the whole disk back to the initialized state: the operating system, all user data, and both home directories. The reset is instant and uses no extra disk space at rest. `vm:down` stops the VM and keeps state. `vm:up` starts an existing VM, or creates one from the base on the first run.
- **D5 — Two users, two install paths.**
  - `bare` is a clean user. It has no copy of the source. It tests the published-registry install path (`npm i -g drone-agent@beta` or `npx drone-agent@beta`).
  - `source` is a clean user. It has the current source copied in. It tests the build-from-source path. It is also the user who edits the setup code and runs it again.
  - Work on the `source` user may also test a registry install. No special rule is needed to prevent or to allow this.
- **D6 — Source isolation.** The source is copied into `~source/drone-agent` by rsync over SSH, as the `source` user. `/home/source` is mode `0700` and owned by `source:source`. Therefore `bare` cannot traverse `/home/source` and cannot read the source. There is no host mount and no shared filesystem, so no channel to the source exists for `bare` to find.
- **D7 — Node: Node.js 22 at system level, npm user-scope at `~/.local`.** The workspace `engines` field is `>=22.0.0`. The tested line is `22.x`. Node and npm install at system level during the bake. The npm global prefix is `~/.local`, so `npm i -g` writes binaries to `~/.local/bin`. This directory is on Debian's default PATH for a normal user. `~/.local/bin` is also on the standard-install-directory list in ADR 307, so the binaries resolve even under a minimal cron PATH.
- **D8 — Login: SSH over a slirp host-forward.** QEMU forwards a host port to guest port 22 (`-nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22`). The operator logs in as either user: `ssh -p 2222 bare@127.0.0.1` or `ssh -p 2222 source@127.0.0.1`. Each user has one SSH key in its `authorized_keys`.
- **D9 — Initialized VM is minimal.** The VM has only: the base OS, OpenSSH, Node.js 22, the `bare` user, and the `source` user. It has no beacon, no coordinator, no gateway, and no drone-agent. It has no systemd user units. Installing any of these would defeat the purpose of testing the setup process.
- **D10 — sudo: passwordless for both users.** The `bare` and `source` users are members of the `sudo` group. The sudoers entry is passwordless. This is realistic for a fresh machine, and it lets a scripted setup step run a system-level command.
- **D11 — Resources and network.** 2 vCPU, 2048 MB RAM, 20 GB overlay disk, headless. Networking is slirp user-mode with one host-forward for SSH. The VM reaches the internet through the host with no host configuration.

## Fixed inputs

These values are inputs to the build. Do not change them without the operator.

- **Node version to install:** the current Node.js 22 Active LTS `-current` version, read from `https://nodejs.org/dist/index.json` at bake time (filter `v22.` and `lts`). Pin the exact version in the bake source for reproducibility.
- **Debian 13 image URL:** `https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2`. The loader reads and records the sha256 of the downloaded file at bake time (the path is a moving `latest`), then writes the recorded checksum to `base.json`. A later run with the same recorded checksum is reproducible.
- **SSH host port:** `2222`. **SSH user ports:** one, shared (2222).
- **VM directory:** `.drone-agent/vm/` (git-ignored).
- **VM names:** `base.qcow2`, `overlay.qcow2`, `base.json`, `keys/`, `run.pid`, `run.sock`, `seed/`, `user-data`, `meta-data`.
- **Node user-scope prefix:** `~/.local` for each user. This line is added to each user's `~/.profile` if it is absent: `export PATH="$HOME/.local/bin:$PATH"`. (The `~/.profile` addition is a belt-and-suspenders step; `~/.local/bin` is already on PATH.)

## Artifact Tree

Add these files. All paths are relative to the repository root.

```
.gitignore                      (ADD lines: .drone-agent/vm/)
package.json                    (ADD 6 scripts)
AGENTS.md                       (ADD rows to the "Development Commands" table)
docs/agents/vm-testing.md       (NEW: user documentation)
docs/adr/338-resettable-vm-for-out-of-box-testing.md   (NEW ADR)
docs/adr/index.md               (ADD one row for ADR 338)
vitest.config.ts                (ADD the runner test to the include list)
scripts/vm/
  README.md                     (NEW: short; points to docs/agents/vm-testing.md)
  config.mjs                    (NEW: pure constants + small pure helpers)
  config.test.ts                (NEW: unit tests for config.mjs)
  path.mjs                      (NEW: locate the qemu binaries)
  state.mjs                     (NEW: read/write .drone-agent/vm/base.json)
  seed.mjs                      (NEW: write the cloud-init seed files + tiny HTTP server)
  bake.mjs                      (NEW: build base.qcow2)
  up.mjs                        (NEW: boot an existing VM; create the overlay on first run)
  down.mjs                      (NEW: stop the VM)
  reset.mjs                     (NEW: recreate the overlay + call sync)
  sync.mjs                      (NEW: rsync the source into source@vm)
  ssh.mjs                       (NEW: open an SSH session in a TTY)
  vm.mjs                        (NEW: the CLI entrypoint; parses argv[2])
  ssh-keygen.pub                (DO NOT COMMIT; generated into .drone-agent/vm/keys/)
```

Do not commit any image. `base.qcow2`, `overlay.qcow2`, `keys/`, and `run.*` all live under `.drone-agent/vm/`, which is git-ignored.

## The Two Levels

The clone level is generic. The boot level is specifically Debian. Keep the concern at the boot level.

- **`config.mjs` — generic.** Holds only: `vmDir()`, the QEMU binary names, the port, the resource numbers, and pure helpers (`qemuSystemArgs`). This file has no Debian knowledge and no cloud-init knowledge.
- **`seed.mjs` and `bake.mjs` — Debian + cloud-init specific.** These two files hold all distro knowledge: the user list, the Node install, `apt-get`, and the cloud-init documents. The plan marks the exact lines a different distro would change.

This separation is the extension point. This plan builds one distro. A second distro adds a second boot-level module and no change to the clone level.

## Steps

Steps 1–3 have no code dependencies. Later steps depend on the earlier ones as marked.

### Step 1 — Add the VM directory to `.gitignore` (agent: code)

Add one line to `.gitignore`, in the existing list:

```
.drone-agent/vm/
```

Verification: `git check-ignore .drone-agent/vm/base.qcow2` prints the path.

### Step 2 — Add the `pnpm run` scripts (agent: code; depends on Step 1)

Add these scripts to the `scripts` object in the root `package.json`:

```json
"vm:bake":  "node scripts/vm/vm.mjs bake",
"vm:up":    "node scripts/vm/vm.mjs up",
"vm:down":  "node scripts/vm/vm.mjs down",
"vm:reset": "node scripts/vm/vm.mjs reset",
"vm:sync":  "node scripts/vm/vm.mjs sync",
"vm:ssh":   "node scripts/vm/vm.mjs ssh"
```

`vm:ssh` runs a command in a pseudo-terminal, so the scripts use the `node` form, not a bare form.

### Step 3 — Document the commands (agent: code; depends on Step 2)

Add these rows to the "Development Commands" table in `AGENTS.md`:

```
| `pnpm vm:bake`    | Build the base VM image (once, reproducible)   |
| `pnpm vm:up`      | Start the VM (create from the base on first run) |
| `pnpm vm:down`    | Stop the VM (keep state)                        |
| `pnpm vm:reset`   | Reset the VM to the initialized state           |
| `pnpm vm:sync`    | Copy the current source into `source@vm`        |
| `pnpm vm:ssh`     | Open an SSH session into the VM                 |
```

### Step 4 — Write `scripts/vm/path.mjs` (agent: code)

Locate the qemu binaries. `qemu-system-x86_64` and `qemu-img` install to `/usr/bin` from `qemu-base`. Resolve in this order: `$PATH`, then `/usr/bin`, then throw.

```js
import { accessSync, constants } from 'node:fs';
import path from 'node:path';

const CANDIDATE_DIRS = [process.env.PATH ?? '', '/usr/bin', '/usr/local/bin']
  .flatMap(p => p.split(path.delimiter))
  .filter(Boolean);

export function resolveQemuBinary(name) {
  for (const dir of CANDIDATE_DIRS) {
    const full = path.join(dir, name);
    try {
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // try the next directory
    }
  }
  throw new Error(
    `Cannot find ${name}. Install it with: sudo pacman -S qemu-base`
  );
}
```

Note: `dirname(process.execPath)` resolves `node`, not `qemu`. Do not add it to this list.

### Step 5 — Write `scripts/vm/config.mjs` (agent: code)

Pure constants and one pure arg builder. No clone (no disk, no network, no ssh).

```js
import os from 'node:os';
import path from 'node:path';

export const VM_DIR = path.join('.drone-agent', 'vm');
export const BASE_IMG = 'base.qcow2';
export const OVERLAY_IMG = 'overlay.qcow2';
export const BASE_META = 'base.json';
export const KEYS_DIR = 'keys';
export const RUN_PID = 'run.pid';
export const RUN_SOCK = 'run.sock';
export const SEED_DIR = 'seed';

export const SSH_HOST_PORT = 2222;
export const SSH_GUEST_PORT = 22;

export const CPUS = 2;
export const MEMORY_MB = 2048;

// Change this list to rebuild the VM with different users. Each entry must be
// a boot-level concern only (this file never applies them).
export const USERS = [
  { name: 'bare', password: 'bare', sudo: true },
  { name: 'source', password: 'source', sudo: true },
];

export function vmPath(name) {
  return path.resolve(process.cwd(), VM_DIR, name);
}

export function sshArgs(binary, qemuImg, opts) {
  const qmp = `qmp:unix:${opts.sock},server=on,wait=off`;
  return [
    '-enable-kvm',
    '-cpu',
    'host',
    '-m',
    String(opts.memoryMb),
    '-smp',
    String(opts.cpus),
    '-nographic',
    '-nodefaults',
    '-monitor',
    qmp,
    '-serial',
    'null',
    '-nic',
    `user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${opts.hostPort}-:${opts.guestPort}`,
    '-drive',
    `file=${opts.disk},if=virtio,format=qcow2`,
    '-pidfile',
    opts.pidfile,
  ];
}
```

`sshArgs` takes the binary, `qemuImg`, and one options object. It returns the full SSHD argv. Put the `bake`-vs-`up` differences in the options object.

### Step 6 — Write `scripts/vm/seed.mjs` (agent: code)

This file is Debian + cloud-init specific. It writes the cloud-init documents and serves them.

Write `seed/user-data` and `seed/meta-data` under `.drone-agent/vm/`. Serve the directory with a built-in HTTP server on `127.0.0.1` at an ephemeral port. Write the `user-data` content:

```yaml
#cloud-config
ssh_pwauth: true
users:
  - name: bare
    groups: [sudo]
    shell: /bin/bash
    lock_passwd: false
    passwd: "$6$<hash-of-'bare'>"
  - name: source
    groups: [sudo]
    shell: /bin/bash
    lock_passwd: false
    passwd: "$6$<hash-of-'source'>"
chpasswd:
  expire: false
runcmd:
  - mkdir -p /etc/sudoers.d
  - echo 'bare ALL=(ALL) NOPASSWD:ALL'  > /etc/sudoers.d/99-vm
  - echo 'source ALL=(ALL) NOPASSWD:ALL' >> /etc/sudoers.d/99-vm
  - chmod 0440 /etc/sudoers.d/99-vm
  - install -d -m 0700 -o source -g source /home/source
  - curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  - apt-get install -y nodejs open-ssh-server rsync
  - |
    for u in bare source; do
      sudo -u "$u" bash -lc 'npm config set prefix "$HOME/.local" --location=user'
    done
  - |
    for u in bare source; do
      line='export PATH="$HOME/.local/bin:$PATH"'
      grep -qxF "$line" "/home/$u/.profile" || echo "$line" >> "/home/$u/.profile"
    done
final_message: 'DRONE_VM_BAKE_READY'
```

Notes for the executor:

- `lock_passwd: false` plus a `passwd` hash sets the password. Generate each hash with `openssl passwd -6 <password>` at bake time, or with Node's `crypto` (PBKDF2) is not available for crypt; use `openssl passwd -6`.
- The package name for the SSH server is `openssh-server`. Correct the line if a different distro is used.
- Cloud-init runs `runcmd` once, on first boot. After it finishes, cloud-init does not run again. The hash of the seed URL does not include the seed content, so a seed change does not re-run cloud-init on a frozen image. This is the reason the seed is a bake-time concern.
- The `source` home directory is `0700` because of D6.

Write the `meta-data` content:

```yaml
instance-id: drone-vm-bake
local-hostname: drone-vm
```

### Step 7 — Write `scripts/vm/bake.mjs` (agent: code; depends on Steps 4–6)

Build `base.qcow2`.

1. Call `seed.mjs` to write and serve the seed. Record the port.
2. Download the Debian 13 genericcloud image to a temporary file (from the pinned URL in "Fixed inputs").
3. Record the sha256 of the image. If `.drone-agent/vm/base.json` exists and holds a checksum, check the downloaded image against it. If the checksum is different, warn and continue.
   - This is a visibility check that the pinned image changed. The image is pinned by URL + recorded checksum, so the check is not a security gate.
4. Copy the image to `base.qcow2`, or resize it (`qemu-img resize base.qcow2 20G`) after the copy.
5. Boot `base.qcow2` with QEMU and the seed URL:
   `-smbios type=1,serial=ds=nocloud-net;s=http://10.0.2.2:<PORT>/`.
6. Wait for the bake to finish. Poll the serial console output for the string `DRONE_VM_BAKE_READY`. Set a timeout of 600 seconds. Use the QMP socket (`run.sock`) to quit QEMU when the string appears.
7. Write `base.json`:

   ```json
   {
     "image": "<URL>",
     "sha256": "<recorded>",
     "node": "v22.x.y",
     "bakedAt": "<ISO-8601>"
   }
   ```

8. Stop the seed HTTP server.

`vm:bake` is repeatable. A second run rebuilds the base from the image.

Verification: `pnpm vm:bake` exits 0 and `base.qcow2` and `base.json` exist.

### Step 8 — Write `scripts/vm/up.mjs` (agent: code; depends on Step 7)

1. Fail when `base.qcow2` does not exist, with the message: "Run `pnpm vm:bake` first."
2. Fail when `run.pid` exists and the process is alive.
3. If `overlay.qcow2` does not exist, create it from the base:
   `qemu-img create -f qcow2 -F qcow2 -b base.qcow2 overlay.qcow2`.
4. Boot `overlay.qcow2` with `sshArgs`. Use `-daemonize` and `-pidfile run.pid`.
5. Wait for the guest to accept SSH on `127.0.0.1:2222`. Poll with `ssh -o ConnectTimeout=1 -o StrictHostKeyChecking=no` for up to 60 seconds. Do not use a fixed sleep.
6. Print the login lines and the two usernames.

Verification: `pnpm vm:up` exits 0 and `ssh -p 2222 bare@127.0.0.1` reaches a shell.

### Step 9 — Write `scripts/vm/down.mjs` (agent: code; depends on Step 8)

1. Read `run.pid`. When absent, print "VM is not running." and exit 0.
2. Stop the VM cleanly with `ssh -p 2222 <user>@127.0.0.1 'sudo poweroff'`, or with a QMP `system_powerdown` command on `run.sock`.
3. Remove `run.pid` and `run.sock`.

`vm:down` keeps `overlay.qcow2`, so state is kept.

### Step 10 — Write `scripts/vm/reset.mjs` (agent: code; depends on Steps 8–9)

1. Call `down` when the VM is running.
2. Run `qemu-img create -f qcow2 -F qcow2 -b base.qcow2 overlay.qcow2` (this overwrites the overlay).
3. Call `up`.
4. Call `sync` (Step 11). This puts the current source into `source@vm`.

The result is the initialized state plus the current source. This is the decision "b is the baseline" from the requirements. `vm:sync` (Step 11) is the "a is an override" path.

Order matters: create the overlay before `up`. `up` from Step 8 creates the overlay only when it is absent. A `reset` that calls `up` first would boot the old overlay.

### Step 11 — Write `scripts/vm/sync.mjs` (agent: code; depends on Steps 5, 10)

Copy the current source into `source@vm`. The mechanism is rsync over SSH.

1. Run the sync as the `source` user with the `source` key.
2. Exclude: `.git`, `node_modules`, `dist`, `.drone-agent/vm`, `test-results`, `.pnpm-store`.
3. Target `~source/drone-agent/`.

Command shape:

```
rsync -az --delete \
  -e "ssh -p 2222 -i .drone-agent/vm/keys/source -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null" \
  --exclude .git --exclude node_modules --exclude dist \
  --exclude .drone-agent/vm --exclude test-results \
  ./ source@127.0.0.1:~/drone-agent/
```

Notes:

- `--delete` removes files in the target that are absent in the source. This keeps the copy current.
- Do not put the host key in `known_hosts` (`UserKnownHostsFile=/dev/null`, `StrictHostKeyChecking=no`). The VM is disposable, and its host key changes on every reset.

### Step 12 — Write `scripts/vm/ssh.mjs` (agent: code; depends on Step 11)

Open an interactive SSH session in the current terminal. Require the user name as an argument (`bare` or `source`).

```js
import { spawn } from 'node:child_process';
const user = process.argv[3];
if (!['bare', 'source'].includes(user)) {
  console.error('Usage: pnpm vm:ssh <bare|source>');
  process.exit(2);
}
const child = spawn(
  'ssh',
  [
    '-p',
    '2222',
    '-i',
    `.drone-agent/vm/keys/${user}`,
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    `${user}@127.0.0.1`,
  ],
  { stdio: 'inherit' }
);
child.on('exit', code => process.exit(code ?? 0));
```

### Step 13 — Write `scripts/vm/vm.mjs` (agent: code; depends on Steps 7–12)

The CLI entrypoint. Read `argv[2]` and dispatch:

```js
const command = process.argv[2];
const routes = { bake, up, down, reset, sync, ssh };
const handler = routes[command];
if (!handler) {
  console.error('Usage: vm.mjs <bake|up|down|reset|sync|ssh>');
  process.exit(2);
}
await handler();
```

Each module in Steps 7–12 exports one `async function` and does not self-execute at import.

### Step 14 — Write the tests (agent: code; depends on Steps 4–13)

Unit tests cover the pure logic and the file presence. The runner tests cover the live VM.

`scripts/vm/config.test.ts` (pure unit tests; add to the root `vitest.config.ts` include list):

- `vmPath('base.qcow2')` resolves under `.drone-agent/vm/`.
- `USERS` holds exactly `bare` and `source`.
- `sshArgs(binary, qemuImg, opts)` returns an array that contains `-enable-kvm`, the host-forward string `hostfwd=tcp:127.0.0.1:2222-:22`, the disk `-drive` string, and the `-pidfile` string.

Add `scripts/vm/config.test.ts` to the `test.include` array in `vitest.config.ts`.

Register a runner test family. Create `scripts/vm/runner/` with these files, and add its glob to the `test.include` array gated on an environment variable:

```ts
...(process.env.RUN_VM_TESTS === '1' ? ['scripts/vm/runner/**/*.test.ts'] : []),
```

Runner tests (each makes its own VM from `vm:reset` in a `beforeAll`, and destroys it in `afterAll`):

1. After `vm:up`, `ssh -p 2222 bare@127.0.0.1 'node -v'` prints a `v22.` version.
2. The same for `source@127.0.0.1`.
3. `ssh bare@127.0.0.1 'systemctl --user list-units --type=service'` lists no unit (empty).
4. The same for `source`.
5. `ssh bare@127.0.0.1 'cat /home/source/drone-agent/package.json'` fails (permission denied). This is the D6 discriminator.
6. After `vm:sync`, `ssh source@127.0.0.1 'ls /home/source/drone-agent/package.json'` succeeds.
7. `ssh bare@127.0.0.1 'npm config get prefix'` prints `/home/bare/.local`.

Test 5 is the load-bearing one. It proves `bare` cannot read the source.

Runner tests are excluded from CI and from the default `pnpm test`. They need the base image and KVM. Run them with `RUN_VM_TESTS=1 pnpm test`.

### Step 15 — Write the user documentation (agent: code)

Create `docs/agents/vm-testing.md`. It must state:

- The purpose: a clean machine for testing the setup process.
- The one-time host install: `sudo pacman -S qemu-base`.
- The one-time build: `pnpm vm:bake`.
- The daily loop: `pnpm vm:up`, then `pnpm vm:ssh bare` (registry path) or `pnpm vm:ssh source` (source path), then `pnpm vm:reset` for a clean machine.
- The two users and their paths (D5).
- The reset semantics: `vm:reset` wipes the whole disk and restores the initialized state; `vm:down` keeps state.
- The source isolation rule and why it holds (D6). State that an agent under `bare` that finds the source by another external channel is not covered.
- Where the artifacts live (`.drone-agent/vm/`, git-ignored).
- The extension point: changing the user list is a `config.mjs` edit; a second distro is a second boot-level module (the "Two Levels" section).

Add a short `scripts/vm/README.md` that points to this document.

### Step 16 — Write the ADR (agent: code; depends on Step 15)

Create `docs/adr/338-resettable-vm-for-out-of-box-testing.md`. Number 338 is the next free number (the highest present is 337). Use the project ADR format. Record decisions D1–D11. Put the alternatives and the reasons in a "Considered and Rejected" section:

- Container (docker/podman/distrobox): rejected. No init and no per-user systemd, so requirement "no systemd user units" is untestable.
- Cloud-init seed ISO: rejected. It needs `cloud-localds` or `genisoimage`, an extra host package, for no gain over the SMBIOS `nocloud-net` path.
- Debootstrap / mmdebstrap: rejected. It needs `mmdebstrap` and a hand-written partitioning and bootloader, for a higher chance of error.
- libvirt + virt-install: rejected. More packages, a daemon, and rootful configuration, for a local test VM.
- Mounting the source from the host (virtiofs/9p): rejected. A mount is a kernel object, not a directory permission. A copy into a `0700` `source`-owned home is a cleaner proof of the D6 isolation property.

Add one row for ADR 338 to `docs/adr/index.md`.

### Step 17 — Check the work against the Validation Criteria (agent: review; depends on all steps)

Run every gate in the Validation Criteria section below. Record each result. Then review the tree against this plan. Report any difference.

## Dependencies and Order

```
1  .gitignore
2  package.json scripts      (needs 1)
3  AGENTS.md doc             (needs 2)
4  path.mjs                  (independent)
5  config.mjs                (independent of 4; both needed by later)
6  seed.mjs                  (needs 5)
7  bake.mjs                  (needs 4,5,6)  --> OPERATOR RUNS THE BAKE
8  up.mjs                    (needs 7)
9  down.mjs                  (needs 8)
10 reset.mjs                 (needs 8,9)
11 sync.mjs                  (needs 5,8)
12 ssh.mjs                   (needs 8)
13 vm.mjs                    (needs 7-12)
14 tests                     (needs 4-13)
15 vm-testing.md             (needs 13)
16 ADR 338 + index           (needs 13)
17 validation                (needs all)
```

Steps 4 and 5 have no dependency and can be written first. Steps 6–13 follow in order. The operator runs `sudo pacman -S qemu-base` before Step 7 and runs `pnpm vm:bake` at Step 7.

## Validation Criteria

All gates must pass. Record each result on the plan.

1. **LSP reports no errors.** Build the workspace first (`pnpm -r run build`). A stale `dist/` makes the LSP report false errors.
2. **`pnpm run lint` passes with no errors.**
3. **`pnpm -r run build` passes with no errors.**
4. **`pnpm typecheck` passes.** (It includes `tsc -p tsconfig.test.json`, which a build and a test run do not.)
5. **`pnpm test` passes.** The pure `config.test.ts` runs in the default suite. The runner tests are excluded from the default suite.
6. **`qemu-img --version` and `qemu-system-x86_64 --version` run.** This confirms the `qemu-base` install.
7. **`pnpm vm:bake` exits 0** and writes `.drone-agent/vm/base.qcow2` and `.drone-agent/vm/base.json`. `base.json` holds the image URL, the sha256, the Node version, and the bake time.
8. **`pnpm vm:up` exits 0**, then `ssh -p 2222 bare@127.0.0.1 'node -v'` prints a `v22.` version.
9. **The initialized state has no systemd user units.** `ssh <user>@127.0.0.1 'systemctl --user list-units --type=service --no-legend'` is empty for `bare` and for `source`.
10. **The source isolation holds.** `ssh -p 2222 bare@127.0.0.1 'cat /home/source/drone-agent/package.json'` fails. `ssh -p 2222 source@127.0.0.1 'ls /home/source/drone-agent/package.json'` succeeds after `pnpm vm:sync`.
11. **`npm i -g` is user-scope.** `ssh -p 2222 <user>@127.0.0.1 'npm config get prefix'` prints `<home>/.local`, and `npm install -g left-pad` writes `~/.local/bin/left-pad`.
12. **`pnpm vm:reset` returns the VM to the initialized state.** After a marker file is written in `bare`'s home, `pnpm vm:reset`, then `ssh bare@127.0.0.1 'ls ~/marker'` fails. This proves the whole-disk reset.
13. **`pnpm vm:down` keeps state.** After a marker file is written, `pnpm vm:down`, then `pnpm vm:up`, then `ssh bare@127.0.0.1 'ls ~/marker'` succeeds.
14. **A registry install path works under `bare`.** `npm i -g drone-agent@beta` on the `bare` user exits 0 and `drone-agent --help` prints usage.
15. **A from-source path works under `source`.** After `pnpm vm:sync`, on the `source` user, `corepack enable && pnpm install && pnpm build` exits 0.
16. **The runner test family passes.** `RUN_VM_TESTS=1 pnpm test` passes the `scripts/vm/runner/` tests, and test 5 in that family (the D6 discriminator) fails when `/home/source` is changed to mode `0755`.

## Notes for the Executor

- The host is Arch Linux. `qemu-base` installs to `/usr/bin`. The operator runs the `pacman` install; a drone session cannot sudo on this host.
- Use `node:fs/promises`. Do not use sync `fs` methods, except the `accessSync` probe in `path.mjs`, which must be synchronous.
- The seed is a bake-time concern. Do not try to re-run cloud-init on a frozen base image.
- The reset order is: create the overlay, then `up`, then `sync`. Do not call `up` before the overlay is recreated.
- `scripts/vm/` is not a workspace package, so it has no `package.json`, no `vitest.config.ts`, and no TypeScript project. The helpers are `.mjs` files. The tests are `.test.ts` files added to the root `vitest.config.ts` include list.

## Execution Summary (2026-12-30, branch `rc/beta-1`)

EXECUTED. All 17 steps are done. All 16 validation gates pass. The operator ran the one-time `sudo pacman -S qemu-base` (qemu 11.2.0) before the bake.

Committed files: `.gitignore`, `package.json`, `AGENTS.md`, `docs/agents/vm-testing.md`, `docs/adr/338-resettable-vm-for-out-of-box-testing.md`, `docs/adr/index.md`, `vitest.config.ts`, `tsconfig.test.json`, and `scripts/vm/` (16 files).

### Deviations from the plan (each a real fix found by running the gates)

1. **QMP option.** The plan's `-monitor qmp:unix:<path>` is not valid QEMU. Changed to `-qmp unix:<path>,server=on,wait=off`.
2. **No `-nodefaults`.** With `-nodefaults` the guest boot-looped before the kernel. Removed it; also used `-display none` (not `-nographic`) so the serial file works.
3. **SSH port forward.** A stale QEMU from an earlier run holds host port 2222, so a new QEMU cannot bind the forward. `bake`/`up` now free the port first (`fuser -k 2222/tcp`).
4. **`waitForSsh` bug.** It passed `sshCommand(...)` (which already starts with `'ssh'`) to `execFile('ssh', ...)` -> `ssh ssh ...`. Fixed to build from `sshOptions`.
5. **`up` detached/unref.** `qemu.unref()` drained the event loop -> "unsettled top-level await" (exit 13). Dropped `detached`/`unref`; QEMU's own `-daemonize` detaches.
6. **Bake completion signal.** Baking waits on the serial-log marker `DRONE_VM_BAKE_READY`, not on SSH.
7. **Seed: per-user SSH keys.** The plan's seed had no `authorized_keys`, so `vm:ssh`/`vm:sync` could not log in. Bake generates one key per user (`keys.mjs`) and embeds the public keys.
8. **Seed: write_files.** The sudoers file and each `~/.npmrc` are written by cloud-init `write_files` (deterministic). Shell loops under cloud-init were unreliable.
9. **Seed: home ownership.** `write_files` runs before the users module, so a file written into a home pre-creates that home as `root`. runcmd now `chown -R`s each home AFTER `install -d` creates `~/.local/bin` (order matters — chown last).
10. **sync excludes.** `*.tsbuildinfo` is added to the rsync excludes AND deleted on the VM. A stale (gitignored) build-info makes `tsc -b` skip compiling, so `pnpm build` produces no `dist/`. This is why `pnpm build` failed in the VM but passed on the host (whose tree had `dist/`).
11. **`MEMORY_MB` 2048 -> 4096.** A from-source `pnpm install` (native `node-pty` build + `onnxruntime-node` CUDA extraction) is OOM-killed (exit 137) at 2048 MB. 4096 MB fits it.
12. **From-source PATH.** `corepack enable` writes shims to root-owned `/usr/bin`. The working form (documented) is `corepack enable --install-directory "$HOME/.local/bin"`.

### Validation results

1. LSP clean. 2. `pnpm run lint` exit 0. 3. `pnpm -r run build` exit 0. 4. `pnpm typecheck` exit 0. 5. `pnpm test` 437 files / 5550 tests passed (`config.test.ts` runs; the runner family does not). 6. `qemu-img`/`qemu-system-x86_64` 11.2.0.
7. `pnpm vm:bake` exit 0; `base.qcow2` + `base.json` (Node v22.24.0). 8. `pnpm vm:up` exit 0; `node -v` = v22.24.0 for `bare` and `source`. 9. No systemd user units for either user. 10. `bare` cannot read `/home/source`; `source` can after `vm:sync`. 11. `npm config get prefix` = `/home/<user>/.local`; `npm i -g cowsay` writes `~/.local/bin/` and `~/.local/lib/node_modules/`. 12. `vm:reset` wipes a marker file and a global install. 13. `vm:down` then `vm:up` keeps a marker file. 14. `npm i -g drone-agent@beta` + `drone-agent --help` work for `bare`. 15. from-source `pnpm install --frozen-lockfile` + `pnpm build` exit 0 for `source`. 16. `RUN_VM_TESTS=1 pnpm test` runner family 7/7 pass; the D6 test discriminates (`bare` reads `/home/source` when it is `0755`, cannot when `0700`).

### Note for a future editor

The four extra `.mjs` modules the plan did not list are present: `keys.mjs` (SSH keys), `qmp.mjs` (QMP client), `remote.mjs` (shared SSH helpers), and `state.mjs` already covered the run state. Keep `remote.mjs` free of self-invoking behaviour so `config.test.ts` and the runner test can import it.