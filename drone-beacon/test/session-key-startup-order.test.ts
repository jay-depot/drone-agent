import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Startup ordering proof (ADR 333 D6): the beacon must issue its session key
 * BEFORE it opens the reverse-channel WebSocket and BEFORE it registers. The
 * beacon's `main()` is integration-level (it binds sockets and spawns
 * processes), so this asserts on source order rather than running it.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const beaconMain = path.join(here, '../src/index.ts');

describe('beacon session-key startup order', () => {
  it('issues the session key before opening the reverse-channel WS and registering', async () => {
    const src = await readFile(beaconMain, 'utf-8');
    const issueAt = src.indexOf('await sessionKeyHolder.start()');
    const wsAt = src.indexOf('startCoordinatorWsClient(');
    const registerAt = src.indexOf('registration.start()');
    expect(issueAt).toBeGreaterThanOrEqual(0);
    expect(wsAt).toBeGreaterThanOrEqual(0);
    expect(registerAt).toBeGreaterThanOrEqual(0);
    expect(issueAt).toBeLessThan(wsAt);
    expect(issueAt).toBeLessThan(registerAt);
  });

  it('passes the session-keyed client identity to the reverse channel', async () => {
    const src = await readFile(beaconMain, 'utf-8');
    // The WS presents the same RAM-only session key the HTTP client uses,
    // falling back to the TLS identity only on a plain-HTTP link. The provider
    // is read live on every reconnect (DEC-L), so the WS call itself no longer
    // captures the pin as a third argument.
    expect(src).toContain('() => sessionKeyHolder?.current ?? tlsIdentity');
    expect(src).toContain(
      'startCoordinatorWsClient(\n      coordinatorBase,\n      sessionKeyHolder?.current ?? tlsIdentity\n    );'
    );
  });
});
