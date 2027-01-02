import { accessSync, constants } from 'node:fs';
import path from 'node:path';

const CANDIDATE_DIRS = [process.env.PATH ?? '', '/usr/bin', '/usr/local/bin']
  .flatMap(entry => entry.split(path.delimiter))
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
