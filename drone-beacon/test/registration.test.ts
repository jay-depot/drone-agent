import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { startBeaconRegistration } from '../src/registration.js';

function silentLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('startBeaconRegistration', () => {
  it('retries a failed registration with backoff instead of giving up', async () => {
    const registerBeacon = vi
      .fn<() => Promise<{ status: 'approved' }>>()
      .mockRejectedValueOnce(new Error('403'))
      .mockRejectedValueOnce(new Error('403'))
      .mockResolvedValue({ status: 'approved' });
    const logger = silentLogger();
    const setApproved = vi.fn();

    const reg = startBeaconRegistration({
      registerBeacon,
      pollForApproval: vi.fn(async () => ({ status: 'pending' as const })),
      setApproved,
      logger,
      registerRetryBaseMs: 1000,
      registerRetryMaxMs: 60_000,
      pollIntervalMs: 60_000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(registerBeacon).toHaveBeenCalledTimes(1);
    expect(reg.hasRegistered()).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(registerBeacon).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2000);
    expect(registerBeacon).toHaveBeenCalledTimes(3);
    expect(reg.hasRegistered()).toBe(true);
    expect(setApproved).toHaveBeenCalledWith(true);

    reg.stop();
  });

  it('polls for approval even when registration never succeeds', async () => {
    const registerBeacon = vi.fn(async () => {
      throw new Error(
        '403 Client certificate does not prove the claimed TLS identity'
      );
    });
    const pollForApproval = vi.fn(async () => ({
      status: 'approved' as const,
    }));
    const setApproved = vi.fn();
    const logger = silentLogger();

    const reg = startBeaconRegistration({
      registerBeacon,
      pollForApproval,
      setApproved,
      logger,
      registerRetryBaseMs: 1000,
      registerRetryMaxMs: 60_000,
      pollIntervalMs: 5000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(pollForApproval).toHaveBeenCalledTimes(1);
    expect(setApproved).toHaveBeenCalledWith(true);

    reg.stop();
  });

  it('learns of approval through polling after a pending registration', async () => {
    const setApproved = vi.fn();
    const pollForApproval = vi
      .fn<() => Promise<{ status: 'pending' | 'approved' }>>()
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValue({ status: 'approved' });

    const reg = startBeaconRegistration({
      registerBeacon: async () => ({ status: 'pending' as const }),
      pollForApproval,
      setApproved,
      logger: silentLogger(),
      pollIntervalMs: 5000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(setApproved).not.toHaveBeenCalledWith(true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(setApproved).toHaveBeenCalledWith(true);

    reg.stop();
  });

  it('stops polling once approved, so it does not poll forever', async () => {
    const pollForApproval = vi.fn(async () => ({
      status: 'approved' as const,
    }));
    const reg = startBeaconRegistration({
      registerBeacon: async () => ({ status: 'approved' as const }),
      pollForApproval,
      setApproved: vi.fn(),
      logger: silentLogger(),
      pollIntervalMs: 5000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    const callsAfterStart = pollForApproval.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pollForApproval.mock.calls.length).toBe(callsAfterStart);

    reg.stop();
  });

  it('stops retrying once rejected and records the rejection', async () => {
    const setApproved = vi.fn();
    const registerBeacon = vi.fn(async () => ({ status: 'rejected' as const }));
    const reg = startBeaconRegistration({
      registerBeacon,
      pollForApproval: vi.fn(async () => ({ status: 'pending' as const })),
      setApproved,
      logger: silentLogger(),
      registerRetryBaseMs: 1000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(setApproved).toHaveBeenCalledWith(false);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(registerBeacon).toHaveBeenCalledTimes(1);

    reg.stop();
  });

  it('re-announces the fingerprint on every poll', async () => {
    const announceFingerprint = vi.fn();
    const reg = startBeaconRegistration({
      registerBeacon: async () => ({ status: 'pending' as const }),
      pollForApproval: async () => ({ status: 'pending' as const }),
      announceFingerprint,
      setApproved: vi.fn(),
      logger: silentLogger(),
      pollIntervalMs: 5000,
    });
    reg.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(announceFingerprint).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(announceFingerprint).toHaveBeenCalledTimes(2);

    reg.stop();
  });

  it('does nothing after stop()', async () => {
    const registerBeacon = vi.fn(async () => {
      throw new Error('offline');
    });
    const pollForApproval = vi.fn(async () => ({ status: 'pending' as const }));
    const reg = startBeaconRegistration({
      registerBeacon,
      pollForApproval,
      setApproved: vi.fn(),
      logger: silentLogger(),
      registerRetryBaseMs: 1000,
      pollIntervalMs: 5000,
    });
    reg.start();
    await vi.advanceTimersByTimeAsync(0);
    reg.stop();

    const regCalls = registerBeacon.mock.calls.length;
    const pollCalls = pollForApproval.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(registerBeacon.mock.calls.length).toBe(regCalls);
    expect(pollForApproval.mock.calls.length).toBe(pollCalls);
  });
});
