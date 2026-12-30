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

  try {
    await qmpCommand(vmPath(RUN_SOCK), 'system_powerdown');
  } catch {
    // The monitor socket may already be closed.
  }

  if (!(await waitForExit(pid))) {
    console.warn(`The VM process ${pid} did not exit; sending SIGTERM.`);
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already gone
    }
    await waitForExit(pid, 10000);
  }

  await clearRunFiles();
  console.log('The VM is stopped. State is kept.');
}
