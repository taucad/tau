import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import type { DatabaseService } from '@taucad/api-database';
import { apple } from 'better-auth/social-providers';
import { symmetricEncrypt } from 'better-auth/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authUserIdOf } from '#auth-identity.js';
import { appleClientSecret, appleProviderOptions, revokeAppleAuthorization } from '#config/apple-sign-in.js';
import type { AppleSignIn } from '#config/apple-sign-in.js';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const signIn: AppleSignIn = {
  clientId: 'new.tau.signin',
  teamId: 'TEAM123456',
  keyId: 'KEY1234567',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

const userId = authUserIdOf('user_1');

const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;

/** The one read the revocation makes, answering the stored Apple account row. */
const databaseWith = (rows: ReadonlyArray<{ readonly refreshToken: string }>): DatabaseService['database'] =>
  ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
  }) as unknown as DatabaseService['database'];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('appleClientSecret', () => {
  it('should sign the claims Apple asks for with the key', () => {
    const [header = '', claims = '', signature = ''] = appleClientSecret(signIn).split('.');

    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(claimsOf(`.${claims}`)).toMatchObject({
      iss: 'TEAM123456',
      sub: 'new.tau.signin',
      aud: 'https://appleid.apple.com',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: createPublicKey(signIn.privateKey), dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });

  it('should be signed afresh each time the provider reads it, however long the Machine has run', () => {
    vi.useFakeTimers();
    const provider = apple(appleProviderOptions(signIn));
    const first = claimsOf(String(provider.options.clientSecret));
    vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000);
    const later = claimsOf(String(provider.options.clientSecret));

    expect(Number(later['iat'])).toBeGreaterThan(Number(first['exp']));
  });
});

describe('revokeAppleAuthorization', () => {
  const secret = 'apple-sign-in-test-secret-32-characters';

  it("should send Apple the account's stored refresh token", async () => {
    const send = vi.fn(async (_url: string, _init: { body: URLSearchParams }) => new Response());
    vi.stubGlobal('fetch', send);
    const refreshToken = await symmetricEncrypt({ key: secret, data: 'apple-refresh-token' });

    await revokeAppleAuthorization(
      { database: databaseWith([{ refreshToken }]), secret, signIn, logger: { warn: vi.fn() } },
      userId,
    );

    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe('https://appleid.apple.com/auth/revoke');
    expect(init.body.get('token')).toBe('apple-refresh-token');
    expect(init.body.get('client_id')).toBe('new.tau.signin');
  });

  it('should send nothing for an account that never used Apple', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);

    await revokeAppleAuthorization({ database: databaseWith([]), secret, signIn, logger: { warn: vi.fn() } }, userId);

    expect(send).not.toHaveBeenCalled();
  });

  it('should let the deletion go on when Apple does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unreachable')));
    const warn = vi.fn();
    const refreshToken = await symmetricEncrypt({ key: secret, data: 'apple-refresh-token' });

    await revokeAppleAuthorization(
      { database: databaseWith([{ refreshToken }]), secret, signIn, logger: { warn } },
      userId,
    );

    expect(warn).toHaveBeenCalledOnce();
  });
});
