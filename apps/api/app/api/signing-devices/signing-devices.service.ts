import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { DatabaseService } from '@taucad/api-database';
import { signingDevice } from '@taucad/api-database/schema';
import { Span } from '@taucad/api-observability';
import type { UserId } from '@taucad/types/user-id';
import type { AddSigningDevice, SigningDevice } from '#api/signing-devices/signing-devices.schema.js';
import { fingerprints, holdsKeys } from '#api/signing-devices/signing-keys.js';

/** Far more than a person has, and few enough that a device can hold the list. */
const mostDevices = 100;

const answer = (row: typeof signingDevice.$inferSelect): SigningDevice => ({
  id: row.id,
  label: row.label,
  keysMadeAt: row.keysMadeAt,
  versionKey: row.versionKey,
  sealKey: row.sealKey,
  addedAt: row.addedAt.toISOString(),
  ...(row.removedAt && { removedAt: row.removedAt.toISOString() }),
});

/** The account's list of signing devices: whose signatures count as this person's. */
@Injectable()
export class SigningDevicesService {
  public constructor(private readonly databaseService: DatabaseService) {}

  /** Removed ones included, newest first: their signatures must be told apart from a stranger's. */
  @Span()
  public async list(userId: UserId): Promise<SigningDevice[]> {
    const rows = await this.databaseService.database
      .select()
      .from(signingDevice)
      .where(eq(signingDevice.userId, userId))
      .orderBy(desc(signingDevice.addedAt));
    return rows.map((row) => answer(row));
  }

  /** Adds a device that proves it holds its private keys. The same device may ask again, and gets the same answer. */
  @Span()
  public async add(userId: UserId, device: AddSigningDevice): Promise<SigningDevice> {
    if (!holdsKeys(userId, device)) {
      throw new BadRequestException({
        code: 'SIGNING_DEVICE_NOT_PROVED',
        message: 'The device did not prove that it holds these keys.',
      });
    }
    const { version, seal } = fingerprints(device);
    const { database } = this.databaseService;
    const [listed] = await database
      .select({ devices: count() })
      .from(signingDevice)
      .where(eq(signingDevice.userId, userId));
    if ((listed?.devices ?? 0) < mostDevices) {
      await database
        .insert(signingDevice)
        .values({
          id: seal,
          userId,
          label: device.label,
          keysMadeAt: device.keysMadeAt,
          versionFingerprint: version,
          versionKey: device.versionKey,
          sealKey: device.sealKey,
        })
        .onConflictDoNothing();
    }
    const [row] = await database
      .select()
      .from(signingDevice)
      .where(and(eq(signingDevice.id, seal), eq(signingDevice.userId, userId)));
    if (row?.removedAt) {
      throw new ConflictException({
        code: 'SIGNING_DEVICE_REMOVED',
        message: 'This device was removed. It needs new keys to be added again.',
      });
    }
    if (!row) {
      throw new ConflictException({
        code: 'SIGNING_DEVICE_REFUSED',
        message: 'These keys belong to another account, or this account has too many devices.',
      });
    }
    return answer(row);
  }

  /** Removes a device for good. Returns `false` when the account has no such device that is still there. */
  @Span()
  public async remove(userId: UserId, id: string): Promise<boolean> {
    const rows = await this.databaseService.database
      .update(signingDevice)
      .set({ removedAt: new Date() })
      .where(and(eq(signingDevice.id, id), eq(signingDevice.userId, userId), isNull(signingDevice.removedAt)))
      .returning({ id: signingDevice.id });
    return rows.length > 0;
  }
}
