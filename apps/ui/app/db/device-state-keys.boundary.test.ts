/*
 * Invariant I3 of the project identity blueprint: no device-local store, lock or route is keyed by project id alone,
 * except audit rows 9, 18, 20, 21 and 25 to 27. Two checks hold it, so that a new store keyed by project id fails here
 * until it is keyed by working copy or named against one of those rows:
 *
 * - every object store of the app database is keyed by a path on the allowlist;
 * - every device-state key builder in the app's sources (a `localStorage`, `sessionStorage`, IndexedDB or Web Lock name
 *   with a variable suffix) is classified by what its suffix names.
 *
 * A route's key is still its project id's migrated key until W7 mints keys; a builder fed the route's key is keyed by
 * working copy, as every store re-keyed by W5 is.
 */
// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import { metaConfig } from '#constants/meta.constants.js';

/** The audit rows whose state is shared by every copy of a project, and so may be keyed by project id. */
const sharedRows = new Set([9, 18, 20, 21, 25, 26, 27]);

/** What a device-state key's variable suffix names. */
type Keying =
  /** The route's key: its working copy's. */
  | Readonly<{ by: 'working-copy' }>
  /** Something other than a project: a chat, a file, a tab, a workspace, an account, an origin, a share or a repository. */
  | Readonly<{ by: 'chat' | 'file' | 'tab' | 'workspace' | 'account' | 'origin' | 'share' | 'repository' }>
  /** A project, for state every copy shares (an audit row in {@link sharedRows}). */
  | Readonly<{ by: 'project'; auditRow: number }>
  /** Not a storage key: a literal the scan finds in a file that also uses storage. */
  | Readonly<{ by: 'none'; reason: string }>;

/** The app database's stores and the one key path each may have. */
const appDatabaseStores: Readonly<Record<string, string>> = {
  editor: 'workingCopyId',
  projectLibraryStates: 'workingCopyId',
  pendingProjectOperations: 'operationId',
  appUiPreferences: 'id',
};

/** Indexes on the app database's stores. The library rows' project index looks up a lost row's key (OQ21). */
const appDatabaseIndexes: Readonly<Record<string, readonly string[]>> = {
  editor: [],
  projectLibraryStates: ['projectId'],
  pendingProjectOperations: [],
  appUiPreferences: [],
};

/** Every device-state key builder with a variable suffix, by its literal prefix. */
const deviceStateKeys: Readonly<Record<string, Keying>> = {
  'tau-agent-evidence:': { by: 'working-copy' },
  'tau-agent-evidence-feedback:': { by: 'working-copy' },
  'tau-editor-text-owed:': { by: 'working-copy' },
  'tau-geospec-candidate-consent:': { by: 'working-copy' },
  'tau-revision-close-owed:': { by: 'working-copy' },
  'tau:github-project:': { by: 'working-copy' },
  'tau:print:selected-machine:': { by: 'working-copy' },
  'tau:revisions-pin:': { by: 'working-copy' },
  'tau:tau-cloud-intent:': { by: 'working-copy' },
  'tau:chat-composer-trays:': { by: 'chat' },
  'tau:chat-todo-collapsed:': { by: 'chat' },
  'tau-chat-queue:': { by: 'file' },
  'tau-chat-ratings:': { by: 'file' },
  'tau-question-answers:': { by: 'file' },
  'tau-outbox-tab-': { by: 'tab' },
  'tau-anonymous-revisions:': { by: 'workspace' },
  'tau-revision-salt:': { by: 'workspace' },
  'tau:cloud-project-deletions:': { by: 'account' },
  'tau-deployment-answer:': { by: 'origin' },
  'tau-telemetry-policy:': { by: 'origin' },
  'tau-ui-deployment-mode:': { by: 'origin' },
  'tau:identity:': { by: 'origin' },
  'tau:shared-run-consent:': { by: 'share' },
  'tau:github-import:': { by: 'repository' },
  'tau:create-project:': { by: 'project', auditRow: 9 },
  'tau:delete-cloud-project:': { by: 'project', auditRow: 20 },
  'tau:open-cloud-project:': { by: 'project', auditRow: 21 },
  'tau-session.': { by: 'none', reason: 'a WebSocket subprotocol' },
};

const appRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');
const appsRoot = resolvePath(appRoot, '../..');

/** The browser app's sources: the app, and every client library (the `api-*` libraries run on the server). */
const sourceRoots = (): string[] => [
  appRoot,
  ...readdirSync(join(appsRoot, 'libs'))
    .filter((name) => !name.startsWith('api-'))
    .map((name) => join(appsRoot, 'libs', name, 'src'))
    .filter((path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    }),
];

const isSource = (path: string): boolean =>
  /\.tsx?$/u.test(path) &&
  !/\.(test|spec|stories|fixture|test-utils)\.tsx?$/u.test(path) &&
  !path.endsWith('.d.ts') &&
  !path.includes('/testing/') &&
  !path.includes('[__e2e]');

const walk = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'dist' ? [] : walk(path);
    }
    return isSource(path) ? [path] : [];
  });

/** A file that reaches device state: browser storage, IndexedDB or a Web Lock. */
const usesDeviceState = /localStorage|sessionStorage|indexedDB|navigator\.locks|withNamedLock/u;
/** A key prefix with a variable suffix: a literal ending in a separator, closed or followed by an interpolation. */
const keyPrefix = /["'`](tau[:-][\w.:-]*[.:_-])(?:["'`]|\$\{)/gu;

const scanDeviceStateKeys = (): Map<string, string[]> => {
  const found = new Map<string, string[]>();
  for (const root of sourceRoots()) {
    for (const path of walk(root)) {
      const text = readFileSync(path, 'utf8');
      if (!usesDeviceState.test(text)) {
        continue;
      }
      for (const [, prefix = ''] of text.matchAll(keyPrefix)) {
        found.set(prefix, [...(found.get(prefix) ?? []), relative(appsRoot, path)]);
      }
    }
  }
  return found;
};

describe('device state is keyed by working copy (project identity I3)', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("keys every store of the app database by a path on the allowlist, never a project's id", async () => {
    await new IndexedDbStorageProvider().getAppUiPreferences();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`${metaConfig.databasePrefix}db`);
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('The app database did not open'));
      });
    });
    try {
      const names = [...db.objectStoreNames];
      const transaction = db.transaction(names, 'readonly');
      const stores = Object.fromEntries(
        names.map((name) => {
          const store = transaction.objectStore(name);
          return [name, { keyPath: store.keyPath, indexes: [...store.indexNames] }];
        }),
      );

      expect(stores).toEqual(
        Object.fromEntries(
          Object.entries(appDatabaseStores).map(([name, keyPath]) => [
            name,
            { keyPath, indexes: appDatabaseIndexes[name] },
          ]),
        ),
      );
      expect(Object.values(stores).map(({ keyPath }) => keyPath)).not.toContain('projectId');
    } finally {
      db.close();
    }
  });

  it('classifies every device-state key builder, and keys one by project only for state every copy shares', () => {
    const found = scanDeviceStateKeys();
    const unclassified = [...found].filter(([prefix]) => !(prefix in deviceStateKeys));

    expect(unclassified, 'classify each new key in deviceStateKeys: a working copy, or a shared audit row').toEqual([]);
    expect(
      Object.keys(deviceStateKeys).filter((prefix) => !found.has(prefix)),
      'a classified key no source builds any more',
    ).toEqual([]);
    for (const [prefix, keying] of Object.entries(deviceStateKeys)) {
      if (keying.by === 'project') {
        expect(sharedRows, `${prefix} is keyed by project id alone`).toContain(keying.auditRow);
      }
    }
  });
});
