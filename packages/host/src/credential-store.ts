import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';

import { legacyStoredIdSchema } from '@taucad/agent-host/wire';
import { defaultDependencyStore as storeDependencyRoot } from '@taucad/native-process-core/store';
import { z } from 'zod';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';
import { userIdSchema } from '@taucad/project-core/user-id';

const credentialSchema = z.object({
  v: z.literal(1),
  deviceId: pairedDeviceIdSchema,
  credential: z.string().min(32),
  /* The paired account, when the API named it; a credential written before it did has none. A name this build does not
   * read as a user id is kept as it was written, so the file never loses it. */
  accountId: z.union([userIdSchema, legacyStoredIdSchema]).optional(),
});

/** Durable device credential stored only by the daemon parent. @public */
export type HostCredential = z.infer<typeof credentialSchema>;

/**
 * Resolve Tau's existing platform config directory.
 * @returns The configured override or platform application-data location.
 * @public
 */
export const defaultConfigDirectory = (): string => {
  if (process.env['TAU_CONFIG_DIR']) {
    return process.env['TAU_CONFIG_DIR'];
  }
  if (platform() === 'win32') {
    return join(process.env['APPDATA'] ?? homedir(), 'tau');
  }
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'tau');
  }
  return join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'tau');
};

/**
 * Resolve the digest-keyed dependency store shared by the CLI, `tau mcp`, the daemon and the desktop. It has one
 * definition, the native store machinery's: the per-OS data root, or `<TAU_CONFIG_DIR>/dependency files` when the one override
 * is set.
 * @returns Absolute store root.
 * @public
 */
export const defaultDependencyStore = (): string => storeDependencyRoot();

export const hostCredentialPath = (): string => join(defaultConfigDirectory(), 'host.json');

export const readHostCredential = async (): Promise<HostCredential | undefined> => {
  try {
    return credentialSchema.parse(JSON.parse(await readFile(hostCredentialPath(), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new Error(`Tau Host credential at ${hostCredentialPath()} is invalid; remove it and pair again.`, {
      cause: error,
    });
  }
};

export const writeHostCredential = async (credential: HostCredential): Promise<void> => {
  const validated = credentialSchema.parse(credential);
  const target = hostCredentialPath();
  const temporary = join(dirname(target), `.host-${randomUUID()}.tmp`);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(temporary, `${JSON.stringify(validated, undefined, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
  await chmod(temporary, 0o600);
  await rename(temporary, target);
  await chmod(target, 0o600);
};

export const removeHostCredential = async (): Promise<void> => {
  await unlink(hostCredentialPath()).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  });
};
