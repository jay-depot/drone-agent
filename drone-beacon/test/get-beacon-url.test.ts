import { describe, expect, it } from 'vitest';
import {
  getBeaconUrl,
  setBeaconAddress,
  setBeaconUseHttps,
} from '../src/routes/context.js';

describe('getBeaconUrl', () => {
  it('returns an http URL when the beacon serves plain HTTP', () => {
    setBeaconAddress('localhost', 3457);
    setBeaconUseHttps(false);
    expect(getBeaconUrl()).toBe('http://localhost:3457');
  });

  it('returns an https URL when the beacon serves HTTPS', () => {
    setBeaconAddress('localhost', 3457);
    setBeaconUseHttps(true);
    expect(getBeaconUrl()).toBe('https://localhost:3457');
  });
});
