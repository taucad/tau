/* eslint-disable @typescript-eslint/naming-convention -- OIDC wire fields and environment keys keep their own case */
import { createSign, generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import type { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import type { DatabaseService } from '@taucad/api-database';
import type { EmailService } from '@taucad/api-email';
import { getBetterAuthConfig } from '#config/better-auth.config.js';
import { oidcUserInfo, resolveOidcProviders } from '#config/oidc-sign-in.js';

const frontendUrl = 'http://localhost:3000';
const clientId = 'client_test';
const clientSecret = 'test-client-secret';

const vendors = {
  chatgpt: {
    issuer: 'https://auth.openai.com',
    environment: { CHATGPT_CLIENT_ID: clientId, CHATGPT_CLIENT_SECRET: clientSecret },
    signingAlgorithm: 'RS256',
  },
  claude: {
    issuer: 'https://identity.anthropic.com/users',
    environment: { CLAUDE_CLIENT_ID: clientId, CLAUDE_CLIENT_SECRET: clientSecret },
    signingAlgorithm: 'ES256',
  },
} as const;
type VendorId = keyof typeof vendors;
const vendorIds: VendorId[] = ['chatgpt', 'claude'];

const keyPairs = {
  RS256: generateKeyPairSync('rsa', { modulusLength: 2048 }),
  ES256: generateKeyPairSync('ec', { namedCurve: 'P-256' }),
};
const keyId = 'test-key';

const base64url = (value: string): string => Buffer.from(value).toString('base64url');

const signIdToken = (vendorId: VendorId, claims: Record<string, unknown>, key?: KeyObject): string => {
  const { signingAlgorithm } = vendors[vendorId];
  const header = base64url(JSON.stringify({ alg: signingAlgorithm, kid: keyId, typ: 'JWT' }));
  const payload = base64url(JSON.stringify(claims));
  const signature = createSign('SHA256')
    .update(`${header}.${payload}`)
    .sign({ key: key ?? keyPairs[signingAlgorithm].privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${payload}.${signature.toString('base64url')}`;
};

const verifiedClaims = (vendorId: VendorId, nonce: string): Record<string, unknown> => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: vendors[vendorId].issuer,
    aud: clientId,
    sub: 'subject-1',
    iat: now,
    exp: now + 300,
    nonce,
    email: 'person@example.test',
    email_verified: true,
    name: 'A Person',
  };
};

const createConfigService = (values: Record<string, string>): ConfigService<Environment, true> => {
  const all = new Map<string, unknown>(
    Object.entries({
      AUTH_SECRET: 'test-secret-test-secret-test-secret',
      AUTH_URL: 'http://localhost:4000',
      TAU_FRONTEND_URL: frontendUrl,
      ADDITIONAL_CORS_ORIGINS: [],
      TAU_AUTH_ALLOWED_EMAIL_DOMAINS: [],
      GITHUB_CLIENT_ID: 'github-id',
      GITHUB_CLIENT_SECRET: 'github-secret',
      ...values,
    }),
  );
  return { get: (key: string) => all.get(key) } as unknown as ConfigService<Environment, true>;
};

const discoveryDocumentOf = (issuer: string) => ({
  issuer,
  authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`,
  jwks_uri: `${issuer}/jwks.json`,
});

type TokenRequest = { readonly authorization: string | undefined; readonly body: URLSearchParams };

/** Stands in for one vendor. The token endpoint answers with the ID token built from the request's nonce. */
const stubVendor = (vendorId: VendorId, idToken: (nonce: string) => string | undefined) => {
  const { issuer, signingAlgorithm } = vendors[vendorId];
  const tokenRequests: TokenRequest[] = [];
  const seen = { nonce: '' };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    switch (request.url) {
      case `${issuer}/.well-known/openid-configuration`: {
        return Response.json(discoveryDocumentOf(issuer));
      }
      case `${issuer}/jwks.json`: {
        const jwk = keyPairs[signingAlgorithm].publicKey.export({ format: 'jwk' });
        return Response.json({ keys: [{ ...jwk, kid: keyId, alg: signingAlgorithm, use: 'sig' }] });
      }
      case `${issuer}/token`: {
        tokenRequests.push({
          authorization: request.headers.get('authorization') ?? undefined,
          body: new URLSearchParams(await request.text()),
        });
        return Response.json({
          access_token: 'access-token',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken(seen.nonce),
        });
      }
      default: {
        throw new Error(`Unexpected request to ${request.url}`);
      }
    }
  });
  return { tokenRequests, seen };
};

const createAuth = async (vendorId: VendorId) => {
  const store: Record<string, Array<Record<string, unknown>>> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    apikey: [],
  };
  const configService = createConfigService(vendors[vendorId].environment);
  const config = getBetterAuthConfig({
    databaseService: {} as unknown as DatabaseService,
    configService,
    oidcProviders: await resolveOidcProviders(configService),
    emailService: { sendVerification: vi.fn().mockResolvedValue(undefined) } as unknown as EmailService,
  });
  return { store, auth: betterAuth({ ...config, database: memoryAdapter(store) }) };
};

const cookiesFrom = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

/* Better Auth's in-memory limiter is shared in the process, so each sign-in comes from its own address. */
let clients = 0;

/** Starts a sign-in, then returns to the callback as the vendor would. */
const signIn = async (
  vendorId: VendorId,
  idToken: (nonce: string) => string | undefined,
  options: { readonly iss?: string; readonly existingUser?: Record<string, unknown> } = {},
) => {
  const vendor = stubVendor(vendorId, idToken);
  const { auth, store } = await createAuth(vendorId);
  if (options.existingUser) {
    store['user']?.push(options.existingUser);
  }
  clients += 1;
  const client = `198.51.100.${clients}`;
  const start = await auth.handler(
    new Request('http://localhost:4000/v1/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: frontendUrl, 'x-forwarded-for': client },
      body: JSON.stringify({ provider: vendorId, callbackURL: `${frontendUrl}/` }),
    }),
  );
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const authorize = new URL(url);
  vendor.seen.nonce = authorize.searchParams.get('nonce') ?? '';

  const query = new URLSearchParams({ code: 'test-code', state: authorize.searchParams.get('state') ?? '' });
  // An empty `iss` stands for a callback without one.
  const iss = options.iss ?? vendors[vendorId].issuer;
  if (iss !== '') {
    query.set('iss', iss);
  }
  const callback = await auth.handler(
    new Request(`http://localhost:4000/v1/auth/callback/${vendorId}?${query.toString()}`, {
      headers: { cookie: cookiesFrom(start), 'x-forwarded-for': client },
    }),
  );
  return { authorize, callback, store, tokenRequests: vendor.tokenRequests };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveOidcProviders', () => {
  it('should ask no vendor anything when no client is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(resolveOidcProviders(createConfigService({}))).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should send no secret for a public ChatGPT client', async () => {
    stubVendor('chatgpt', () => undefined);

    const [provider] = await resolveOidcProviders(createConfigService({ CHATGPT_CLIENT_ID: clientId }));

    expect(provider?.clientSecret).toBeUndefined();
    expect(provider?.tokenEndpointAuth).toEqual({ method: 'none' });
  });

  it('should keep a provider whose discovery answers on a retry', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockImplementation(async () => Response.json(discoveryDocumentOf(vendors.claude.issuer)));
    vi.stubGlobal('fetch', fetchMock);

    await expect(resolveOidcProviders(createConfigService(vendors.claude.environment))).resolves.toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'fails',
      async () => {
        throw new Error('timeout');
      },
    ],
    ['answers with an error', async () => new Response('unavailable', { status: 503 })],
    ['names another issuer', async () => Response.json(discoveryDocumentOf('https://evil.test'))],
  ])('should boot without a provider whose discovery %s every time', async (_label, answer) => {
    const fetchMock = vi.fn().mockImplementation(answer);
    vi.stubGlobal('fetch', fetchMock);

    await expect(resolveOidcProviders(createConfigService(vendors.claude.environment))).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('oidcUserInfo', () => {
  const unsigned = (claims: Record<string, unknown>) => ({
    idToken: `${base64url('{}')}.${base64url(JSON.stringify(claims))}.signature`,
  });
  const identity = { sub: 'subject-1', email: 'a@example.test', email_verified: true };

  it('should map a verified identity', () => {
    expect(oidcUserInfo(unsigned({ ...identity, picture: 'https://p.test/a' }))).toEqual({
      id: 'subject-1',
      sub: 'subject-1',
      email: 'a@example.test',
      emailVerified: true,
      name: '',
      image: 'https://p.test/a',
    });
  });

  it.each([
    ['no ID token', {}],
    ['a malformed ID token', { idToken: 'not-a-jwt' }],
    ['an unverified email', unsigned({ ...identity, email_verified: false })],
    ['a missing verification claim', unsigned({ ...identity, email_verified: undefined })],
    ['no email', unsigned({ ...identity, email: undefined })],
    ['no subject', unsigned({ ...identity, sub: undefined })],
    ['an email that lowercases to another one', unsigned({ ...identity, email: '\u212Aim@example.test' })],
  ])('should refuse %s', (_label, tokens: { idToken?: string }) => {
    expect(oidcUserInfo(tokens)).toBeNull();
  });
});

describe.each(vendorIds)('sign in with %s', (vendorId) => {
  const { issuer } = vendors[vendorId];

  it('should sign a verified person in through the exact callback, with PKCE and a nonce', async () => {
    const { authorize, callback, store, tokenRequests } = await signIn(vendorId, (nonce) =>
      signIdToken(vendorId, verifiedClaims(vendorId, nonce)),
    );

    expect(authorize.href.startsWith(`${issuer}/authorize?`)).toBe(true);
    expect(authorize.searchParams.get('redirect_uri')).toBe(`http://localhost:4000/v1/auth/callback/${vendorId}`);
    expect(authorize.searchParams.get('scope')).toBe('openid profile email');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('nonce')).toBeTruthy();

    expect(callback.headers.get('location')).toBe(`${frontendUrl}/`);
    expect(cookiesFrom(callback)).toContain('tau.session_token=');
    expect(tokenRequests[0]?.body.get('code_verifier')).toBeTruthy();
    expect(store['account']).toEqual([expect.objectContaining({ providerId: vendorId, accountId: 'subject-1' })]);
    expect(store['user']).toEqual([expect.objectContaining({ email: 'person@example.test', emailVerified: true })]);
  });

  it.each([
    ['the nonce is not the one sent', () => signIdToken(vendorId, verifiedClaims(vendorId, 'another-nonce'))],
    [
      'another key signed the ID token',
      (nonce: string) =>
        signIdToken(
          vendorId,
          verifiedClaims(vendorId, nonce),
          vendorId === 'claude'
            ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
            : generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
        ),
    ],
    [
      'the ID token is for another client',
      (nonce: string) => signIdToken(vendorId, { ...verifiedClaims(vendorId, nonce), aud: 'client_other' }),
    ],
    [
      'the email is not verified',
      (nonce: string) => signIdToken(vendorId, { ...verifiedClaims(vendorId, nonce), email_verified: undefined }),
    ],
    ['there is no ID token', () => undefined],
  ])('should write nothing when %s', async (_label, idToken) => {
    const { callback, store } = await signIn(vendorId, idToken);

    expect(callback.headers.get('location')).toContain('error=');
    expect(cookiesFrom(callback)).not.toContain('tau.session_token=');
    expect(store).toMatchObject({ user: [], account: [], session: [] });
  });

  it('should not attach to an existing account through an unverified email', async () => {
    const { store } = await signIn(
      vendorId,
      (nonce) => signIdToken(vendorId, { ...verifiedClaims(vendorId, nonce), email_verified: false }),
      {
        existingUser: {
          id: 'user_existing',
          email: 'person@example.test',
          emailVerified: true,
          name: 'Existing',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );

    expect(store).toMatchObject({ account: [], session: [] });
  });
});

describe('what each vendor asks for', () => {
  it('should send the ChatGPT secret as HTTP Basic', async () => {
    const { tokenRequests } = await signIn('chatgpt', (nonce) =>
      signIdToken('chatgpt', verifiedClaims('chatgpt', nonce)),
    );

    expect(tokenRequests[0]?.authorization).toBe(
      `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    );
    expect(tokenRequests[0]?.body.get('client_secret')).toBeNull();
  });

  it('should send the Claude secret in the body and no Basic header', async () => {
    const { tokenRequests } = await signIn('claude', (nonce) => signIdToken('claude', verifiedClaims('claude', nonce)));

    expect(tokenRequests[0]?.authorization).toBeUndefined();
    expect(tokenRequests[0]?.body.get('client_secret')).toBe(clientSecret);
  });

  it.each([
    ['no', ''],
    ['another', 'https://evil.test'],
  ])('should stop a Claude callback with %s issuer before asking for tokens', async (_label, iss) => {
    const { callback, store, tokenRequests } = await signIn(
      'claude',
      (nonce) => signIdToken('claude', verifiedClaims('claude', nonce)),
      { iss },
    );

    expect(callback.headers.get('location')).toBe(`${frontendUrl}/auth/sign-in?error=issuer_mismatch`);
    expect(tokenRequests).toEqual([]);
    expect(store).toMatchObject({ user: [], account: [], session: [] });
  });
});
