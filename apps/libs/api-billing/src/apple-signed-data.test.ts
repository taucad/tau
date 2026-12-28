import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { appleRootCertificate, AppleSignatureError, readAppleSignedData } from '#apple-signed-data.js';
import { createAppleSigner } from '#testing/apple-signing.fixture.js';

const signedDate = Date.parse('2026-12-26T00:00:00Z');

describe('readAppleSignedData', () => {
  it("should trust Apple's published root by default", () => {
    expect(new X509Certificate(appleRootCertificate).fingerprint256).toBe(
      '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79',
    );
  });

  it('should return the payload of data signed under the trusted root', async () => {
    const signer = await createAppleSigner();
    const jws = await signer.sign({ signedDate, transactionId: '1' });
    expect(readAppleSignedData(jws, signer.root)).toEqual({ signedDate, transactionId: '1' });
  });

  it("should refuse another root's data, Apple's root being the default", async () => {
    const signer = await createAppleSigner();
    const other = await createAppleSigner();
    const jws = await signer.sign({ signedDate });
    expect(() => readAppleSignedData(jws)).toThrow(AppleSignatureError);
    expect(() => readAppleSignedData(jws, other.root)).toThrow('do not lead to the trusted root');
  });

  it('should refuse a changed payload', async () => {
    const signer = await createAppleSigner();
    const signed = await signer.sign({ signedDate, quantity: 1 });
    const [header, , signature] = signed.split('.');
    const forged = Buffer.from(JSON.stringify({ signedDate, quantity: 9 })).toString('base64url');
    expect(() => readAppleSignedData(`${header}.${forged}.${signature}`, signer.root)).toThrow('signature');
  });

  it.each([{ leafMarker: false }, { intermediateMarker: false }])(
    'should refuse a chain without the App Store markers: %o',
    async (options) => {
      const signer = await createAppleSigner(options);
      const jws = await signer.sign({ signedDate });
      expect(() => readAppleSignedData(jws, signer.root)).toThrow('not for App Store data');
    },
  );

  it('should hold certificates to the time of signing, not to now', async () => {
    const signer = await createAppleSigner({ validUntil: new Date('2025-01-01T00:00:00Z') });
    const inTime = await signer.sign({ signedDate: Date.parse('2024-12-31T00:00:00Z') });
    const late = await signer.sign({ signedDate });
    expect(readAppleSignedData(inTime, signer.root)).toBeDefined();
    expect(() => readAppleSignedData(late, signer.root)).toThrow('not valid when the data was signed');
  });

  it.each(['', 'a.b', 'a.b.c', `${Buffer.from('{"alg":"none"}').toString('base64url')}.e30.`])(
    'should refuse what is not signed data: %j',
    (jws) => {
      expect(() => readAppleSignedData(jws)).toThrow(AppleSignatureError);
    },
  );
});
