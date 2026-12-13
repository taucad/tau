/* oxlint-disable tau-lint/no-direct-indexeddb -- The migration check seeds and reads the persisted storage contract itself. */
/* oxlint-disable eslint/no-await-in-loop -- Directory-handle traversal and seeding are path-ordered and sequential. */
/**
 * The working-copies migration check in a real browser (project identity W11, OQ13): a pre-W7 profile in the shape of
 * the operator diagnostic, seeded into a page's own storage, upgraded by the app, and read back.
 *
 * Shared by the browser suite against the built app (`working-copies-migration.spec.ts`, CI) and the Node suite against
 * a deployed origin (`working-copies-migration.staging.test.ts`, taucad.dev). Each page function here is passed to the
 * page as its source text (`target.evaluate`, Playwright's `page.evaluate`), so it closes over nothing and takes the
 * profile as its argument.
 *
 * The profile is the diagnostic's shape at a smaller size: the five pairs, each with one copy in Home (OPFS) and one in
 * a connected folder and the Home copy bound by its route row, with the diagnostic's `.tau` entries, cloud states and
 * Trash mirror, plus a few projects with no twin in each root. The full 84 + 302 shape is the unit suite's
 * (`apps/ui/app/runtime/working-copies-migration.test.ts`). The connected folder is a directory of the origin's
 * private file system stored as a picked folder's handle, as the workspace-connection suite picks one. Every name and
 * id is synthetic. The diagnostic did not read `.git`; each pair's evidence is chosen to cover one detection outcome.
 *
 * @module
 */

/** One copy of a project: where it is and what its directory holds. */
export type MigrationCopy = Readonly<{
  root: 'home' | 'folder';
  directory: string;
  name: string;
  projectId: string;
  /** The `.tau` entries it holds beside `project.json`. */
  tau: readonly string[];
  chatId: string;
  /** Its `.git`, a repository on an unborn `main`: record devices, and whether a remote names its project's cloud repository. */
  git?: Readonly<{ current?: readonly string[]; retired?: readonly string[]; cloudRemote?: boolean }>;
  /** In Trash by its own `.tau/library.json`. */
  inTrash?: boolean;
}>;

/** One project of the profile: one copy, or a pair, and what registration should conclude for the folder twin. */
export type MigrationProject = Readonly<{
  projectId: string;
  copies: readonly MigrationCopy[];
  /** The cloud intent kept by project id (`connected`), if any. */
  cloudIntent?: 'connected';
  /** The hold the twin's row should carry; absent for a twin that joins and for a project with one copy. */
  expectedHold?: Readonly<{ devices: readonly string[] }>;
}>;

/** The profile a page is seeded with. */
export type MigrationProfile = Readonly<{
  folderName: string;
  workspaceId: string;
  projects: readonly MigrationProject[];
}>;

const device = (index: number): string => `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
const pairId = (index: number): string => `proj_pair${String(index).padStart(17, '0')}`;

const pair = (
  index: number,
  options: Readonly<{
    homeTau: readonly string[];
    folderTau: readonly string[];
    homeGit?: MigrationCopy['git'];
    folderGit?: MigrationCopy['git'];
    folderInTrash?: boolean;
    cloudIntent?: 'connected';
    expectedHold: Readonly<{ devices: readonly string[] }> | undefined;
  }>,
): MigrationProject => {
  const projectId = pairId(index);
  return {
    projectId,
    copies: [
      {
        root: 'home',
        directory: `home-pair-${String(index)}`,
        name: `Migration pair ${String(index)} Home`,
        projectId,
        tau: options.homeTau,
        chatId: `chat_home${String(index).padStart(4, '0')}`,
        ...(options.homeGit === undefined ? {} : { git: options.homeGit }),
      },
      {
        root: 'folder',
        directory: `folder-pair-${String(index)}`,
        name: `Migration pair ${String(index)} Folder`,
        projectId,
        tau: options.folderTau,
        chatId: `chat_fold${String(index).padStart(4, '0')}`,
        ...(options.folderGit === undefined ? {} : { git: options.folderGit }),
        ...(options.folderInTrash === true ? { inTrash: true } : {}),
      },
    ],
    ...(options.cloudIntent === undefined ? {} : { cloudIntent: options.cloudIntent }),
    ...(options.expectedHold === undefined ? {} : { expectedHold: options.expectedHold }),
  };
};

const single = (root: 'home' | 'folder', index: number): MigrationProject => {
  const projectId = `proj_${root === 'home' ? 'home' : 'fold'}${String(index).padStart(17, '0')}`;
  return {
    projectId,
    copies: [
      {
        root,
        directory: `${root}-${String(index)}`,
        name: `Migration ${root === 'home' ? 'Home' : 'Folder'} ${String(index)}`,
        projectId,
        tau: ['chats'],
        chatId: `chat_${root}single${String(index)}`,
      },
    ],
  };
};

/**
 * The profile: the diagnostic's five pairs in its order (its `.tau` lists, cloud states and the Trash mirror of the
 * fifth folder copy), three projects with no twin in each root.
 */
export const migrationProfile: MigrationProfile = {
  folderName: 'migration-connected-folder',
  workspaceId: 'wsp_migrationbrowser00000',
  projects: [
    pair(1, {
      homeTau: ['artifacts', 'chats', 'index', 'parameters', 'runs', 'workbench'],
      folderTau: ['chats', 'index', 'parameters', 'runs', 'workbench'],
      homeGit: { current: [device(1)], cloudRemote: true },
      folderGit: { current: [device(2)], cloudRemote: true },
      cloudIntent: 'connected',
      expectedHold: undefined,
    }),
    pair(2, {
      homeTau: ['artifacts', 'chats', 'export', 'index', 'parameters', 'runs', 'workbench'],
      folderTau: ['chats', 'index', 'parameters', 'runs', 'workbench'],
      homeGit: { current: [device(3)] },
      folderGit: { current: [device(4)] },
      expectedHold: undefined,
    }),
    pair(3, {
      homeTau: ['chats', 'index', 'parameters', 'workbench'],
      folderTau: ['chats', 'index', 'parameters', 'workbench'],
      homeGit: { current: [device(6)], retired: [device(5)], cloudRemote: true },
      folderGit: { current: [device(5)], cloudRemote: true },
      cloudIntent: 'connected',
      expectedHold: { devices: [device(5)] },
    }),
    pair(4, {
      homeTau: ['chats', 'index', 'parameters', 'workbench'],
      folderTau: ['chats', 'index', 'parameters', 'workbench'],
      expectedHold: undefined,
    }),
    pair(5, {
      homeTau: ['chats', 'index', 'parameters', 'workbench'],
      folderTau: ['artifacts', 'chats', 'library.json', 'offloaded-tool-results', 'parameters', 'runs', 'workbench'],
      folderGit: { cloudRemote: true },
      folderInTrash: true,
      expectedHold: { devices: [] },
    }),
    single('home', 1),
    single('home', 2),
    single('home', 3),
    single('folder', 1),
    single('folder', 2),
    single('folder', 3),
  ],
};

/** Every copy of the profile. */
export const migrationCopies = (profile: MigrationProfile): MigrationCopy[] =>
  profile.projects.flatMap((project) => project.copies);

/**
 * Page function, run on a static file of the origin after the app has started there once (so its library database
 * exists at its current version): empty the origin's private file system, write every copy, put the route store back
 * at version 4 holding one `configs` row per project bound to its first copy, the folder granted and Home pinned, and
 * write the device state an older build kept by project id: library rows, layouts, composer drafts and cloud intents.
 *
 * @param profile - The profile.
 */
export const seedPreWorkingCopiesProfile = async (profile: MigrationProfile): Promise<void> => {
  const done = async (request: IDBRequest | IDBTransaction): Promise<void> =>
    new Promise((resolve, reject) => {
      if ('objectStoreNames' in request && !('result' in request)) {
        request.addEventListener('complete', () => {
          resolve();
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('transaction failed'));
        });
        request.addEventListener('abort', () => {
          reject(request.error ?? new Error('transaction aborted'));
        });
        return;
      }
      request.addEventListener('success', () => {
        resolve();
      });
      request.addEventListener('error', () => {
        reject((request as IDBRequest).error ?? new Error('request failed'));
      });
      /* A delete or an older-version open waits for every other connection to close: on this static file none should
       * be open, so one that is (another tab of the origin, or a worker still alive) fails the seed at once. */
      request.addEventListener('blocked', () => {
        reject(new Error('Another connection to the database is open, so the seed cannot replace it'));
      });
    });
  const databases = await indexedDB.databases();
  const handlesName = databases.find(({ name }) => name?.endsWith('fs-handles'))?.name;
  if (handlesName === undefined) {
    throw new Error('The app has not created its handle database on this origin yet');
  }
  const appName = `${handlesName.slice(0, -'fs-handles'.length)}db`;
  if (!databases.some(({ name }) => name === appName)) {
    throw new Error('The app has not created its library database on this origin yet');
  }

  /* The files: Home is the private file system's root, and the folder one directory in it. */
  const root = await navigator.storage.getDirectory();
  for await (const name of (root as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) {
    await root.removeEntry(name, { recursive: true });
  }
  const folder = await root.getDirectoryHandle(profile.folderName, { create: true });
  const write = async (base: FileSystemDirectoryHandle, path: string, text: string): Promise<void> => {
    const segments = path.split('/');
    const name = segments.pop()!;
    let directory = base;
    for (const segment of segments) {
      directory = await directory.getDirectoryHandle(segment, { create: true });
    }
    const file = await directory.getFileHandle(name, { create: true });
    const writable = await file.createWritable();
    await writable.write(text);
    await writable.close();
  };
  const now = Date.now();
  const writeCopy = async (copy: MigrationCopy): Promise<void> => {
    const base = copy.root === 'home' ? root : folder;
    const at = (path: string): string => `${copy.directory}/${path}`;
    await write(
      base,
      at('tau.json'),
      JSON.stringify({
        $schema: 'https://tau.new/schemas/tau-v1.json',
        name: copy.name,
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.ts' } },
      }),
    );
    await write(base, at('main.ts'), `// ${copy.directory}\n`);
    await write(base, at('.tau/project.json'), JSON.stringify({ version: 1, projectId: copy.projectId }));
    await write(
      base,
      at(`.tau/chats/${copy.chatId}/chat.json`),
      `${JSON.stringify({ id: copy.chatId, resourceId: copy.projectId, name: `Chat of ${copy.name}`, createdAt: now, updatedAt: now }, undefined, 2)}\n`,
    );
    for (const entry of copy.tau) {
      if (entry === 'chats') {
        continue;
      }
      await (entry === 'library.json'
        ? write(base, at('.tau/library.json'), JSON.stringify(copy.inTrash === true ? { deletedAt: now } : {}))
        : write(base, at(`.tau/${entry}/.keep`), ''));
    }
    if (copy.git !== undefined) {
      /* A repository, as every build and Git itself leave one: `HEAD` names the branch (unborn here). A `.git` with
       * only a `config` is not one; the store does not re-initialise it, so its line stays unknown and History loads
       * for as long as the copy is open. */
      await write(base, at('.git/HEAD'), 'ref: refs/heads/main\n');
      const url = `https://api.example.test/v1/git/${copy.projectId}.git`;
      await write(
        base,
        at('.git/config'),
        [
          '[core]',
          '\trepositoryformatversion = 0',
          ...(copy.git.cloudRemote === true ? ['[remote "tau"]', `\turl = ${url}`] : []),
          '',
        ].join('\n'),
      );
      if (copy.git.current !== undefined) {
        await write(
          base,
          at('.git/ops-devices.json'),
          `${JSON.stringify({ version: 1, devices: { web: copy.git.current[0] }, retired: copy.git.retired ?? [] })}\n`,
        );
      }
    }
  };
  for (const project of profile.projects) {
    for (const copy of project.copies) {
      await writeCopy(copy);
    }
  }

  /* The route store, as an older build left it: version 4. */
  await done(indexedDB.deleteDatabase(handlesName));
  const opened = indexedDB.open(handlesName, 4);
  opened.addEventListener('upgradeneeded', () => {
    opened.result.createObjectStore('handles');
    opened.result.createObjectStore('configs', { keyPath: 'projectId' });
    opened.result.createObjectStore('workspaces', { keyPath: 'workspaceId' });
    opened.result.createObjectStore('meta', { keyPath: 'key' });
  });
  await done(opened);
  const handles = opened.result;
  const routes = handles.transaction(['handles', 'configs', 'workspaces', 'meta'], 'readwrite');
  for (const project of profile.projects) {
    const [bound] = project.copies;
    routes.objectStore('configs').put(
      bound!.root === 'home'
        ? { projectId: project.projectId, backend: 'opfs', providerBasePath: bound!.directory }
        : {
            projectId: project.projectId,
            backend: 'webaccess',
            workspaceId: profile.workspaceId,
            providerBasePath: bound!.directory,
          },
    );
  }
  routes.objectStore('workspaces').put({
    workspaceId: profile.workspaceId,
    name: profile.folderName,
    slug: profile.folderName,
    lastConnectedAt: now,
  });
  routes.objectStore('handles').put(folder, profile.workspaceId);
  routes.objectStore('meta').put({ key: 'home-storage-backend', backend: 'opfs' });
  await done(routes);
  handles.close();

  /* The device state, by project id. */
  const app = indexedDB.open(appName);
  await done(app);
  const state = app.result.transaction(['projectLibraryStates', 'editor'], 'readwrite');
  for (const [index, project] of profile.projects.entries()) {
    state.objectStore('projectLibraryStates').put({
      workingCopyId: project.projectId,
      projectId: project.projectId,
      lastActivityAt: now - index * 60_000,
    });
    if (project.copies.length > 1) {
      state.objectStore('editor').put({
        workingCopyId: project.projectId,
        openFiles: [],
        activePaneId: undefined,
        focusedChatId: project.copies[0]!.chatId,
        panelState: {},
        fileSidebars: {},
        graphicsBackendPreferences: {},
        updatedAt: now,
      });
    }
  }
  await done(state);
  app.result.close();
  for (const project of profile.projects) {
    if (project.copies.length > 1) {
      await write(
        root,
        `.tau/composers/chats/${project.projectId}/${project.copies[0]!.chatId}.json`,
        JSON.stringify({ version: 1, mode: 'agent' }),
      );
    }
    if (project.cloudIntent !== undefined) {
      localStorage.setItem(`tau:tau-cloud-intent:${project.projectId}`, project.cloudIntent);
    }
  }
  localStorage.setItem('tau:home-backend', 'opfs');
};

/** What the page holds after the app has run: its working-copy rows, the project directories and its device state. */
export type MigratedState = Readonly<{
  /** The route store's version, and how many `configs` rows it still holds. */
  version: number;
  configs: number;
  rows: ReadonlyArray<
    Readonly<{
      workingCopyId: string;
      projectId: string;
      backend: string;
      providerBasePath: string;
      origin?: string;
      cloudHeld?: Readonly<{ devices: readonly string[] }>;
    }>
  >;
  /** Each project directory's files, by `<root>/<directory>/<path>`, with their text. */
  files: Readonly<Record<string, string>>;
  libraryKeys: readonly string[];
  editorKeys: readonly string[];
  drafts: readonly string[];
}>;

/**
 * Page function: read what the app left. Only the profile's own project directories are read, since the app keeps its
 * own state beside them in each root.
 *
 * @param profile - The profile.
 * @returns The state.
 */
export const readMigratedState = async (profile: MigrationProfile): Promise<MigratedState> => {
  const result = async <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('request failed'));
      });
    });
  const databases = await indexedDB.databases();
  const handlesName = databases.find(({ name }) => name?.endsWith('fs-handles'))?.name ?? 'tau-fs-handles';
  const handles = await result(indexedDB.open(handlesName));
  const { version } = handles;
  const configs = await result(handles.transaction('configs').objectStore('configs').count());
  const rows = handles.objectStoreNames.contains('workingCopies')
    ? ((await result(
        handles.transaction('workingCopies').objectStore('workingCopies').getAll(),
      )) as MigratedState['rows'])
    : [];
  handles.close();
  const app = await result(indexedDB.open(`${handlesName.slice(0, -'fs-handles'.length)}db`));
  const libraryKeys = (await result(
    app.transaction('projectLibraryStates').objectStore('projectLibraryStates').getAllKeys(),
  )) as string[];
  const editorKeys = (await result(app.transaction('editor').objectStore('editor').getAllKeys())) as string[];
  app.close();

  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(profile.folderName);
  const files: Record<string, string> = {};
  const walk = async (directory: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
    for await (const [name, entry] of (
      directory as FileSystemDirectoryHandle & {
        entries(): AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]>;
      }
    ).entries()) {
      if (entry.kind === 'directory') {
        await walk(entry, `${prefix}/${name}`);
      } else {
        const file = await entry.getFile();
        files[`${prefix}/${name}`] = await file.text();
      }
    }
  };
  for (const project of profile.projects) {
    for (const copy of project.copies) {
      const base = copy.root === 'home' ? root : folder;
      try {
        await walk(await base.getDirectoryHandle(copy.directory), `${copy.root}/${copy.directory}`);
      } catch {
        files[`${copy.root}/${copy.directory}`] = 'missing';
      }
    }
  }
  const drafts: string[] = [];
  try {
    const tau = await root.getDirectoryHandle('.tau');
    const composers = await tau.getDirectoryHandle('composers');
    const chats = await composers.getDirectoryHandle('chats');
    for await (const name of (chats as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }).keys()) {
      drafts.push(name);
    }
  } catch {
    // No composer records at all: every expected draft is then reported missing.
  }
  return { version, configs, rows, files, libraryKeys, editorKeys, drafts };
};

/** One copy in its project: `index` 0 is the bound copy. */
type CopyAt = {
  readonly project: MigrationProfile['projects'][number];
  readonly copy: MigrationProfile['projects'][number]['copies'][number];
  readonly index: number;
};

/**
 * The expectations on one copy's row: its project, its key and its hold.
 *
 * @param at - The copy, its project and its place in the project; the first is the bound copy.
 * @param after - The state read after the app's first pass.
 * @param fail - Records a failed expectation.
 */
const copyFailures = (
  { project, copy, index }: CopyAt,
  after: MigratedState,
  fail: (message: string) => void,
): void => {
  const row = after.rows.find(
    (candidate) =>
      candidate.providerBasePath === copy.directory &&
      candidate.backend === (copy.root === 'home' ? 'opfs' : 'webaccess'),
  );
  if (row === undefined) {
    fail(`${copy.directory} has no row`);
    return;
  }
  if (row.projectId !== project.projectId) {
    fail(`${copy.directory}'s row holds ${row.projectId}`);
  }
  if (index === 0 && (row.workingCopyId !== project.projectId || row.origin !== 'migrated')) {
    fail(`${copy.directory}, the bound copy, is not the migrated row keyed by its project id`);
  }
  if (index > 0) {
    if (!/^wc_[\w-]{21}$/u.test(row.workingCopyId)) {
      fail(`${copy.directory}, the twin, has key ${row.workingCopyId}, not a minted one`);
    }
    const expected = project.expectedHold;
    if (JSON.stringify(row.cloudHeld) !== JSON.stringify(expected)) {
      fail(`${copy.directory} is held ${JSON.stringify(row.cloudHeld)}, expected ${JSON.stringify(expected)}`);
    }
    if (after.editorKeys.includes(row.workingCopyId)) {
      fail(`${copy.directory}, never opened, already has a layout`);
    }
  } else if (row.cloudHeld !== undefined) {
    fail(`${copy.directory}, the bound copy, is held`);
  }
};

/**
 * Whether the app's first start on this origin has created its route store and app database, which the seed
 * replaces. Runs in the page.
 *
 * @returns True once both databases exist.
 */
export const appDatabasesExist = async (): Promise<boolean> => {
  const databases = await indexedDB.databases();
  const names = databases.map(({ name }) => name ?? '');
  return names.some((name) => name.endsWith('fs-handles')) && names.some((name) => name.endsWith('db'));
};

/**
 * What the migration must have left (I8, OQ13, OQ18, OQ20): one row per directory, the bound copy of each project on
 * its project-id key with its device state, every other copy on a minted key, the holds the evidence calls for,
 * `configs` kept, and every project file as it was seeded.
 *
 * @param profile - The profile.
 * @param before - The state read right after seeding, before the app ran.
 * @param after - The state read after the app's first pass.
 * @returns Each failed expectation, in words; empty when the migration holds.
 */
export const migrationFailures = (profile: MigrationProfile, before: MigratedState, after: MigratedState): string[] => {
  const failures: string[] = [];
  const copies = migrationCopies(profile);
  const fail = (message: string): void => {
    failures.push(message);
  };
  if (after.version !== 5) {
    fail(`the route store is at version ${String(after.version)}, not 5`);
  }
  if (after.configs !== profile.projects.length) {
    fail(`configs holds ${String(after.configs)} rows, not the ${String(profile.projects.length)} it was seeded with`);
  }
  if (after.rows.length !== copies.length) {
    fail(`${String(after.rows.length)} working-copy rows for ${String(copies.length)} directories`);
  }
  for (const project of profile.projects) {
    for (const [index, copy] of project.copies.entries()) {
      copyFailures({ project, copy, index }, after, fail);
    }
    if (!after.libraryKeys.includes(project.projectId)) {
      fail(`the library row of ${project.projectId} is gone`);
    }
    if (project.copies.length > 1) {
      if (!after.editorKeys.includes(project.projectId)) {
        fail(`the layout of ${project.projectId} is gone`);
      }
      if (!after.drafts.includes(project.projectId)) {
        fail(`the drafts of ${project.projectId} are gone`);
      }
    }
  }
  const keys = after.rows.map((row) => row.workingCopyId);
  if (new Set(keys).size !== keys.length) {
    fail('two rows share a key');
  }
  for (const [path, text] of Object.entries(before.files)) {
    if (after.files[path] !== text) {
      fail(`${path} changed or was removed`);
    }
  }
  for (const path of Object.keys(after.files)) {
    if (!(path in before.files)) {
      fail(`${path} was written`);
    }
  }
  return failures;
};
