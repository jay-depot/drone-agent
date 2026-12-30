import { vmPath, RUN_SOCK } from './config.mjs';
import { qmpCommand } from './qmp.mjs';
import { clearRunFiles, pidAlive, readPid } from './state.mjs';

async function waitForExit(pid, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (pidAlive(pid)) {
    if (Date.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return true;
}

export async function down() {
  const pid = await readPid();
  if (!pid || !pidAlive(pid)) {
    console.log('The VM is not running.');
    await clearRunFiles();
    return;
  }

  // Ask the guest to power off via the ACPI power button, and give its
  // systemd time to shut down cleanly. Only escalate when it refuses.
  try {
    await qmpCommand(vmPath(RUN_SOCK), 'system_powerdown');
  } catch (err) {
    console.warn(
      `Could not send the ACPI powerdown (${err instanceof Error ? err.message : err}); falling back to signals.`
    );
  }

  if (await waitForExit(pid, 30000)) {
    await clearRunFiles();
    console.log('The VM stopped cleanly (ACPI powerdown). State is kept.');
    return;
  }

  console.warn(
    `The VM process ${pid} did not exit after the ACPI powerdown (30s); sending SIGTERM.`
  );
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already gone
  }

  if (await waitForExit(pid, 10000)) {
    await clearRunFiles();
    console.log('The VM stopped after SIGTERM.');
    console.warn(
      'The guest did not shut down cleanly, so the overlay may be dirty. Run `pnpm vm:reset` if the guest misbehaves.'
    );
    return;
  }

  console.warn(`The VM process ${pid} survived SIGTERM; sending SIGKILL.`);
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }

  if (!(await waitForExit(pid, 5000))) {
    await clearRunFiles();
    throw new Error(
      `The VM process ${pid} did not exit even after SIGKILL. Inspect it with: ps -p ${pid}`
    );
  }

  await clearRunFiles();
  console.log('The VM was killed (SIGKILL).');
  console.warn(
    'A SIGKILL can corrupt the overlay. Run `pnpm vm:reset` before the next boot.'
  );
}
