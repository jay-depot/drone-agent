import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Write a file atomically: create the parent directory, write a temporary
 * sibling file, then rename it over the target. A crash between the write and
 * the rename leaves the original file intact.
 *
 * @param filePath - Absolute path of the target file.
 * @param contents - Full file contents.
 * @param options - Optional write options; `mode` sets the file permissions.
 */
export async function writeFileAtomic(
  filePath: string,
  contents: string,
  options: { mode?: number } = {}
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(
    tmpPath,
    contents,
    options.mode !== undefined ? { mode: options.mode } : undefined
  );
  await rename(tmpPath, filePath);
}
