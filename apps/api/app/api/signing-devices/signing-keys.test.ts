import { describe, expect, it } from 'vitest';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { fingerprints, holdsKeys } from '#api/signing-devices/signing-keys.js';
import { createSigningDevice } from '#api/signing-devices/signing-device.fixture.js';

const owner = testUserId('user-a');

describe('fingerprints', () => {
  it('should name keys as libs/git-engine/signing and GnuPG do', () => {
    // From `Key::fingerprint` in the crate, which `interop` compares with GnuPG and rPGP.
    const keys = {
      keysMadeAt: 1_798_000_000,
      versionKey: Buffer.alloc(64, 7).toString('base64'),
      sealKey: Buffer.alloc(1984, 7).toString('base64'),
    };

    expect(fingerprints(keys)).toEqual({
      version: 'bdaa278249bbbfe9d71b6b1bd019d19d855de4bb',
      seal: 'b2df39f115acc72017962b35c31a433b4b4a9167ce137c1a8b4b0f2cdedaa076',
    });
  });
});

describe('holdsKeys', () => {
  it('should accept a device that signed for this account with all three keys', () => {
    expect(holdsKeys(owner, createSigningDevice(owner))).toBe(true);
  });

  it('should refuse a proof made for another account', () => {
    expect(holdsKeys(testUserId('user-b'), createSigningDevice(owner))).toBe(false);
  });

  it.each([
    ['the key of versions', 'version', 0],
    ['Ed25519', 'seal', 0],
    ['ML-DSA-65', 'seal', 64],
  ] as const)('should refuse a wrong signature by %s alone', (_, part, at) => {
    const device = createSigningDevice(owner);
    const signature = Buffer.from(device.proof[part], 'base64');
    signature.writeUInt8((signature.readUInt8(at) + 1) % 256, at);

    expect(holdsKeys(owner, { ...device, proof: { ...device.proof, [part]: signature.toString('base64') } })).toBe(
      false,
    );
  });

  it('should refuse keys that are no points, and another time than the one signed', () => {
    const device = createSigningDevice(owner);

    expect(holdsKeys(owner, { ...device, versionKey: Buffer.alloc(64, 7).toString('base64') })).toBe(false);
    expect(holdsKeys(owner, { ...device, keysMadeAt: device.keysMadeAt + 1 })).toBe(false);
  });
});
