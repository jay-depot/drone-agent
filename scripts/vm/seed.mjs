import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { SEED_DIR, USERS, vmPath } from './config.mjs';

const execFileAsync = promisify(execFile);

const META_DATA = [
  'instance-id: drone-vm-bake',
  'local-hostname: drone-vm',
  '',
].join('\n');

// Write_files runs before the users module, so the .npmrc files below
// pre-create each home directory. Cloud-init's users module then never copies
// /etc/skel into it, which leaves the user without a ~/.profile — and a login
// shell therefore never prepends ~/.local/bin to PATH. Write the profile
// explicitly instead of relying on the skeleton. The ~/.local/bin block
// mirrors Debian's /etc/skel/.profile, so an npm global install (which writes
// to the ~/.local prefix, D7) is found on PATH.
const HOME_PROFILE = [
  '# Stands in for /etc/skel/.profile, which is not copied because write_files',
  '# pre-created this home directory.',
  '',
  "# set PATH so it includes the user's private bin if it exists",
  'if [ -d "$HOME/bin" ] ; then',
  '    PATH="$HOME/bin:$PATH"',
  'fi',
  '',
  "# set PATH so it includes the user's private bin if it exists",
  'if [ -d "$HOME/.local/bin" ] ; then',
  '    PATH="$HOME/.local/bin:$PATH"',
  'fi',
  '',
].join('\n');

export async function passwordHash(password) {
  const { stdout } = await execFileAsync('openssl', ['passwd', '-6', password]);
  return stdout.trim();
}

export async function renderUserData(publicKeys) {
  const userBlocks = [];
  for (const user of USERS) {
    const hash = await passwordHash(user.password);
    const block = [
      `  - name: ${user.name}`,
      '    groups: [sudo]',
      '    shell: /bin/bash',
      '    lock_passwd: false',
      `    passwd: "${hash}"`,
    ];
    const key = publicKeys?.[user.name];
    if (key) {
      block.push('    ssh_authorized_keys:');
      block.push(`      - ${key}`);
    }
    userBlocks.push(block.join('\n'));
  }

  const writeFiles = [
    '  - path: /etc/sudoers.d/99-vm',
    "    permissions: '0440'",
    '    content: |',
    ...USERS.map(user => `      ${user.name} ALL=(ALL) NOPASSWD:ALL`),
  ];
  for (const user of USERS) {
    writeFiles.push(`  - path: /home/${user.name}/.npmrc`);
    writeFiles.push("    permissions: '0644'");
    writeFiles.push('    content: |');
    writeFiles.push(`      prefix=/home/${user.name}/.local`);
  }
  for (const user of USERS) {
    writeFiles.push(`  - path: /home/${user.name}/.profile`);
    writeFiles.push("    permissions: '0644'");
    writeFiles.push('    content: |');
    for (const line of HOME_PROFILE.split('\n')) {
      writeFiles.push(line === '' ? '' : `      ${line}`);
    }
  }

  const names = USERS.map(user => user.name);

  const runcmd = [
    'runcmd:',
    '  - [ apt-get, update ]',
    '  - [ apt-get, install, -y, curl, ca-certificates, openssh-server, rsync ]',
    "  - 'curl -fsSL https://deb.nodesource.com/setup_22.x | bash -'",
    '  - [ apt-get, install, -y, nodejs ]',
    // write_files runs before the users module, so a file written into a home
    // directory (above) pre-creates that directory as root. The users module
    // then does not re-chown an existing home. Fix ownership here, after the
    // users exist (D5: each user owns its home).
    ...names.map(
      name =>
        `  - install -d -m 0755 -o ${name} -g ${name} /home/${name}/.local/bin`
    ),
    // chown runs last, after the install -d above has created ~/.local (whose
    // intermediate directory install -d otherwise leaves owned by root).
    ...names.map(name => `  - chown -R ${name}:${name} /home/${name}`),
    '  - chmod 0700 /home/source',
    `  - [ loginctl, enable-linger${names.map(name => `, ${name}`).join('')} ]`,
    '  - touch /var/lib/drone-vm-baked',
  ];

  return [
    '#cloud-config',
    'ssh_pwauth: true',
    'chpasswd:',
    '  expire: false',
    'users:',
    userBlocks.join('\n'),
    'write_files:',
    ...writeFiles,
    ...runcmd,
    'final_message: "DRONE_VM_BAKE_READY"',
    '',
  ].join('\n');
}

export async function writeSeedFiles(publicKeys) {
  const dir = vmPath(SEED_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'user-data'),
    await renderUserData(publicKeys),
    'utf8'
  );
  await writeFile(path.join(dir, 'meta-data'), META_DATA, 'utf8');
  return dir;
}

export async function startSeedServer(publicKeys) {
  const dir = await writeSeedFiles(publicKeys);
  const server = createServer((req, res) => {
    const name = (req.url ?? '/').replace(/^\/+/, '') || 'user-data';
    const file = path.join(dir, name);
    if (!file.startsWith(dir)) {
      res.writeHead(403);
      res.end('');
      return;
    }
    readFile(file)
      .then(body => {
        res.writeHead(200, { 'content-type': 'text/yaml' });
        res.end(body);
      })
      .catch(() => {
        res.writeHead(404);
        res.end('');
      });
  });
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
  const { port } = server.address();
  return {
    port,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}
