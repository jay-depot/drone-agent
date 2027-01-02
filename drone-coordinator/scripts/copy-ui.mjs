import { cp, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../drone-coordinator-ui/dist');
const dest = path.resolve(here, '../dist/ui');

await access(src);
await cp(src, dest, { recursive: true });
