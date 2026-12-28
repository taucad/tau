import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { inArray } from 'drizzle-orm';
import postgres from 'postgres';
import type { DatabaseService } from '@taucad/api-database';
import * as schema from '@taucad/api-database/schema';
import { userIdSchema } from '@taucad/types/user-id';
import { SigningDevicesService } from '#api/signing-devices/signing-devices.service.js';
import { addSigningDeviceSchema } from '#api/signing-devices/signing-devices.schema.js';
import { createSigningDevice } from '#api/signing-devices/signing-device.fixture.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

describe('SigningDevicesService', () => {
  const client = postgres(databaseUrl, { max: 2, onnotice: () => undefined });
  const database = drizzle(client, { schema });
  const service = new SigningDevicesService({ database } as unknown as DatabaseService);
  const owner = userIdSchema.parse(`user_${randomUUID()}`);
  const stranger = userIdSchema.parse(`user_${randomUUID()}`);

  beforeAll(async () => {
    await database.insert(schema.user).values(
      [owner, stranger].map((id) => ({
        id,
        name: 'Signer',
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
  });

  afterAll(async () => {
    await database.delete(schema.user).where(inArray(schema.user.id, [owner, stranger]));
    await client.end();
  });

  it('should add a device once, however often it asks, and show it to its account only', async () => {
    const device = addSigningDeviceSchema.parse(createSigningDevice(owner));

    const added = await service.add(owner, device);
    const again = await service.add(owner, device);

    expect(again).toEqual(added);
    expect(added).toMatchObject({ versionKey: device.versionKey, label: 'iPhone' });
    expect(added.removedAt).toBeUndefined();
    const listed = await service.list(owner);
    expect(listed.map(({ id }) => id)).toContain(added.id);
    expect(await service.list(stranger)).toEqual([]);
  });

  it('should refuse keys that are on another account', async () => {
    const device = createSigningDevice(owner);
    await service.add(owner, device);

    await expect(service.add(stranger, device)).rejects.toMatchObject({
      response: { code: 'SIGNING_DEVICE_NOT_PROVED' },
    });
  });

  it('should keep a removed device on the list and never take it back', async () => {
    const device = createSigningDevice(owner, 'Lost iPhone');
    const { id } = await service.add(owner, device);

    expect(await service.remove(stranger, id)).toBe(false);
    expect(await service.remove(owner, id)).toBe(true);
    expect(await service.remove(owner, id)).toBe(false);
    const listed = await service.list(owner);
    expect(listed.find((entry) => entry.id === id)?.removedAt).toBeDefined();
    await expect(service.add(owner, device)).rejects.toMatchObject({ response: { code: 'SIGNING_DEVICE_REMOVED' } });
  });
});
