/* oxlint-disable tau-lint/no-direct-indexeddb -- Browser tests inspect the persisted storage contract itself. */
/* oxlint-disable eslint/no-await-in-loop -- Directory-handle traversal is path-ordered and inherently sequential. */
import * as target from '#support/external-target.js';

/**
 * One row of the device's `workingCopies` store (project identity W7): where a working copy's directory is, the project
 * id last read there, and the copy's own key. The key names the copy's route (`/projects/<workingCopyId>`) and its
 * device state (library row, editor state, composer records); a migrated row's key is its project id, and every row
 * added since is minted, so the two differ.
 */
export type StoredProjectConfig = {
  readonly workingCopyId: string;
  readonly projectId: string;
  readonly backend: 'indexeddb' | 'opfs' | 'webaccess';
  readonly providerBasePath: string;
  readonly workspaceId?: string;
};

export type ProjectStorageState = {
  readonly pin?: string;
  readonly preference?: { readonly kind: 'home' } | { readonly kind: 'workspace'; readonly workspaceId: string };
  readonly configs: readonly StoredProjectConfig[];
  readonly workspaces: ReadonlyArray<{
    readonly workspaceId: string;
    readonly name: string;
    readonly slug: string;
  }>;
  readonly handleWorkspaceIds: readonly string[];
};

export type PhysicalProjectEvidence = {
  readonly manifestText: string;
  readonly identityText: string;
  readonly sourceText: string;
};

/** Read a fixture's durable workspace marker. */
export const readOpfsWorkspaceMarker = async (
  fixture: string,
): Promise<Readonly<Record<string, unknown>> | undefined> =>
  target.evaluate(async (fixtureName) => {
    try {
      const root = await navigator.storage.getDirectory();
      const fixtureRoot = await root.getDirectoryHandle(fixtureName);
      const tau = await fixtureRoot.getDirectoryHandle('.tau');
      const marker = await tau.getFileHandle('workspace.json');
      const file = await marker.getFile();
      return JSON.parse(await file.text()) as Readonly<Record<string, unknown>>;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return undefined;
      }
      throw error;
    }
  }, fixture);

/** Read the shared project-routing metadata without importing application modules into the browser runner. */
export const readProjectStorageState = async (): Promise<ProjectStorageState> =>
  target.evaluate(async () => {
    const databases = await indexedDB.databases();
    const database = databases.find(({ name }) => name?.endsWith('fs-handles'));
    if (!database?.name) {
      return { configs: [], workspaces: [], handleWorkspaceIds: [] };
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name!);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open project storage metadata'));
        },
        { once: true },
      );
    });
    const result = async <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        request.addEventListener(
          'success',
          () => {
            resolve(request.result);
          },
          { once: true },
        );
        request.addEventListener(
          'error',
          () => {
            reject(request.error ?? new Error('Failed to read project storage metadata'));
          },
          { once: true },
        );
      });
    try {
      const meta = db.transaction('meta').objectStore('meta');
      const pin = await result<unknown>(meta.get('home-storage-backend'));
      const preference = await result<unknown>(meta.get('project-creation-location'));
      /* The working-copy rows (W7). The `configs` store the upgrade carried them over from stays, unread. */
      const configs = await result<unknown[]>(db.transaction('workingCopies').objectStore('workingCopies').getAll());
      const workspaces = await result<unknown[]>(db.transaction('workspaces').objectStore('workspaces').getAll());
      const handleWorkspaceIds = await result<IDBValidKey[]>(
        db.transaction('handles').objectStore('handles').getAllKeys(),
      );
      return {
        pin: (pin as { backend?: string } | undefined)?.backend,
        preference: (preference as { location?: ProjectStorageState['preference'] } | undefined)?.location,
        configs: configs as ProjectStorageState['configs'],
        workspaces: (workspaces as ProjectStorageState['workspaces']).map(({ workspaceId, name, slug }) => ({
          workspaceId,
          name,
          slug,
        })),
        handleWorkspaceIds: handleWorkspaceIds.map(String),
      };
    } finally {
      db.close();
    }
  });

/** Simulate browser handle eviction while retaining the durable workspace row. */
export const deleteWorkspaceHandle = async (workspaceId: string): Promise<void> =>
  target.evaluate(async (id) => {
    const databases = await indexedDB.databases();
    const database = databases.find(({ name }) => name?.endsWith('fs-handles'));
    if (!database?.name) {
      throw new Error('Project storage metadata database is missing');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name!);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open project storage metadata'));
        },
        { once: true },
      );
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('handles', 'readwrite');
        transaction.objectStore('handles').delete(id);
        transaction.addEventListener(
          'complete',
          () => {
            resolve();
          },
          { once: true },
        );
        transaction.addEventListener(
          'error',
          () => {
            reject(transaction.error ?? new Error('Failed to delete workspace handle'));
          },
          { once: true },
        );
      });
    } finally {
      db.close();
    }
  }, workspaceId);

/** Seed the historical duplicate-row incident while retaining one connected canonical workspace. */
export const seedDisconnectedWorkspaceAliases = async (options: {
  readonly canonicalWorkspaceId: string;
  readonly aliasWorkspaceIds: readonly string[];
  readonly retainedConfig?: StoredProjectConfig;
}): Promise<void> =>
  target.evaluate(async ({ canonicalWorkspaceId, aliasWorkspaceIds, retainedConfig }) => {
    const databases = await indexedDB.databases();
    const database = databases.find(({ name }) => name?.endsWith('fs-handles'));
    if (!database?.name) {
      throw new Error('Project storage metadata database is missing');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name!);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open project storage metadata'));
        },
        { once: true },
      );
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['workingCopies', 'workspaces', 'handles', 'meta'], 'readwrite');
        const configs = tx.objectStore('workingCopies');
        /* The store's unique `locator` index spells a row's directory (`workingCopyLocatorKey` in
         * apps/libs/files-ui/src/filesystem/working-copy-row.ts), so a row that moves workspace moves its locator. */
        const locatorOf = (workspaceId: string, providerBasePath: string): string =>
          `webaccess\u0000${workspaceId}\u0000${providerBasePath}`;
        const read = configs.getAll();
        read.addEventListener('success', () => {
          const rows = read.result as StoredProjectConfig[];
          for (const [index, config] of rows.entries()) {
            if (config.backend === 'webaccess' && config.workspaceId === canonicalWorkspaceId) {
              const workspaceId = aliasWorkspaceIds[index % aliasWorkspaceIds.length]!;
              configs.put({ ...config, workspaceId, locator: locatorOf(workspaceId, config.providerBasePath) });
            }
          }
          if (retainedConfig) {
            /* A key shaped like its project id is read back only on a migrated row (OQ3). */
            configs.put({
              origin: retainedConfig.workingCopyId === retainedConfig.projectId ? 'migrated' : 'discovered',
              ...retainedConfig,
              locator: locatorOf(retainedConfig.workspaceId ?? '', retainedConfig.providerBasePath),
            });
          }
          for (const [index, workspaceId] of aliasWorkspaceIds.entries()) {
            tx.objectStore('workspaces').put({
              workspaceId,
              name: 'Previous workspace',
              slug: `previous-workspace-${index + 1}`,
              lastConnectedAt: index + 1,
            });
            tx.objectStore('handles').delete(workspaceId);
          }
          tx.objectStore('meta').put({
            key: 'project-creation-location',
            location: { kind: 'workspace', workspaceId: aliasWorkspaceIds[0] },
          });
        });
        tx.addEventListener(
          'complete',
          () => {
            resolve();
          },
          { once: true },
        );
        tx.addEventListener(
          'error',
          () => {
            reject(tx.error ?? new Error('Failed to seed workspace aliases'));
          },
          { once: true },
        );
        tx.addEventListener(
          'abort',
          () => {
            reject(tx.error ?? new Error('Workspace alias seed was aborted'));
          },
          { once: true },
        );
      });
    } finally {
      db.close();
    }
  }, options);

/** Read manifest and authored source from an OPFS directory (Home or a seeded disk fixture). */
export const readOpfsProjectEvidence = async (options: {
  readonly providerBasePath: string;
  readonly fixture?: string;
}): Promise<PhysicalProjectEvidence | undefined> =>
  target.evaluate(async ({ providerBasePath, fixture }) => {
    const readFile = async (root: FileSystemDirectoryHandle, path: string): Promise<string> => {
      const parts = path.split('/').filter(Boolean);
      let directory = root;
      for (const part of parts.slice(0, -1)) {
        directory = await directory.getDirectoryHandle(part);
      }
      const fileHandle = await directory.getFileHandle(parts.at(-1)!);
      const file = await fileHandle.getFile();
      return file.text();
    };
    try {
      let root = await navigator.storage.getDirectory();
      if (fixture) {
        root = await root.getDirectoryHandle(fixture);
      }
      const manifestPath = `${providerBasePath}/tau.json`;
      const manifestText = await readFile(root, manifestPath);
      const manifest = JSON.parse(manifestText) as { assets: { main: { entryPath: string } } };
      const sourceText = await readFile(root, `${providerBasePath}/${manifest.assets.main.entryPath}`);
      const identityText = await readFile(root, `${providerBasePath}/.tau/project.json`);
      return { manifestText, identityText, sourceText };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return undefined;
      }
      throw error;
    }
  }, options);

/** Read manifest and source bytes from the direct IndexedDB Home provider. */
export const readIndexedDbProjectEvidence = async (
  providerBasePath: string,
): Promise<PhysicalProjectEvidence | undefined> =>
  target.evaluate(async (basePath) => {
    const databases = await indexedDB.databases();
    const database = databases.find(({ name }) => name?.endsWith('-fs-direct'));
    if (!database?.name) {
      return undefined;
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name!);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open IndexedDB Home storage'));
        },
        { once: true },
      );
    });
    const readText = async (path: string): Promise<string | undefined> =>
      new Promise<string | undefined>((resolve, reject) => {
        const request = db.transaction('files').objectStore('files').get(path);
        request.addEventListener(
          'success',
          () => {
            const value = request.result as Uint8Array<ArrayBuffer> | ArrayBuffer | undefined;
            const bytes = value instanceof Uint8Array ? value : value ? new Uint8Array(value) : undefined;
            resolve(bytes ? new TextDecoder().decode(bytes) : undefined);
          },
          { once: true },
        );
        request.addEventListener(
          'error',
          () => {
            reject(request.error ?? new Error(`Failed to read IndexedDB Home path ${path}`));
          },
          { once: true },
        );
      });
    /* The provider keys each file by its root-relative path with a leading `/` (`toStoragePath` in
     * packages/filesystem/src/backend/direct-idb-provider.ts); a project's base path is root-relative without one. */
    const root = `/${basePath.replace(/^\/+/u, '')}`;
    try {
      const manifestText = await readText(`${root}/tau.json`);
      if (!manifestText) {
        return undefined;
      }
      const manifest = JSON.parse(manifestText) as { assets: { main: { entryPath: string } } };
      const sourceText = await readText(`${root}/${manifest.assets.main.entryPath}`);
      if (sourceText === undefined) {
        throw new Error('IndexedDB Home project source is missing');
      }
      const identityText = await readText(`${root}/.tau/project.json`);
      if (!identityText) {
        throw new Error('IndexedDB Home project identity is missing');
      }
      return { manifestText, identityText, sourceText };
    } finally {
      db.close();
    }
  }, providerBasePath);

/** Snapshot file text below one direct IndexedDB project root. */
export const readIndexedDbTree = async (providerBasePath: string): Promise<Readonly<Record<string, string>>> =>
  target.evaluate(async (basePath) => {
    const databases = await indexedDB.databases();
    const database = databases.find(({ name }) => name?.endsWith('-fs-direct'));
    if (!database?.name) {
      return {};
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(database.name!);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open IndexedDB Home'));
        },
        { once: true },
      );
    });
    const result = async <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        request.addEventListener(
          'success',
          () => {
            resolve(request.result);
          },
          { once: true },
        );
        request.addEventListener(
          'error',
          () => {
            reject(request.error ?? new Error('Failed to read IndexedDB tree'));
          },
          { once: true },
        );
      });
    try {
      const store = db.transaction('files').objectStore('files');
      const allKeys = await result(store.getAllKeys());
      const keys = allKeys.map(String);
      const root = basePath.replaceAll(/^\/+|\/$/gu, '');
      const prefixes = [`/${root}/`, `${root}/`];
      const entries: Array<readonly [string, string]> = [];
      for (const key of keys.sort()) {
        const prefix = prefixes.find((candidate) => key.startsWith(candidate));
        if (!prefix) {
          continue;
        }
        const value = await result(store.get(key) as IDBRequest<Uint8Array<ArrayBuffer> | ArrayBuffer | undefined>);
        if (value) {
          const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
          entries.push([`/${key.slice(prefix.length)}`, new TextDecoder().decode(bytes)]);
        }
      }
      return Object.fromEntries(entries);
    } finally {
      db.close();
    }
  }, providerBasePath);

/**
 * Snapshot names and file text below an OPFS directory path for no-write assertions.
 *
 * An absent directory answers `{}` rather than throwing: a tree that has not
 * been materialized yet is a legitimate reading, and every caller's assertion is
 * over the returned map either way.
 *
 * The page keeps writing while the walk reads, so an entry it listed can be gone by the time it is read (a record
 * replaced through a temporary file, a closed view's record removed). Such a walk saw no single state of the tree; it is
 * read again from the top until one completes, and never answers with the torn one.
 */
export const readOpfsTree = async (fixture: string): Promise<Readonly<Record<string, string>>> =>
  target.evaluate(async (fixtureName) => {
    const isNotFound = (error: unknown): boolean => error instanceof DOMException && error.name === 'NotFoundError';
    const attempts = 5;
    for (let attempt = 1; ; attempt += 1) {
      const root = await navigator.storage.getDirectory();
      let fixtureRoot = root;
      try {
        for (const segment of fixtureName.split('/').filter(Boolean)) {
          fixtureRoot = await fixtureRoot.getDirectoryHandle(segment);
        }
      } catch (error) {
        if (isNotFound(error)) {
          return {};
        }
        throw error;
      }
      const entries: Array<readonly [string, string]> = [];
      const visit = async (directory: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
        for await (const [name, handle] of directory.entries()) {
          const path = `${prefix}/${name}`;
          if (handle.kind === 'directory') {
            await visit(handle, path);
          } else {
            const file = await handle.getFile();
            entries.push([path, await file.text()]);
          }
        }
      };
      try {
        await visit(fixtureRoot, '');
      } catch (error) {
        /* An entry vanished under the walk: read the whole tree again. */
        if (isNotFound(error) && attempt < attempts) {
          continue;
        }
        throw error;
      }
      return Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)));
    }
  }, fixture);

/** Read a project's physical tree through the backend selected by its durable config. */
export const readProjectTree = async (config: StoredProjectConfig): Promise<Readonly<Record<string, string>>> => {
  if (config.backend === 'opfs') {
    return readOpfsTree(config.providerBasePath);
  }
  if (config.backend === 'indexeddb') {
    return readIndexedDbTree(config.providerBasePath);
  }
  throw new Error('Webaccess tree evidence requires the directory-picker fixture handle.');
};

/**
 * Where one project's linked checkouts live.
 *
 * Beside the project on its *own* storage root, never inside its tree: a
 * physical project directory is a single flat, non-dot-prefixed segment of that
 * root (`handle-store.ts` `isFlatProjectBasePath`, mirroring
 * `WorkspaceFileService._configureProjectRoots`), and the revision worker mounts
 * each checkout at `.tau/checkouts/<projectId>/<checkoutId>` on the project's
 * provider (`apps/ui/app/machines/file-manager.worker.revisions.ts` `createCheckoutRoutes`,
 * `packages/filesystem/src/mount-table.ts` `CheckoutRootConfig`, and the
 * `.tau/checkouts/` guard in `workspace-file-service.ts`). There is no `tree/`
 * segment — that spelling was the daemon's and is written by nothing.
 *
 * So a checkout can never appear in `readProjectTree`, whose prefix filter is
 * the project's own base path. A reader that looked for one there was
 * unsatisfiable by construction (T1 row 12).
 *
 * @param config - The project's durable config.
 * @param storageRoot - Path of the storage root itself, for a fixture-rooted backend.
 * @returns The path holding every checkout of that project.
 */
export const checkoutTreeBasePath = (config: StoredProjectConfig, storageRoot = ''): string => {
  const prefix = storageRoot.replace(/\/+$/u, '');
  return `${prefix === '' ? '' : `${prefix}/`}.tau/checkouts/${config.projectId}`;
};

/**
 * Read one project's linked-checkout trees through the backend its config names.
 *
 * @param config - The project's durable config.
 * @param storageRoot - Path of the storage root itself, for a fixture-rooted backend.
 * @returns Paths `/<checkoutId>/…`, empty when nothing has been materialized.
 */
export const readProjectCheckoutTree = async (
  config: StoredProjectConfig,
  storageRoot = '',
): Promise<Readonly<Record<string, string>>> => {
  const base = checkoutTreeBasePath(config, storageRoot);
  if (config.backend === 'opfs') {
    return readOpfsTree(base);
  }
  if (config.backend === 'indexeddb') {
    return readIndexedDbTree(base);
  }
  throw new Error('Webaccess checkout evidence requires the directory-picker fixture handle.');
};

/** Inspect the existing physical provider namespace without creating another authority. */
export const readPhysicalDatabasePrefix = async (required: boolean): Promise<string> =>
  target.evaluate(async (required) => {
    const databases = await indexedDB.databases();
    const suffix = '-fs-direct';
    const name = databases.find((database) => database.name?.endsWith(suffix))?.name;
    if (required && name === undefined) {
      throw new Error('The selected IndexedDB physical authority is absent.');
    }
    return name?.slice(0, -suffix.length) ?? 'tau-';
  }, required);

/** The library journal row a permanent delete writes first (`db/indexeddb-storage.ts` `beginPermanentDeleteProject`). */
export type PendingPermanentDeleteRow = {
  readonly projectId: string;
  /** The working copy the delete addresses: its route, and the key of its library row (W2, W5). */
  readonly routeId: string;
  readonly storage: { readonly backend: 'indexeddb' | 'opfs'; readonly providerBasePath: string };
};

/**
 * What the library database (`IndexedDbStorageProvider`, named beside the project-routing metadata) holds for one
 * project: whether any journal row is still on this device, and the project's Trash time.
 */
export type ProjectLibraryEvidence = {
  readonly pendingOperationIds: readonly string[];
  /** `undefined` when the project's library row is absent or not in the Trash. */
  readonly deletedAt?: number;
  readonly hasLibraryState: boolean;
};

/**
 * Read the library journal and one working copy's library row without importing application modules.
 *
 * @param workingCopyId - The copy's key, which the library row is stored under (W5): `StoredProjectConfig.workingCopyId`.
 */
export const readProjectLibraryEvidence = async (workingCopyId: string): Promise<ProjectLibraryEvidence> =>
  target.evaluate(async (id) => {
    const databases = await indexedDB.databases();
    const handles = databases.find(({ name }) => name?.endsWith('fs-handles'))?.name;
    const name = handles === undefined ? undefined : `${handles.slice(0, -'fs-handles'.length)}db`;
    if (name === undefined || !databases.some((database) => database.name === name)) {
      throw new Error('The library database is missing');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open the library database'));
        },
        { once: true },
      );
    });
    try {
      return await new Promise<ProjectLibraryEvidence>((resolve, reject) => {
        const transaction = db.transaction(['pendingProjectOperations', 'projectLibraryStates']);
        const keys = transaction.objectStore('pendingProjectOperations').getAllKeys();
        const state = transaction.objectStore('projectLibraryStates').get(id) as IDBRequest<
          { deletedAt?: number } | undefined
        >;
        transaction.addEventListener(
          'complete',
          () => {
            resolve({
              pendingOperationIds: keys.result.map(String),
              ...(state.result?.deletedAt === undefined ? {} : { deletedAt: state.result.deletedAt }),
              hasLibraryState: state.result !== undefined,
            });
          },
          { once: true },
        );
        transaction.addEventListener(
          'error',
          () => {
            reject(transaction.error ?? new Error('Failed to read the library database'));
          },
          { once: true },
        );
      });
    } finally {
      db.close();
    }
  }, workingCopyId);

/**
 * Leave a permanent delete half done, as a document that unloads between its journal write and its commit leaves it:
 * the row `beginPermanentDeleteProject` adds, in the same transaction shape and under the same Trash check, and
 * nothing after it. It omits the app's refusal of a second pending delete for the same project (`alreadyPending` in
 * `db/indexeddb-storage.ts` `beginPermanentDeleteProject`), so the caller writes one row per project.
 *
 * @param row - The project and the storage its directory is on.
 * @returns The journal row's operation id.
 */
export const writePendingPermanentDelete = async (row: PendingPermanentDeleteRow): Promise<string> =>
  target.evaluate(async (input) => {
    const databases = await indexedDB.databases();
    const handles = databases.find(({ name }) => name?.endsWith('fs-handles'))?.name;
    const name = handles === undefined ? undefined : `${handles.slice(0, -'fs-handles'.length)}db`;
    if (name === undefined || !databases.some((database) => database.name === name)) {
      throw new Error('The library database is missing');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open the library database'));
        },
        { once: true },
      );
    });
    /* An operation id as the library mints it (`op_` and 21 letters or digits): a replay refuses any other (ID2). */
    const operationId = `op_e2e${`${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.padEnd(18, '0').slice(0, 18)}`;
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(['projectLibraryStates', 'pendingProjectOperations'], 'readwrite');
        let refusal: Error | undefined;
        const state = transaction.objectStore('projectLibraryStates').get(input.routeId) as IDBRequest<
          { deletedAt?: number } | undefined
        >;
        state.addEventListener('success', () => {
          if (state.result?.deletedAt === undefined) {
            refusal = new Error('Permanent delete is available only for trashed projects');
            transaction.abort();
            return;
          }
          transaction.objectStore('pendingProjectOperations').add({
            operationId,
            kind: 'permanent-delete',
            projectId: input.projectId,
            routeId: input.routeId,
            storage: input.storage,
          });
        });
        transaction.addEventListener(
          'complete',
          () => {
            resolve();
          },
          { once: true },
        );
        transaction.addEventListener(
          'abort',
          () => {
            reject(refusal ?? transaction.error ?? new Error('Journaling the permanent delete was aborted'));
          },
          { once: true },
        );
      });
    } finally {
      db.close();
    }
    return operationId;
  }, row);

/** Read one library journal row back as stored, or `undefined` when it is gone. */
export const readPendingOperation = async (operationId: string): Promise<unknown> =>
  target.evaluate(async (id) => {
    const databases = await indexedDB.databases();
    const handles = databases.find(({ name }) => name?.endsWith('fs-handles'))?.name;
    const name = handles === undefined ? undefined : `${handles.slice(0, -'fs-handles'.length)}db`;
    if (name === undefined || !databases.some((database) => database.name === name)) {
      throw new Error('The library database is missing');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener(
        'success',
        () => {
          resolve(request.result);
        },
        { once: true },
      );
      request.addEventListener(
        'error',
        () => {
          reject(request.error ?? new Error('Failed to open the library database'));
        },
        { once: true },
      );
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction('pendingProjectOperations').objectStore('pendingProjectOperations').get(id);
        request.addEventListener(
          'success',
          () => {
            resolve(request.result);
          },
          { once: true },
        );
        request.addEventListener(
          'error',
          () => {
            reject(request.error ?? new Error('Failed to read the library journal'));
          },
          { once: true },
        );
      });
    } finally {
      db.close();
    }
  }, operationId);
