import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { UserId } from '@taucad/types/user-id';
import type { AddSigningDevice } from '#api/signing-devices/signing-devices.schema.js';
import { fingerprints, signingDeviceStatement } from '#api/signing-devices/signing-keys.js';

const raw = (key: KeyObject, length: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(key.export({ type: 'spki', format: 'der' }).subarray(-length));

/** A device with new keys that proves them to `userId`, as Rev0 does. */
export const createSigningDevice = (userId: UserId, label = 'iPhone'): AddSigningDevice => {
  const version = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const curve = generateKeyPairSync('ed25519');
  // Node's types do not list the algorithm yet. Its keys behave as those of Ed25519 here.
  const lattice = generateKeyPairSync('ml-dsa-65' as 'ed25519');
  const keys = {
    keysMadeAt: 1_798_000_000,
    versionKey: Buffer.from(raw(version.publicKey, 64)).toString('base64'),
    sealKey: Buffer.concat([raw(curve.publicKey, 32), raw(lattice.publicKey, 1952)]).toString('base64'),
  };
  const statement = Buffer.from(signingDeviceStatement(userId, fingerprints(keys)));
  return {
    label,
    ...keys,
    proof: {
      version: sign('sha256', statement, { key: version.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64'),
      seal: Buffer.concat([
        sign(null, statement, curve.privateKey),
        sign(null, statement, lattice.privateKey),
      ]).toString('base64'),
    },
  };
};
