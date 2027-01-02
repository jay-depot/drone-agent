import { vmPath, RUN_SOCK } from './config.mjs';
import { poweroffGuest } from './shutdown.mjs';
import { clearRunFiles, pidAlive, readPid } from './state.mjs';

export async function down() {
  const pid = await readPid();
  if (!pid || !pidAlive(pid)) {
    console.log('The VM is not running.');
    await clearRunFiles();
    return;
  }

  const { method, monitorError } = await poweroffGuest({
    sockPath: vmPath(RUN_SOCK),
    pid,
  });
  await clearRunFiles();

  if (method === 'acpi') {
    console.log('The VM stopped cleanly (ACPI powerdown). State is kept.');
    return;
  }
  if (method === 'exited') {
    console.log('The VM stopped on its own.');
    console.warn(
      `The ACPI powerdown could not be sent (${monitorError}), so the guest may not have shut down cleanly. Run \`pnpm vm:reset\` if the guest misbehaves.`
    );
    return;
  }
  if (method === 'sigterm') {
    console.log('The VM stopped after SIGTERM.');
    console.warn(
      'The guest did not shut down cleanly, so the overlay may be dirty. Run `pnpm vm:reset` if the guest misbehaves.'
    );
    return;
  }
  if (method === 'sigkill') {
    console.log('The VM was killed (SIGKILL).');
    console.warn(
      'A SIGKILL can corrupt the overlay. Run `pnpm vm:reset` before the next boot.'
    );
    return;
  }
  throw new Error(
    `The VM process ${pid} did not exit even after SIGKILL. Inspect it with: ps -p ${pid}`
  );
}
