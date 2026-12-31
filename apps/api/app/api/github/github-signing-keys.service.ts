import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService } from '@taucad/api-database';
import { githubConnection, githubSigningKey, signingDevice } from '@taucad/api-database/schema';
import { Span } from '@taucad/api-observability';
import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import type { GithubConnectionId } from '@taucad/types/github-connection-id';
import type { UserId } from '@taucad/types/user-id';
import type { GithubSigningKey, GithubSigningKeyState } from '#api/github/github-signing-keys.schema.js';
import { GithubService } from '#api/github/github.service.js';
import { githubSigningKeyStatement, vouches } from '#api/signing-devices/signing-keys.js';

type Row = typeof githubSigningKey.$inferSelect;

const keySchema = z.object({
  id: z.number().int().positive(),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub's name.
  key_id: z.string(),
  emails: z.array(z.object({ verified: z.boolean().optional() })),
});
type Key = z.infer<typeof keySchema>;

const codeOf = (error: unknown): string => {
  const response = error instanceof HttpException ? error.getResponse() : undefined;
  return typeof response === 'object' && 'code' in response && typeof response.code === 'string'
    ? response.code
    : 'unknown';
};
const statusOf = (error: unknown): unknown => {
  const response = error instanceof HttpException ? error.getResponse() : undefined;
  return typeof response === 'object' && 'status' in response ? response.status : undefined;
};
const isMissing = (error: unknown): boolean => codeOf(error) === 'GITHUB_NOT_FOUND_OR_DENIED';
/* GitHub answers either way when the person has not allowed the app to change their keys. */
const isRefused = (error: unknown): boolean => codeOf(error) === 'GITHUB_ACCESS_REFUSED' || isMissing(error);

/** No request to the API is still under way after this long, in milliseconds. */
const longestRequest = 3_600_000;

const names = (key: Key, fingerprint: string): boolean => key.key_id.toLowerCase() === fingerprint.slice(-16);
const stateOf = (key: Key): GithubSigningKeyState =>
  key.emails.some(({ verified }) => verified === true) ? 'on' : 'address';

/**
 * Puts the keys of a person's devices on their GitHub account, and takes them away again.
 *
 * A device can be removed at any moment, also while its key is on its way to GitHub. `specs/github-signing-keys` shows
 * that no key of a removed device stays behind: a removal is written down before it looks for keys, and a key is looked
 * at once more after it was added.
 */
@Injectable()
export class GithubSigningKeysService {
  private readonly logger = new Logger(GithubSigningKeysService.name);

  public constructor(
    private readonly databaseService: DatabaseService,
    private readonly github: GithubService,
  ) {}

  /** Makes sure that GitHub has the device's key, and says how things stand. The device asks as often as it likes. */
  @Span()
  public async put(
    userId: UserId,
    connectionId: GithubConnectionId,
    wanted: GithubSigningKey,
  ): Promise<{ state: GithubSigningKeyState }> {
    const { database } = this.databaseService;
    const [connection] = await database
      .select({ subject: githubConnection.githubSubject })
      .from(githubConnection)
      .where(and(eq(githubConnection.id, connectionId), eq(githubConnection.userId, userId)));
    if (!connection) {
      throw new UnauthorizedException({ code: 'GITHUB_CONNECTION_NOT_FOUND' });
    }
    const [device] = await database
      .select()
      .from(signingDevice)
      .where(and(eq(signingDevice.id, wanted.device), eq(signingDevice.userId, userId)));
    if (!device || device.removedAt) {
      throw new ConflictException({
        code: 'SIGNING_DEVICE_REMOVED',
        message: 'This device is not on the list of signing devices.',
      });
    }
    const statement = githubSigningKeyStatement({ userId, githubSubject: connection.subject, ...wanted });
    if (!vouches(device.versionKey, statement, wanted.voucher)) {
      throw new BadRequestException({
        code: 'GITHUB_SIGNING_KEY_NOT_PROVED',
        message: 'The device did not vouch for this key.',
      });
    }

    const { accessToken } = await this.github.token(userId, connectionId);
    await this.sweep(connectionId, accessToken);

    const here = this.rowOf(connectionId, wanted.device);
    const [row] = await database.select().from(githubSigningKey).where(here);
    if (row?.deletedThereAt && wanted.again !== true) {
      return { state: 'deleted' };
    }
    if (row && row.githubKeyId !== null && row.fingerprint === wanted.fingerprint) {
      const known = await this.look(accessToken, row.githubKeyId);
      if (known === 'permission') {
        return { state: 'permission' };
      }
      if (known !== undefined) {
        return { state: stateOf(known) };
      }
      if (wanted.again !== true) {
        await database.update(githubSigningKey).set({ deletedThereAt: new Date(), githubKeyId: null }).where(here);
        return { state: 'deleted' };
      }
    } else if (row && row.fingerprint !== wanted.fingerprint) {
      // The device has another key now. The same one without a number is found again below.
      await this.erase(accessToken, row);
    }

    const intent = { fingerprint: wanted.fingerprint, githubKeyId: null, deletedThereAt: null };
    await database
      .insert(githubSigningKey)
      .values({ connectionId, deviceId: wanted.device, ...intent })
      .onConflictDoUpdate({ target: [githubSigningKey.connectionId, githubSigningKey.deviceId], set: intent });

    const key = await this.add(accessToken, `Rev0 on ${device.label}`, wanted);
    if (key === 'permission') {
      return { state: 'permission' };
    }
    await this.settle(accessToken, { connectionId, wanted, key });
    return { state: stateOf(key) };
  }

  /** Takes a removed device's keys off every GitHub account. What GitHub does not answer now is done later. */
  @Span()
  public async forgetDevice(userId: UserId, device: string): Promise<void> {
    const rows = await this.databaseService.database
      .select()
      .from(githubSigningKey)
      .where(eq(githubSigningKey.deviceId, device));
    await Promise.all(rows.map(async (row) => this.forget(userId, row)));
  }

  /** Takes the keys of all devices off a GitHub account, while Tau may still do so. */
  @Span()
  public async forgetConnection(userId: UserId, connectionId: GithubConnectionId): Promise<void> {
    const rows = await this.databaseService.database
      .select({ row: githubSigningKey })
      .from(githubSigningKey)
      .innerJoin(githubConnection, eq(githubConnection.id, githubSigningKey.connectionId))
      .where(and(eq(githubSigningKey.connectionId, connectionId), eq(githubConnection.userId, userId)));
    await Promise.all(rows.map(async ({ row }) => this.forget(userId, row)));
  }

  private rowOf(connection: string, device: string) {
    return and(eq(githubSigningKey.connectionId, connection), eq(githubSigningKey.deviceId, device));
  }

  private async forget(userId: UserId, row: Row): Promise<void> {
    try {
      const { accessToken } = await this.github.token(userId, githubConnectionIdSchema.parse(row.connectionId));
      await this.erase(accessToken, row);
    } catch (error) {
      this.logger.warn(`A signing key was not taken off GitHub: ${codeOf(error)}`);
    }
  }

  /** Finishes the removals that GitHub did not answer. */
  private async sweep(connectionId: GithubConnectionId, accessToken: string): Promise<void> {
    const rows = await this.databaseService.database
      .select({ row: githubSigningKey, removedAt: signingDevice.removedAt })
      .from(githubSigningKey)
      .innerJoin(signingDevice, eq(signingDevice.id, githubSigningKey.deviceId))
      .where(and(eq(githubSigningKey.connectionId, connectionId), isNotNull(signingDevice.removedAt)));
    await Promise.all(
      rows.map(async ({ row, removedAt }) => {
        try {
          await this.erase(accessToken, row);
          if (removedAt && removedAt.getTime() < Date.now() - longestRequest) {
            await this.databaseService.database
              .delete(githubSigningKey)
              .where(this.rowOf(row.connectionId, row.deviceId));
          }
        } catch (error) {
          this.logger.warn(`A removed device's key is still on GitHub: ${codeOf(error)}`);
        }
      }),
    );
  }

  /**
   * Takes the key of a row off GitHub. The row stays, because a request that began before the device was removed may
   * still add the key again.
   */
  private async erase(accessToken: string, row: Row): Promise<void> {
    const found = row.githubKeyId === null ? await this.keyNamed(accessToken, row.fingerprint) : undefined;
    const id = row.githubKeyId ?? found?.id;
    if (id === undefined) {
      return;
    }
    await this.remove(accessToken, id);
    await this.databaseService.database
      .update(githubSigningKey)
      .set({ githubKeyId: null })
      .where(and(this.rowOf(row.connectionId, row.deviceId), eq(githubSigningKey.githubKeyId, id)));
  }

  private async remove(accessToken: string, id: number): Promise<void> {
    try {
      await this.github.asPerson(accessToken, `/user/gpg_keys/${id}`, { method: 'DELETE' });
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
  }

  private async look(accessToken: string, id: number): Promise<Key | 'permission' | undefined> {
    try {
      return this.read(await this.github.asPerson(accessToken, `/user/gpg_keys/${id}`));
    } catch (error) {
      if (!isRefused(error)) {
        throw error;
      }
    }
    // The key is gone, or Tau may no longer look. Whether the list can be read tells the two apart.
    try {
      await this.github.asPerson(accessToken, '/user/gpg_keys?per_page=1');
      return undefined;
    } catch (error) {
      if (isRefused(error)) {
        return 'permission';
      }
      throw error;
    }
  }

  private async keyNamed(accessToken: string, fingerprint: string): Promise<Key | undefined> {
    const keys = z.array(keySchema).safeParse(await this.github.asPerson(accessToken, '/user/gpg_keys?per_page=100'));
    return keys.data?.find((key) => names(key, fingerprint));
  }

  private async add(accessToken: string, name: string, wanted: GithubSigningKey): Promise<Key | 'permission'> {
    let key: Key;
    try {
      key = this.read(
        await this.github.asPerson(accessToken, '/user/gpg_keys', {
          method: 'POST',
          // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub's name.
          body: { name, armored_public_key: wanted.certificate },
        }),
      );
    } catch (error) {
      if (isRefused(error)) {
        return 'permission';
      }
      // It may be there already, from a time when the answer was lost.
      const there = statusOf(error) === 422 ? await this.keyNamed(accessToken, wanted.fingerprint) : undefined;
      if (!there) {
        throw error;
      }
      return there;
    }
    if (!names(key, wanted.fingerprint)) {
      await this.remove(accessToken, key.id);
      throw new BadRequestException({
        code: 'GITHUB_SIGNING_KEY_NOT_PROVED',
        message: 'The certificate holds another key than the one that was named.',
      });
    }
    return key;
  }

  /** Writes down what GitHub calls the key, unless the device was removed or the account disconnected meanwhile. */
  private async settle(
    accessToken: string,
    { connectionId, wanted, key }: Readonly<{ connectionId: GithubConnectionId; wanted: GithubSigningKey; key: Key }>,
  ): Promise<void> {
    const { database } = this.databaseService;
    const written = await database
      .update(githubSigningKey)
      .set({ githubKeyId: key.id })
      .where(and(this.rowOf(connectionId, wanted.device), eq(githubSigningKey.fingerprint, wanted.fingerprint)))
      .returning();
    const [device] = await database
      .select({ removedAt: signingDevice.removedAt })
      .from(signingDevice)
      .where(eq(signingDevice.id, wanted.device));
    const [row] = written;
    if (row && device && !device.removedAt) {
      return;
    }
    await this.remove(accessToken, key.id);
    await database
      .update(githubSigningKey)
      .set({ githubKeyId: null })
      .where(and(this.rowOf(connectionId, wanted.device), eq(githubSigningKey.githubKeyId, key.id)));
    throw new ConflictException({
      code: 'SIGNING_DEVICE_REMOVED',
      message: 'The device was removed, or the account disconnected.',
    });
  }

  private read(answer: unknown): Key {
    const key = keySchema.safeParse(answer);
    if (!key.success) {
      throw new BadGatewayException({ code: 'GITHUB_RESPONSE_INVALID' });
    }
    return key.data;
  }
}
