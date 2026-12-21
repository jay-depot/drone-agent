import { describe, expect, it, vi, beforeEach } from 'vitest';

const { networkInterfacesMock } = vi.hoisted(() => ({
  networkInterfacesMock: vi.fn(),
}));

vi.mock('node:os', () => ({
  default: { networkInterfaces: networkInterfacesMock },
  networkInterfaces: networkInterfacesMock,
}));

import { isLocalAddress } from '../src/local-address.js';

function ifaces(entries: Record<string, Array<{ address: string }>>): void {
  const mapped: Record<string, Array<{ address: string }>> = {};
  for (const [name, infos] of Object.entries(entries)) {
    mapped[name] = infos;
  }
  networkInterfacesMock.mockReturnValue(mapped);
}

describe('isLocalAddress', () => {
  beforeEach(() => {
    networkInterfacesMock.mockReset();
    ifaces({});
  });

  it('returns false for undefined', () => {
    expect(isLocalAddress(undefined)).toBe(false);
  });

  it('returns true for IPv4 loopback', () => {
    expect(isLocalAddress('127.0.0.1')).toBe(true);
    expect(isLocalAddress('127.5.6.7')).toBe(true);
  });

  it('returns true for IPv6 loopback', () => {
    expect(isLocalAddress('::1')).toBe(true);
  });

  it('returns true for IPv4-mapped IPv6 loopback', () => {
    expect(isLocalAddress('::ffff:127.0.0.1')).toBe(true);
  });

  it('returns true for a local interface address', () => {
    ifaces({ eth0: [{ address: '10.0.0.42' }] });
    expect(isLocalAddress('10.0.0.42')).toBe(true);
  });

  it('returns true for a local interface address behind an IPv4-mapped form', () => {
    ifaces({ eth0: [{ address: '192.168.1.20' }] });
    expect(isLocalAddress('::ffff:192.168.1.20')).toBe(true);
  });

  it('returns false for a remote address', () => {
    ifaces({ eth0: [{ address: '10.0.0.42' }] });
    expect(isLocalAddress('10.0.0.99')).toBe(false);
  });

  it('returns false for a hostname', () => {
    ifaces({ eth0: [{ address: '10.0.0.42' }] });
    expect(isLocalAddress('localhost')).toBe(false);
    expect(isLocalAddress('coordinator.example.com')).toBe(false);
  });
});
