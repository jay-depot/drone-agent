import { bake } from './bake.mjs';
import { up } from './up.mjs';
import { down } from './down.mjs';
import { reset } from './reset.mjs';
import { sync } from './sync.mjs';
import { ssh } from './ssh.mjs';

const routes = { bake, up, down, reset, sync, ssh };

const command = process.argv[2];
const handler = routes[command];

if (!handler) {
  console.error(`Usage: vm.mjs <${Object.keys(routes).join('|')}>`);
  process.exit(2);
}

try {
  await handler();
} catch (err) {
  console.error(`[vm:${command}] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
