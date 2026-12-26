// oxlint-disable-next-line import-x/no-unassigned-import -- `@peculiar/x509` needs the polyfill before it loads
import 'reflect-metadata';
import { BasicConstraintsExtension, Extension, X509CertificateGenerator } from '@peculiar/x509';
import type { X509Certificate } from '@peculiar/x509';
import { webcrypto } from 'node:crypto';

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
/** An extension whose presence is all that counts, as Apple's markers are: an ASN.1 NULL. */
const marker = (oid: string): Extension => new Extension(oid, false, new Uint8Array([5, 0]));

/** A stand-in for Apple: its own root, and data signed as the App Store signs it. */
export type AppleSigner = {
  readonly root: Uint8Array<ArrayBuffer>;
  sign(payload: Record<string, unknown>): Promise<string>;
};

/**
 * Makes a signing chain shaped like Apple's.
 *
 * @param options - `leafMarker` and `intermediateMarker` leave Apple's marker out when false; `validUntil` ends the
 *   leaf's validity.
 * @returns The root to trust and a function that signs payloads.
 */
export async function createAppleSigner(
  options: { leafMarker?: boolean; intermediateMarker?: boolean; validUntil?: Date } = {},
): Promise<AppleSigner> {
  const keys = async (): Promise<webcrypto.CryptoKeyPair> =>
    webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const [rootKeys, intermediateKeys, leafKeys] = await Promise.all([keys(), keys(), keys()]);
  const notBefore = new Date('2024-01-01T00:00:00Z');
  const notAfter = new Date('2044-01-01T00:00:00Z');
  const issue = async (input: {
    subject: string;
    issuer: string;
    publicKey: webcrypto.CryptoKey;
    signingKey: webcrypto.CryptoKey;
    notAfter: Date;
    extensions: Extension[];
  }): Promise<X509Certificate> => X509CertificateGenerator.create({ ...input, notBefore, signingAlgorithm: algorithm });
  const root = await issue({
    subject: 'CN=Test Root',
    issuer: 'CN=Test Root',
    publicKey: rootKeys.publicKey,
    signingKey: rootKeys.privateKey,
    notAfter,
    extensions: [new BasicConstraintsExtension(true, undefined, true)],
  });
  const intermediate = await issue({
    subject: 'CN=Test Intermediate',
    issuer: 'CN=Test Root',
    publicKey: intermediateKeys.publicKey,
    signingKey: rootKeys.privateKey,
    notAfter,
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      ...(options.intermediateMarker === false ? [] : [marker('1.2.840.113635.100.6.2.1')]),
    ],
  });
  const leaf = await issue({
    subject: 'CN=Test App Store',
    issuer: 'CN=Test Intermediate',
    publicKey: leafKeys.publicKey,
    signingKey: intermediateKeys.privateKey,
    notAfter: options.validUntil ?? notAfter,
    extensions: options.leafMarker === false ? [] : [marker('1.2.840.113635.100.6.11.1')],
  });
  const base64 = (certificate: X509Certificate): string => Buffer.from(certificate.rawData).toString('base64');
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'ES256', x5c: [leaf, intermediate, root].map((certificate) => base64(certificate)) });
  return {
    root: new Uint8Array(root.rawData),
    async sign(payload) {
      const content = `${header}.${encode(payload)}`;
      const signature = await webcrypto.subtle.sign(algorithm, leafKeys.privateKey, Buffer.from(content));
      return `${content}.${Buffer.from(signature).toString('base64url')}`;
    },
  };
}
