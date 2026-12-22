/** Native persistence actors for the shared project identity and prerelease conversion machines. */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { MessageChannel } from 'node:worker_threads';

import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import { NodeFsAuthorityHost, serveNodeFsProvider, toNodeFsPort } from '@taucad/filesystem/backend/node';
import { remoteUrlsOf } from '@taucad/filesystem/git-config-remotes';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import {
  projectIdSchema,
  convertLegacyProjectManifestBytes,
  parseProjectManifestBytes,
  projectManifestMaxBytes,
  serializeProjectManifest,
} from '@taucad/project-core';
import {
  createProjectIdentityActor,
  createProjectManifestConversionActor,
  parseProjectIdentityBytes,
  projectIdentityPath,
  serializeProjectIdentity,
} from '@taucad/project-core/identity';
import type {
  ProjectIdentityRecord,
  ProjectIdentityLocation,
  InitializeProjectIdentityInput,
  ProjectIdentityResult,
  ProjectManifestConversionInput,
  ProjectManifestReplacementResult,
} from '@taucad/project-core/identity';
import { createAsyncLogic, toPromise } from 'xstate';

import { defaultConfigDirectory } from '#credential-store.js';
import { generateProjectId } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';

const identityLimit = 1024;
const gitConfigLimit = 64 * 1024;

/**
 * Read a regular file with a hard allocation bound; missing files alone return undefined.
 * @param path - Canonical-root metadata path.
 * @param maximum - Hard read bound in bytes.
 * @returns Complete metadata bytes, or absence.
 */
const readBounded = async (path: string, maximum: number): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  let file;
  try {
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) {
      throw new Error(`Project metadata must not be a symbolic link: ${path}`);
    }
    /* Non-blocking, so a FIFO opens at once and is refused as not a regular file below instead of waiting for a
     * writer; a regular file reads the same (W9 review). */
    // oxlint-disable-next-line eslint/no-bitwise -- combine native open flags to refuse symlink races.
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    const metadata = await file.stat();
    if (!metadata.isFile()) {
      throw new Error(`Project metadata must be a regular file: ${path}`);
    }
    if (metadata.size > maximum) {
      throw new Error(`Project metadata exceeds ${String(maximum)} bytes: ${path}`);
    }
    const buffer = new Uint8Array(Math.min(maximum, metadata.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      // oxlint-disable-next-line no-await-in-loop -- a bounded read must handle partial filesystem reads.
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }
    if (offset === buffer.length) {
      throw new Error(`Project metadata changed while reading: ${path}`);
    }
    if (offset > maximum) {
      throw new Error(`Project metadata exceeds ${String(maximum)} bytes: ${path}`);
    }
    return buffer.slice(0, offset);
  } finally {
    await file.close();
  }
};

/**
 * A hard link publishes a complete record atomically and cannot replace a concurrent winner.
 * @param root - Canonical project directory.
 * @param projectId - Candidate identity supplied by the shared machine.
 * @returns The complete winning durable identity record.
 */
const initializeIdentity = async (root: string, projectId: string): Promise<ProjectIdentityRecord> => {
  const directory = join(root, '.tau');
  await mkdir(directory, { recursive: true });
  if ((await realpath(directory)) !== directory) {
    throw new Error('Project identity metadata must remain inside the project directory.');
  }
  const temporary = join(directory, `.project.${randomUUID()}.tmp`);
  const target = join(root, projectIdentityPath);
  try {
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(serializeProjectIdentity({ version: 1, projectId }));
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, target).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    });
    /* A directory cannot be synced on Windows (`fsync` there fails EPERM, so every first agent start in a new
     * project failed). The record's own handle was flushed above, and NTFS journals the new link. */
    if (process.platform !== 'win32') {
      const directoryHandle = await open(directory, 'r');
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    }
    const bytes = await readBounded(target, identityLimit);
    if (bytes === undefined) {
      throw new Error('Project identity disappeared during initialization.');
    }
    return parseProjectIdentityBytes(bytes);
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    });
  }
};

/** Native checked-write authority held for one project operation lifetime. */
export type NodeProjectFileSystem = Readonly<{
  open: (root: string) => NodeFsProviderClient;
  admitMutation: () => Promise<void>;
  close: () => Promise<void>;
}>;

/**
 * Open a confined native authority for standalone revision commands.
 * @param workspaceRoot - The explicitly admitted project directory.
 * @returns Checked filesystem access and its lifetime cleanup.
 */
export const openNodeProjectFileSystem = async (workspaceRoot: string): Promise<NodeProjectFileSystem> => {
  const canonical = await realpath(workspaceRoot);
  const authorityRoot = join(
    defaultConfigDirectory(),
    'filesystem-authority',
    createHash('sha256').update(canonical).digest('hex'),
  );
  await mkdir(authorityRoot, { recursive: true, mode: 0o700 });
  const authority = new NodeFsAuthorityHost({
    authorityDirectory: () => authorityRoot,
    authorityIdentity: () => canonical,
  });
  const ports = new MessageChannel();
  const channel = new NodeFsChannel(toNodeFsPort(ports.port2));
  const admitted = new Set([canonical]);
  const stop = serveNodeFsProvider(toNodeFsPort(ports.port1), {
    authority,
    allowRoot: (root) => admitted.has(root),
    policy: tauPathPolicy,
  }).close;
  return {
    open: (root) => {
      admitted.add(root);
      return new NodeFsProviderClient(channel, root);
    },
    admitMutation: async () => authority.run({ root: canonical, paths: [] }, async () => undefined),
    close: async () => {
      channel.close();
      await stop();
    },
  };
};

const gitPointerLimit = 4096;

/**
 * The directory whose `config` holds a repository's remotes. A `.git` directory is its own. A `.git` pointer file (a
 * linked worktree, `gitdir: <path>`) names its private git directory, whose `commondir` names the shared one that holds
 * the main repository's config, as git reads them (W9). A pointer that is not a `gitdir:` line, or a `commondir` that is
 * not there, falls back to the `.git` path or the private directory. A pointer or `commondir` that is there but cannot
 * be read (permissions, I/O, oversized, a symbolic link or not a regular file) fails: a config read from the wrong
 * directory would read as no remote, and a new id would be written over the project the shared config names (W9
 * review).
 *
 * @param root - The canonical project directory.
 * @returns The git directory whose `config` names the remotes.
 */
const sharedGitDirectory = async (root: string): Promise<string> => {
  const dotGit = join(root, '.git');
  const entry = await lstat(dotGit).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (entry?.isFile() !== true) {
    return dotGit;
  }
  /* Only a file that is not there (or a path through a file) reads as absent; every other failure is thrown. */
  const textOf = async (path: string): Promise<string | undefined> => {
    const bytes = await readBounded(path, gitPointerLimit).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') {
        return undefined;
      }
      throw error;
    });
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes).trim();
  };
  const gitdir = /^gitdir:\s*(.+)$/u.exec((await textOf(dotGit)) ?? '')?.[1];
  if (gitdir === undefined) {
    return dotGit;
  }
  const own = resolve(root, gitdir);
  const common = await textOf(join(own, 'commondir'));
  return common === undefined || common === '' ? own : resolve(own, common);
};

/**
 * The project a directory's repository's own remotes name (project identity OQ11): the id in a Tau Cloud repository
 * address (`/v1/git/<projectId>`, with or without `.git`, at any API address, under any remote name; a stock
 * `git clone` names it `origin`). A directory with no identity record takes it back, so a cloud host's clone is the
 * project it was cloned from and its remote is its own (W9). A linked worktree's remotes are read from the shared
 * config its `.git` pointer file names ({@link sharedGitDirectory}). Nothing when no remote names one, when two name
 * different ids, or when there is no config.
 *
 * @param root - The canonical project directory.
 * @returns The id, or nothing.
 */
const remoteProjectId = async (root: string): Promise<string | undefined> => {
  /* Only a config that is not there is no remote (a `.git` pointer file leaves `ENOTDIR`): one that cannot be read is
   * never taken for none, which would write a new id over the project its remote names (W9 review). */
  const config = await readBounded(join(await sharedGitDirectory(root), 'config'), gitConfigLimit).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') {
        return undefined;
      }
      throw error;
    },
  );
  const named = new Set(
    remoteUrlsOf(config === undefined ? '' : new TextDecoder().decode(config)).flatMap((url) => {
      const id = /\/v1\/git\/([^/]+?)(?:\.git)?\/?$/u.exec(url)?.[1];
      return id !== undefined && projectIdSchema.safeParse(id).success ? [id] : [];
    }),
  );
  return named.size === 1 ? [...named][0] : undefined;
};

/** Inputs for explicit native admission; bootstrap permits an intentionally empty served directory. */
export type NodeProjectIdentityInput = Readonly<{
  workspaceRoot: string;
  projectId?: ProjectId;
  bootstrap?: boolean;
  filesystem?: Pick<NodeFsProviderClient, 'writeFileChecked'>;
}>;

/**
 * Resolve durable native identity and convert only the exact validated prerelease declaration.
 * @param input - Admission intent, trusted identity and optional existing native authority.
 * @returns Stable identity, or absence during ordinary discovery.
 */
export const resolveNodeProjectIdentity = async (input: NodeProjectIdentityInput): Promise<ProjectId | undefined> => {
  const root = await realpath(input.workspaceRoot);
  const metadataDirectory = join(root, '.tau');
  const metadata = await lstat(metadataDirectory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (metadata?.isSymbolicLink() === true) {
    throw new Error('Project identity directory must not be a symbolic link.');
  }
  const [identityBytes, manifestBytes] = await Promise.all([
    readBounded(join(root, projectIdentityPath), identityLimit),
    readBounded(join(root, 'tau.json'), projectManifestMaxBytes),
  ]);
  if (manifestBytes === undefined && input.bootstrap !== true) {
    return undefined;
  }
  const record = identityBytes === undefined ? undefined : parseProjectIdentityBytes(identityBytes);
  const manifest = manifestBytes === undefined ? undefined : parseProjectManifestBytes(manifestBytes);
  const legacy =
    manifestBytes === undefined || manifest?.success === true
      ? undefined
      : convertLegacyProjectManifestBytes(manifestBytes);
  if (record === undefined && manifestBytes !== undefined && manifest?.success !== true && legacy?.success !== true) {
    throw new Error('Project manifest is invalid; fix it before establishing project identity.');
  }
  if (record === undefined && manifest?.success !== true && legacy?.success !== true && input.bootstrap !== true) {
    return undefined;
  }
  if (legacy?.success === true && input.projectId !== undefined && legacy.data.projectId !== input.projectId) {
    throw new Error(`Project identity conflict: expected ${input.projectId}, found ${legacy.data.projectId}.`);
  }
  const preferredInput =
    input.projectId ??
    (legacy?.success === true ? legacy.data.projectId : record === undefined ? await remoteProjectId(root) : undefined);
  /* The identity machine takes a parsed project id; one that does not parse fails as the machine's own check would. */
  const preferred = preferredInput === undefined ? undefined : projectIdSchema.safeParse(preferredInput);
  if (preferred?.success === false) {
    throw new Error('The supplied project identity is invalid.');
  }
  const preferredProjectId = preferred?.data;
  const identity = createProjectIdentityActor({
    input: {
      locationKey: root,
      mode: 'ensure',
      initialIdentity: { record },
      ...(preferredProjectId === undefined ? {} : { preferredProjectId }),
    },
    actors: {
      readIdentity: createAsyncLogic<ProjectIdentityRecord | undefined, ProjectIdentityLocation>({
        run: async () => record,
      }),
      mintIdentity: createAsyncLogic<string, ProjectIdentityLocation>({ run: async () => generateProjectId() }),
      initializeIdentity: createAsyncLogic<ProjectIdentityRecord, InitializeProjectIdentityInput>({
        run: async ({ input: request, signal }) => {
          signal.throwIfAborted();
          const result = await initializeIdentity(root, request.projectId);
          signal.throwIfAborted();
          return result;
        },
      }),
    },
  });
  identity.start();
  const result = await toPromise(identity);
  if (result.status !== 'resolved') {
    throw new Error(
      result.status === 'conflict'
        ? `Project identity conflict: expected ${result.expectedProjectId}, found ${result.actualProjectId}.`
        : result.status === 'failed'
          ? result.message
          : 'Project identity could not be established.',
    );
  }
  if (legacy?.success === true && manifestBytes !== undefined) {
    const owned = input.filesystem === undefined ? await openNodeProjectFileSystem(root) : undefined;
    const filesystem = input.filesystem ?? owned!.open(root);
    const conversion = createProjectManifestConversionActor({
      input: { projectId: result.projectId },
      actors: {
        establishIdentity: createAsyncLogic<ProjectIdentityResult, ProjectManifestConversionInput>({
          run: async () => result,
        }),
        replaceManifest: createAsyncLogic<ProjectManifestReplacementResult, ProjectManifestConversionInput>({
          run: async ({ signal }) => {
            signal.throwIfAborted();
            const identityBytes = await readBounded(join(root, projectIdentityPath), identityLimit);
            if (
              identityBytes === undefined ||
              parseProjectIdentityBytes(identityBytes).projectId !== result.projectId
            ) {
              return 'conflict';
            }
            const written = await filesystem.writeFileChecked({
              path: 'tau.json',
              data: serializeProjectManifest(legacy.data.manifest),
              preconditions: [
                { path: 'tau.json', expected: manifestBytes },
                { path: projectIdentityPath, expected: identityBytes },
              ],
            });
            signal.throwIfAborted();
            return written.status === 'applied' ? 'converted' : written.status;
          },
        }),
      },
    });
    try {
      conversion.start();
      const converted = await toPromise(conversion);
      if (converted.status !== 'converted' && converted.status !== 'unchanged') {
        throw new Error('Project manifest changed during identity conversion; reopen the project to retry.');
      }
    } finally {
      conversion.stop();
      await owned?.close();
    }
  }
  return result.projectId;
};
