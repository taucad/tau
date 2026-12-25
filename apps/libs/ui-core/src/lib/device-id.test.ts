// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { deviceId, deviceIdStorageKey } from '#lib/device-id.js';

afterEach(() => {
  globalThis.localStorage.removeItem(deviceIdStorageKey);
});

describe('deviceId', () => {
  it('should mint one id and keep it', () => {
    const first = deviceId();

    expect(first).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u);
    expect(deviceId()).toBe(first);
    expect(globalThis.localStorage.getItem(deviceIdStorageKey)).toBe(first);
  });

  it('should keep an id an earlier build stored in another shape, because chat segments are named by it', () => {
    globalThis.localStorage.setItem(deviceIdStorageKey, 'device from before');

    expect(deviceId()).toBe('device from before');
    expect(globalThis.localStorage.getItem(deviceIdStorageKey)).toBe('device from before');
  });

  it('should mint over an empty stored id', () => {
    globalThis.localStorage.setItem(deviceIdStorageKey, '');

    expect(deviceId()).not.toBe('');
  });
});
