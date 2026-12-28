import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import process from 'node:process';
import { HttpException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseService } from '@taucad/api-database';
import * as schema from '@taucad/api-database/schema';
import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import { userIdSchema } from '@taucad/types/user-id';
import type { GithubSigningKey } from '#api/github/github-signing-keys.schema.js';
import { githubSigningKeySchema } from '#api/github/github-signing-keys.schema.js';
import { GithubSigningKeysService } from '#api/github/github-signing-keys.service.js';
import type { GithubService } from '#api/github/github.service.js';
import { SigningDevicesService } from '#api/signing-devices/signing-devices.service.js';
import { githubSigningKeyStatement } from '#api/signing-devices/signing-keys.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

type Call = Readonly<{ method?: string; body?: unknown }>;

/** The keys of one GitHub account, answering as GitHub does. */
class Account {
  public readonly keys = new Map<
    number,
    { id: number; name: string; key_id: string; emails: Array<Record<string, unknown>> }
  >();
  public allowed = true;
  public verified = true;
  public isDown = false;
  /** What happens while GitHub adds a key. */
  public meanwhile: () => Promise<void> = async () => undefined;
  public next = 1;
  public readonly answer = async (_token: string, path: string, { method = 'GET', body }: Call = {}) => {
    if (this.isDown) {
      throw new HttpException({ code: 'GITHUB_UPSTREAM_UNAVAILABLE' }, 502);
    }
    if (!this.allowed) {
      throw new HttpException({ code: 'GITHUB_ACCESS_REFUSED' }, 403);
    }
    const id = Number(/\/(\d+)$/u.exec(path)?.[1]);
    if (method === 'POST') {
      const { name, armored_public_key: certificate } = body as { name: string; armored_public_key: string };
      const keyId = certificate.split('\n')[2]?.toUpperCase() ?? '';
      if ([...this.keys.values()].some((key) => key.key_id === keyId)) {
        throw new HttpException({ code: 'GITHUB_UPSTREAM_FAILED', status: 422 }, 502);
      }
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub's name.
      const key = { id: this.next, name, key_id: keyId, emails: [{ email: 'ada', verified: this.verified }] };
      this.next += 1;
      this.keys.set(key.id, key);
      await this.meanwhile();
      return key;
    }
    if (Number.isNaN(id)) {
      return [...this.keys.values()];
    }
    const key = this.keys.get(id);
    if (!key) {
      throw new HttpException({ code: 'GITHUB_NOT_FOUND_OR_DENIED' }, 404);
    }
    if (method === 'DELETE') {
      this.keys.delete(id);
      return undefined;
    }
    return key;
  };
}

describe('GithubSigningKeysService', () => {
  const client = postgres(databaseUrl, { max: 4, onnotice: () => undefined });
  const database = drizzle(client, { schema });
  const databaseService = { database } as unknown as DatabaseService;
  const owner = userIdSchema.parse(`user_${randomUUID()}`);

  beforeAll(async () => {
    await database.insert(schema.user).values({
      id: owner,
      name: 'Signer',
      email: `${owner}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterAll(async () => {
    await database.delete(schema.user).where(eq(schema.user.id, owner));
    await client.end();
  });

  let subject = 1;
  const connect = async () => {
    const connectionId = githubConnectionIdSchema.parse(randomUUID());
    const githubSubject = subject;
    subject += 1;
    await database.insert(schema.githubConnection).values({
      id: connectionId,
      userId: owner,
      githubSubject,
      login: 'ada',
      accessToken: 'sealed',
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      keyVersion: 1,
    });
    const account = new Account();
    const github = { token: async () => ({ accessToken: 'token' }), asPerson: account.answer };
    const service = new GithubSigningKeysService(databaseService, github as unknown as GithubService);
    return { connectionId, githubSubject, account, service };
  };

  /** A listed device, and what it asks for. */
  const listDevice = async () => {
    const deviceId = randomBytes(32).toString('hex');
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await database.insert(schema.signingDevice).values({
      id: deviceId,
      userId: owner,
      label: 'iPhone',
      keysMadeAt: 1,
      versionFingerprint: randomBytes(20).toString('hex'),
      versionKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-64).toString('base64'),
      sealKey: '',
    });
    const wanted = (githubSubject: number, again?: boolean): GithubSigningKey => {
      const fingerprint = randomBytes(20).toString('hex');
      const certificate = `-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n${fingerprint.slice(-16)}\n-----END PGP PUBLIC KEY BLOCK-----\n`;
      const statement = githubSigningKeyStatement({ userId: owner, githubSubject, fingerprint, certificate });
      const voucher = sign('sha256', Buffer.from(statement), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return githubSigningKeySchema.parse({
        device: deviceId,
        fingerprint,
        certificate,
        voucher: voucher.toString('base64'),
        again,
      });
    };
    return { deviceId, wanted };
  };

  const remove = async (service: GithubSigningKeysService, deviceId: string): Promise<void> => {
    await new SigningDevicesService(databaseService).remove(owner, deviceId);
    await service.forgetDevice(owner, deviceId);
  };

  it('should name both accounts and the exact certificate in the statement a device signs', () => {
    const certificate = 'certificate';
    const digest = createHash('sha256').update(certificate).digest('hex');
    expect(githubSigningKeyStatement({ userId: owner, githubSubject: 7, fingerprint: 'ab', certificate })).toBe(
      `Tau GitHub signing key 1\naccount ${owner}\ngithub 7\nkey ab\ncertificate ${digest}\n`,
    );
  });

  it('should add a key once, however often the device asks', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const key = wanted(githubSubject);

    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'on' });
    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'on' });
    expect([...account.keys.values()].map(({ name }) => name)).toEqual(['Rev0 on iPhone']);
  });

  it('should refuse a key that is vouched for on another GitHub account, or by nobody', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const refused = { response: { code: 'GITHUB_SIGNING_KEY_NOT_PROVED' } };

    await expect(service.put(owner, connectionId, wanted(githubSubject + 1000))).rejects.toMatchObject(refused);
    const changed = { ...wanted(githubSubject), certificate: wanted(githubSubject).certificate };
    await expect(service.put(owner, connectionId, changed)).rejects.toMatchObject(refused);
    expect(account.keys.size).toBe(0);
  });

  it('should take back a key that is not the one that was named', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const answer = service.put(owner, connectionId, wanted(githubSubject));
    account.meanwhile = async () => {
      for (const key of account.keys.values()) {
        key.key_id = '0000000000000000';
      }
    };

    await expect(answer).rejects.toMatchObject({ response: { code: 'GITHUB_SIGNING_KEY_NOT_PROVED' } });
    expect(account.keys.size).toBe(0);
  });

  it('should say what is missing before a signature can show as verified', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const key = wanted(githubSubject);

    account.allowed = false;
    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'permission' });
    account.allowed = true;
    account.verified = false;
    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'address' });
  });

  it('should leave a key off that the person deleted, until they ask for it', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const key = wanted(githubSubject);
    await service.put(owner, connectionId, key);
    account.keys.clear();

    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'deleted' });
    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'deleted' });
    expect(account.keys.size).toBe(0);
    expect(await service.put(owner, connectionId, { ...key, again: true })).toEqual({ state: 'on' });
    expect(account.keys.size).toBe(1);
  });

  it('should exchange a key when the device has a new one', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    await service.put(owner, connectionId, wanted(githubSubject));
    const next = wanted(githubSubject);
    await service.put(owner, connectionId, next);

    expect([...account.keys.values()].map(({ key_id: id }) => id.toLowerCase())).toEqual([next.fingerprint.slice(-16)]);
  });

  it('should find a key again whose number was never heard', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { wanted } = await listDevice();
    const key = wanted(githubSubject);
    account.meanwhile = async () => {
      throw new HttpException({ code: 'GITHUB_UPSTREAM_UNAVAILABLE' }, 502);
    };
    await expect(service.put(owner, connectionId, key)).rejects.toBeInstanceOf(HttpException);

    expect(await service.put(owner, connectionId, key)).toEqual({ state: 'on' });
    expect(account.keys.size).toBe(1);
  });

  it('should take the key of a removed device away, and of all devices when the account is disconnected', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const [lost, kept] = [await listDevice(), await listDevice()];
    await service.put(owner, connectionId, lost.wanted(githubSubject));
    await service.put(owner, connectionId, kept.wanted(githubSubject));

    await remove(service, lost.deviceId);
    expect(account.keys.size).toBe(1);
    await expect(service.put(owner, connectionId, lost.wanted(githubSubject))).rejects.toMatchObject({
      response: { code: 'SIGNING_DEVICE_REMOVED' },
    });
    await service.forgetConnection(owner, connectionId);
    expect(account.keys.size).toBe(0);
  });

  it('should take a key back that was added while its device was removed', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const { deviceId, wanted } = await listDevice();
    account.meanwhile = async () => {
      await new SigningDevicesService(databaseService).remove(owner, deviceId);
    };

    await expect(service.put(owner, connectionId, wanted(githubSubject))).rejects.toMatchObject({
      response: { code: 'SIGNING_DEVICE_REMOVED' },
    });
    expect(account.keys.size).toBe(0);
  });

  it('should finish a removal that GitHub did not answer when another device asks', async () => {
    const { connectionId, githubSubject, account, service } = await connect();
    const [lost, kept] = [await listDevice(), await listDevice()];
    await service.put(owner, connectionId, lost.wanted(githubSubject));
    account.isDown = true;
    await remove(service, lost.deviceId);
    expect(account.keys.size).toBe(1);

    account.isDown = false;
    const next = kept.wanted(githubSubject);
    await service.put(owner, connectionId, next);
    expect([...account.keys.values()].map(({ key_id: id }) => id.toLowerCase())).toEqual([next.fingerprint.slice(-16)]);
  });
});
