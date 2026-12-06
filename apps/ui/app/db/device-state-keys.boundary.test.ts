/*
 * Invariant I3 of the project identity blueprint: no device-local store, lock or route is keyed by project id alone,
 * except audit rows 9, 18, 20, 21 and 25 to 27. Two checks hold it, so that a new store keyed by project id fails here
 * until it is keyed by working copy or named against one of those rows:
 *
 * - every object store of the app database is keyed by a path on the allowlist;
 * - every device-state key builder in the app's sources (a `localStorage`, `sessionStorage`, IndexedDB or Web Lock name
 *   with a variable suffix) is classified by what its suffix names;
 * - every key a storage, database or lock call is handed that carries a project-id-named value (its argument, or the
 *   `const` it names), in the app, its client libraries, `packages/*` and `libs/*`, whatever its prefix, and every
 *   object store of any IndexedDB database whose key path names a project, is on an allowlist that cites its row.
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

/** Audit rows W5 re-keys by working copy: a key of one of them never waits for a later package. */
const workingCopyRows = new Set([13, 14, 15, 16, 17, 19, 22]);

/**
 * What a project-id-named value in a device-state key names.
 *
 * Until W7 mints keys, a route's key is its project id's migrated key and is still often named `projectId`: such a key is
 * keyed by working copy, under the audit row that re-keyed it.
 */
type ProjectNamedKeying =
  /** The route's key, its working copy's (a row W5 re-keyed). */
  | Readonly<{ by: 'working-copy'; auditRow: number }>
  /** The project's id, for state every copy shares: an audit row in {@link sharedRows}, or a lock it names. */
  | Readonly<{ by: 'project'; auditRow: number; reason?: string }>
  /** The project's id, re-keyed by a later work package of the blueprint (never a row W5 re-keys). */
  | Readonly<{ by: 'project'; auditRow: number; pending: 'W7' }>;

/**
 * Locks named by project id that every copy shares although their row re-keys its own lock: row 3 re-keys a route's lock
 * to `project:<routeId>`, and `project:<projectId>` stays the lock every Tau writer of the id holds beside it
 * (`packages/filesystem/src/project-directories.ts` `operationLocks`).
 */
const sharedLockRows = new Set([3]);

/**
 * Every device-state key carrying a project-id-named value, by file and key text (whitespace collapsed). A storage key,
 * database name or lock name with a project-id-named value fails here until it is listed with what it names.
 */
const projectNamedKeys: Readonly<Record<string, ProjectNamedKeying>> = {
  'apps/libs/ui-core/src/lib/cloud-open-lock.ts cloudOpenLockName(projectId)': { by: 'project', auditRow: 21 },
  'apps/libs/ui-core/src/lib/github-project-binding.ts key(projectId)': { by: 'working-copy', auditRow: 19 },
  // oxlint-disable-next-line no-template-curly-in-string -- the key quotes its source's template literal
  'apps/ui/app/hooks/use-cloud-projects.ts `tau:delete-cloud-project:${project.id}`': { by: 'project', auditRow: 20 },
  'apps/ui/app/hooks/use-machines-selection.ts storageKey(projectId)': { by: 'working-copy', auditRow: 19 },
  'apps/ui/app/lib/tau-cloud-intent.ts intentOwnerKey(projectId)': { by: 'working-copy', auditRow: 19 },
  'apps/ui/app/routes/w.$workspace.$project/chat-revisions-pin.ts storageKey(projectId)': {
    by: 'working-copy',
    auditRow: 19,
  },
  /* The browser host's `projectId` is its authority's route key: one host, and one log per chat, per copy. */
  // oxlint-disable-next-line no-template-curly-in-string -- the key quotes its source's template literal
  'packages/agent-host/src/browser.ts `tau-log-append:${options.projectId}/${requireChatPathSegment(chatId)}`': {
    by: 'working-copy',
    auditRow: 22,
  },
  // oxlint-disable-next-line no-template-curly-in-string -- the key quotes its source's template literal
  'packages/filesystem/src/mutation-pipeline.ts `project:${projectId}`': {
    by: 'project',
    auditRow: 3,
    reason: 'the identity lock every writer of the id holds beside its route lock',
  },
};

/** Object stores of any IndexedDB database whose key path names a project, by file and store. */
const projectNamedKeyPaths: Readonly<Record<string, ProjectNamedKeying>> = {
  /* The route store: W7 replaces it with `workingCopies`, keyed by `workingCopyId` (OQ13). */
  'apps/libs/files-ui/src/filesystem/handle-store.ts configsStoreName': { by: 'project', auditRow: 1, pending: 'W7' },
};

const appRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');
const appsRoot = resolvePath(appRoot, '../..');
const workspaceRoot = resolvePath(appsRoot, '..');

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

/** Every browser and host source a device-state key can be built in: the app's, and each package's and library's. */
const allSourceRoots = (): string[] => [
  ...sourceRoots(),
  ...['packages', 'libs'].flatMap((parent) =>
    readdirSync(join(workspaceRoot, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(workspaceRoot, parent, entry.name)),
  ),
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
      return ['node_modules', 'dist', 'testing'].includes(entry.name) ? [] : walk(path);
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

/** A call or property whose first argument is a storage key, a database name or a lock name. */
const keyedCall =
  /\.(?:getItem|setItem|removeItem)\s*\(|\blocks\.request\s*\(|\bwithNamedLock\s*\(|\bindexedDB\.open\s*\(|\bopenDB\s*\(|\.deleteDatabase\s*\(|\bcreateStore\s*\(|\bclaim\s*\(|\blockName\s*:/gu;
/** A value named for a project's id. */
const projectNamed = /\bproject(?:Id|ID)\b|\bproject\.id\b/u;
/** An object store and its key path. */
const objectStoreKeyPath = /\.createObjectStore\s*\(\s*([^,)]+?)\s*,\s*\{[^}]*?\bkeyPath\s*:\s*([^,}]+)/gu;

/**
 * The expression at `start`, up to the first `,` `;` or closing bracket outside brackets and template literals.
 *
 * @param text - The source.
 * @param start - Where the expression begins.
 * @returns The expression, whitespace collapsed.
 */
const expressionAt = (text: string, start: number): string => {
  let depth = 0;
  let inTemplate = false;
  let end = start;
  for (; end < text.length; end++) {
    const character = text[end] ?? '';
    if (character === '`') {
      inTemplate = !inTemplate;
    } else if (!inTemplate && '([{'.includes(character)) {
      depth += 1;
    } else if (!inTemplate && ')]}'.includes(character)) {
      if (depth === 0) {
        break;
      }
      depth -= 1;
    } else if (!inTemplate && depth === 0 && (character === ',' || character === ';')) {
      break;
    }
  }
  return text.slice(start, end).split(/\s+/u).join(' ').trim();
};

/** Every source of every root, once (the app's own sources are under `apps`). */
const allSources = (): string[] => [...new Set(allSourceRoots().flatMap((root) => walk(root)))];

/**
 * Each key a storage, database or lock call is handed, with the `const` a bare name refers to, that names a project's
 * id; by file and key text.
 */
const scanProjectNamedKeys = (): Set<string> => {
  const found = new Set<string>();
  for (const path of allSources()) {
    const text = readFileSync(path, 'utf8');
    for (const call of text.matchAll(keyedCall)) {
      const key = expressionAt(text, call.index + call[0].length);
      const named = [key];
      if (/^[$A-Z_a-z][\w$]*$/u.test(key)) {
        const declarations = [
          ...text
            .slice(0, call.index)
            .matchAll(
              new RegExp(String.raw`\b(?:const|let)\s+${key.replaceAll('$', String.raw`\$`)}\s*(?::[^=]+)?=\s*`, 'gu'),
            ),
        ];
        const declaration = declarations.at(-1);
        if (declaration !== undefined) {
          named.push(expressionAt(text, declaration.index + declaration[0].length));
        }
      }
      if (named.some((expression) => projectNamed.test(expression))) {
        found.add(`${relative(workspaceRoot, path)} ${key}`);
      }
    }
  }
  return found;
};

/** Each object store of any database whose key path names a project, by file and store. */
const scanProjectNamedKeyPaths = (): Set<string> => {
  const found = new Set<string>();
  for (const path of allSources()) {
    for (const [, store = '', keyPath = ''] of readFileSync(path, 'utf8').matchAll(objectStoreKeyPath)) {
      if (/project/iu.test(keyPath)) {
        found.add(`${relative(workspaceRoot, path)} ${store}`);
      }
    }
  }
  return found;
};

/**
 * Whether a project-named key is allowed: a working copy's under a row W5 re-keyed, the project's under a row every copy
 * shares, or the project's under a row a later package re-keys.
 *
 * @param keying - What the key names.
 * @returns Why it is not allowed, or `undefined`.
 */
const disallowed = (keying: ProjectNamedKeying): string | undefined => {
  if (keying.by === 'working-copy') {
    return workingCopyRows.has(keying.auditRow) ? undefined : `row ${String(keying.auditRow)} is not one W5 re-keys`;
  }
  if ('pending' in keying) {
    return workingCopyRows.has(keying.auditRow) ? `row ${String(keying.auditRow)} is W5's own` : undefined;
  }
  return sharedRows.has(keying.auditRow) || sharedLockRows.has(keying.auditRow)
    ? undefined
    : `row ${String(keying.auditRow)} is not shared by every copy`;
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

  it('lists every storage key, database name, lock name and key path that names a project, against its audit row', () => {
    const keys = scanProjectNamedKeys();
    const keyPaths = scanProjectNamedKeyPaths();

    expect(
      [...keys].filter((key) => !(key in projectNamedKeys)),
      'list each key in projectNamedKeys: the working copy it names, or the shared audit row',
    ).toEqual([]);
    expect(
      Object.keys(projectNamedKeys).filter((key) => !keys.has(key)),
      'a listed key no source builds any more',
    ).toEqual([]);
    expect(
      [...keyPaths].filter((store) => !(store in projectNamedKeyPaths)),
      'list each store in projectNamedKeyPaths: no store is keyed by project id alone',
    ).toEqual([]);
    expect(
      Object.keys(projectNamedKeyPaths).filter((store) => !keyPaths.has(store)),
      'a listed store no source creates any more',
    ).toEqual([]);
    expect(
      Object.entries({ ...projectNamedKeys, ...projectNamedKeyPaths }).flatMap(([key, keying]) => {
        const reason = disallowed(keying);
        return reason === undefined ? [] : [`${key}: ${reason}`];
      }),
    ).toEqual([]);
  });
});
