/**
 * The two public keys of a signing device: their OpenPGP fingerprints, and whether the device holds the private halves.
 * The forms are those of `libs/git-engine/signing`, which makes and reads the signatures themselves.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { UserId } from '@taucad/types/user-id';
import type { AddSigningDevice } from '#api/signing-devices/signing-devices.schema.js';

const ed25519Length = 32;
const ed25519SignatureLength = 64;

/* What comes before the raw key in a SubjectPublicKeyInfo of each kind. */
const p256Prefix = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');
const ed25519Prefix = Buffer.from('302a300506032b6570032100', 'hex');
const mlDsa65Prefix = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

/* What an OpenPGP key packet says between its time and its key. */
const versionKeyHeader = Buffer.from('13082a8648ce3d030107020304', 'hex');
const sealKeyHeader = Buffer.from('1e000007c0', 'hex');

export type SigningKeys = Pick<AddSigningDevice, 'keysMadeAt' | 'versionKey' | 'sealKey'>;

export type Fingerprints = {
  /** Of an OpenPGP version 4 key (RFC 9580, section 5.5.4.2). */
  readonly version: string;
  /** Of an OpenPGP version 6 key (section 5.5.4.3), with the algorithm of RFC 9980. */
  readonly seal: string;
};

const uint = (value: number, length: 2 | 4): Uint8Array<ArrayBuffer> => {
  const out = Buffer.alloc(length);
  out.writeUIntBE(value, 0, length);
  return out;
};

export const fingerprints = (keys: SigningKeys): Fingerprints => {
  const madeAt = uint(keys.keysMadeAt, 4);
  const version = Buffer.concat([Buffer.of(4), madeAt, versionKeyHeader, Buffer.from(keys.versionKey, 'base64')]);
  const seal = Buffer.concat([Buffer.of(6), madeAt, sealKeyHeader, Buffer.from(keys.sealKey, 'base64')]);
  return {
    // SHA-1 because version 4 of OpenPGP names keys so. The device's id is the other one.
    version: createHash('sha1').update(Buffer.of(0x99)).update(uint(version.length, 2)).update(version).digest('hex'),
    seal: createHash('sha256').update(Buffer.of(0x9b)).update(uint(seal.length, 4)).update(seal).digest('hex'),
  };
};

/**
 * What a device signs with each key to join an account. It names the account, so nobody can pass off another person's
 * public keys as their own. It can be no OpenPGP signature's input: those of versions end in a binary trailer, and those
 * of seals are 64 bytes long.
 */
export const signingDeviceStatement = (userId: UserId, { version, seal }: Fingerprints): string =>
  `Tau signing device 1\naccount ${userId}\nversion-key ${version}\nseal-key ${seal}\n`;

const publicKey = (prefix: Uint8Array<ArrayBuffer>, raw: Uint8Array<ArrayBuffer>): KeyObject =>
  createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });

/** Whether all three private keys signed the statement for this account. */
export const holdsKeys = (userId: UserId, device: AddSigningDevice): boolean => {
  const statement = Buffer.from(signingDeviceStatement(userId, fingerprints(device)));
  const sealKey = Buffer.from(device.sealKey, 'base64');
  const seal = Buffer.from(device.proof.seal, 'base64');
  try {
    return (
      verify(
        'sha256',
        statement,
        { key: publicKey(p256Prefix, Buffer.from(device.versionKey, 'base64')), dsaEncoding: 'ieee-p1363' },
        Buffer.from(device.proof.version, 'base64'),
      ) &&
      verify(
        null,
        statement,
        publicKey(ed25519Prefix, sealKey.subarray(0, ed25519Length)),
        seal.subarray(0, ed25519SignatureLength),
      ) &&
      verify(
        null,
        statement,
        publicKey(mlDsa65Prefix, sealKey.subarray(ed25519Length)),
        seal.subarray(ed25519SignatureLength),
      )
    );
  } catch {
    // Bytes that are no key: a point off the curve, for one.
    return false;
  }
};

/**
 * What a listed device signs with its key of versions to vouch for the key it uses for one GitHub account. It names both
 * accounts and the exact certificate, so that neither can be exchanged.
 */
export const githubSigningKeyStatement = (
  key: Readonly<{ userId: UserId; githubSubject: number; fingerprint: string; certificate: string }>,
): string => {
  const certificate = createHash('sha256').update(key.certificate).digest('hex');
  return `Tau GitHub signing key 1\naccount ${key.userId}\ngithub ${key.githubSubject}\nkey ${key.fingerprint}\ncertificate ${certificate}\n`;
};

/** Whether the device with this key of versions signed the statement. */
export const vouches = (versionKey: string, statement: string, voucher: string): boolean => {
  try {
    return verify(
      'sha256',
      Buffer.from(statement),
      { key: publicKey(p256Prefix, Buffer.from(versionKey, 'base64')), dsaEncoding: 'ieee-p1363' },
      Buffer.from(voucher, 'base64'),
    );
  } catch {
    return false;
  }
};
