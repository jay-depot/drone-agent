import { describe, expect, it, vi } from 'vitest';
import {
  pinWsUpgrade,
  type UpgradeResponse,
} from '../src/coordinator-fetch.js';

type Listener = (res: UpgradeResponse) => void;

/** Minimal fake of the `ws` library surface pinWsUpgrade depends on. */
class FakeWs {
  private listeners: Listener[] = [];
  on(event: 'upgrade', listener: Listener): this {
    if (event === 'upgrade') this.listeners.push(listener);
    return this;
  }
  emitUpgrade(res: UpgradeResponse): void {
    for (const listener of this.listeners) listener(res);
  }
}

function upgradeResponse(fingerprint256?: string, destroyed = false) {
  const destroy = vi.fn();
  return {
    destroyed,
    destroy,
    res: {
      socket: {
        getPeerCertificate: () =>
          fingerprint256 ? { fingerprint256 } : (false as const),
        destroy,
      },
    },
  };
}

const FP = 'ab'.repeat(32);

describe('pinWsUpgrade', () => {
  it('destroys the socket on a fingerprint mismatch', () => {
    const ws = new FakeWs();
    const onMismatch = vi.fn();
    pinWsUpgrade(ws, FP, onMismatch);

    const { res, destroy } = upgradeResponse('cd'.repeat(32));
    ws.emitUpgrade(res);

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(onMismatch).toHaveBeenCalledWith('cd'.repeat(32));
  });

  it('does not destroy the socket on a matching fingerprint', () => {
    const ws = new FakeWs();
    const onMismatch = vi.fn();
    pinWsUpgrade(ws, FP, onMismatch);

    const { res, destroy } = upgradeResponse('AB:AB'.repeat(16));
    ws.emitUpgrade(res);

    expect(destroy).not.toHaveBeenCalled();
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it('does nothing when no fingerprint is pinned', () => {
    const ws = new FakeWs();
    const onMismatch = vi.fn();
    pinWsUpgrade(ws, undefined, onMismatch);

    const { res, destroy } = upgradeResponse('cd'.repeat(32));
    ws.emitUpgrade(res);

    expect(destroy).not.toHaveBeenCalled();
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it('does nothing when the peer certificate is absent', () => {
    const ws = new FakeWs();
    const onMismatch = vi.fn();
    pinWsUpgrade(ws, FP, onMismatch);

    const { res, destroy } = upgradeResponse(undefined);
    ws.emitUpgrade(res);

    expect(destroy).not.toHaveBeenCalled();
    expect(onMismatch).not.toHaveBeenCalled();
  });
});
