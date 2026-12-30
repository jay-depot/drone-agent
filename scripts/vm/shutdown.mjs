import { qmpCommand } from './qmp.mjs';
import { pidAlive } from './state.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (pidAlive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(500);
  }
  return true;
}

// Stop a QEMU guest. The primary path is the ACPI power button over QMP: the
// guest's systemd then shuts down and unmounts cleanly, which is what seals
// flushed writes into the disk image. Signals only escalate when the guest
// ignores ACPI, and a signal kill does NOT flush the guest, so a caller that
// cares about the image contents must flush (a guest-side `sync`) before this
// and must treat any non-'acpi' result as suspect.
export async function poweroffGuest({ sockPath, pid }) {
  if (!pidAlive(pid)) return { method: 'already-stopped' };

  let monitorError;
  try {
    await qmpCommand(sockPath, 'system_powerdown');
  } catch (err) {
    monitorError = err instanceof Error ? err.message : String(err);
  }

  if (await waitForExit(pid, 30000)) {
    return { method: monitorError ? 'exited' : 'acpi', monitorError };
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already gone
  }
  if (await waitForExit(pid, 10000)) {
    return { method: 'sigterm', monitorError };
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
  if (await waitForExit(pid, 5000)) {
    return { method: 'sigkill', monitorError };
  }
  return { method: 'failed', monitorError };
}
