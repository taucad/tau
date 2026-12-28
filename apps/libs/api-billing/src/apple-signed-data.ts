// oxlint-disable-next-line import-x/no-unassigned-import -- `@peculiar/x509` needs the polyfill before it loads
import 'reflect-metadata';
import { X509Certificate as DecodedCertificate } from '@peculiar/x509';
import { verify, X509Certificate } from 'node:crypto';
import { z } from 'zod';

/** Apple Root CA - G3, https://www.apple.com/certificateauthority/AppleRootCA-G3.cer, valid until 2039-04-30. */
export const appleRootCertificate: Uint8Array<ArrayBuffer> = Buffer.from(
  'MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==',
  'base64',
);

/** Apple marks the certificates that may sign App Store data, and the authority that issues them, with these. */
const appStoreSigningExtension = '1.2.840.113635.100.6.11.1';
const appleIntermediateExtension = '1.2.840.113635.100.6.2.1';

/** Apple's clock and a certificate's dates may disagree by this much, as in Apple's own library. */
const maximumClockSkew = 60_000;

const headerSchema = z.object({ alg: z.literal('ES256'), x5c: z.array(z.base64()).length(3) });
const signedDateSchema = z.looseObject({ signedDate: z.number().int().positive() });

/** The data is not Apple's: its shape, its certificates or its signature do not hold. */
export class AppleSignatureError extends Error {
  public constructor(reason: string, options?: ErrorOptions) {
    super(`Apple signed data refused: ${reason}`, options);
    this.name = 'AppleSignatureError';
  }
}

const decodePart = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

const holdsExtension = (certificate: X509Certificate, extension: string): boolean =>
  new DecodedCertificate(new Uint8Array(certificate.raw)).getExtension(extension) !== null;

const wasValidAt = (certificate: X509Certificate, time: number): boolean =>
  new Date(certificate.validFrom).getTime() <= time + maximumClockSkew &&
  new Date(certificate.validTo).getTime() >= time - maximumClockSkew;

/**
 * Reads a JWS that Apple signed: a StoreKit transaction or an App Store server notification.
 *
 * The steps are those of Apple's own server library: the chain leads to Apple's root, both certificates carry Apple's
 * markers, and the leaf's key made the signature. Certificates are held to the time of signing, not to now, because a
 * phone may offer an unfinished purchase long after the certificate that signed it has expired. Apple's library is not
 * used because it rests on `jsrsasign`, which is no longer maintained.
 *
 * @param jws - The compact serialization, as the phone or Apple sent it.
 * @param trustedRoot - The root certificate in DER form.
 * @returns The payload, whose own fields the caller still checks.
 * @throws AppleSignatureError when any step fails.
 */
export const readAppleSignedData = (
  jws: string,
  trustedRoot: Uint8Array<ArrayBuffer> = appleRootCertificate,
): unknown => {
  const parts = jws.split('.');
  const [header, payload, signature] = parts;
  if (parts.length !== 3 || header === undefined || payload === undefined || signature === undefined) {
    throw new AppleSignatureError('not a compact JWS');
  }
  try {
    const { x5c } = headerSchema.parse(decodePart(header));
    const [leaf, intermediate] = x5c.map((certificate) => new X509Certificate(Buffer.from(certificate, 'base64')));
    const root = new X509Certificate(trustedRoot);
    if (leaf === undefined || intermediate === undefined) {
      throw new AppleSignatureError('incomplete certificate chain');
    }
    if (
      !intermediate.ca ||
      !intermediate.checkIssued(root) ||
      !intermediate.verify(root.publicKey) ||
      !leaf.checkIssued(intermediate) ||
      !leaf.verify(intermediate.publicKey)
    ) {
      throw new AppleSignatureError('certificates do not lead to the trusted root');
    }
    if (!holdsExtension(leaf, appStoreSigningExtension) || !holdsExtension(intermediate, appleIntermediateExtension)) {
      throw new AppleSignatureError('certificates are not for App Store data');
    }
    const signed = verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
    if (leaf.publicKey.asymmetricKeyType !== 'ec' || !signed) {
      throw new AppleSignatureError('signature does not match');
    }
    const content = signedDateSchema.parse(decodePart(payload));
    if (![leaf, intermediate, root].every((certificate) => wasValidAt(certificate, content.signedDate))) {
      throw new AppleSignatureError('a certificate was not valid when the data was signed');
    }
    return content;
  } catch (error) {
    throw error instanceof AppleSignatureError ? error : new AppleSignatureError('malformed', { cause: error });
  }
};
