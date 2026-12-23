import { access, cp, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export async function copyContent(srcDir, destDir) {
  const manifestPath = path.join(srcDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'));
  for (const item of manifest.items) {
    await access(path.join(srcDir, item.file));
  }
  await mkdir(destDir, { recursive: true });
  await cp(srcDir, destDir, { recursive: true });
  return manifest.items.length;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = path.resolve(here, '../src/plugins/bootstrap/content');
  const dest = path.resolve(here, '../dist/plugins/bootstrap/content');
  const count = await copyContent(src, dest);
  console.log(`copied ${count} bootstrap content item(s) to ${dest}`);
}
