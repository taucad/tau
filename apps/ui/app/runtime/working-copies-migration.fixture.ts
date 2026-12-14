/**
 * A synthetic profile in the shape of the operator diagnostic of 2026-11-20 (project identity blueprint, Problem
 * Statement; W11), for the migration test of the working-copies store upgrade.
 *
 * Only the diagnostic's structure is kept: Home (OPFS) holds 84 project directories and one connected File System
 * Access folder holds 302; five project ids are carried by one copy in each root, with the Home copy bound by the route
 * row; the `.tau` entries each copy holds; which copy of a pair is the earlier and by how long; and the cloud state of
 * each pair (connected twice, none twice, deleted once). Every name, path, id and time is synthetic. The diagnostic did
 * not read `.git`, so each pair's byte-copy evidence is chosen here to cover each outcome detection rules on (F8, OQ20).
 *
 * The roots are in-memory File System Access handle trees, read through the real providers (`OPFSProvider` and
 * `FileSystemAccessProvider` share the family). A handle survives an IndexedDB write by reference, as a browser's
 * serializable `FileSystemHandle` does: {@link keepHandlesByReference}.
 *
 * @module
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { File } from 'node:buffer';
import { vi } from 'vitest';
import { projectIdSchema, serializeProjectManifest, projectToManifest } from '@taucad/types';
import type { ProjectId } from '@taucad/types';
import { projectIdentityPath, serializeProjectIdentity } from '@taucad/project-core/identity';

/* ------------------------------------------------------------------------------------------------------------------ */
/* In-memory File System Access handles. */

type MemoryFile = { kind: 'file'; bytes: Uint8Array<ArrayBuffer>; lastModified: number };
type MemoryEntry = MemoryFile | { kind: 'directory'; handle: MemoryDirectoryHandle };

const notFound = (name: string): DOMException => new DOMException(`Not found: ${name}`, 'NotFoundError');

/** A file handle over one entry of its parent's table. */
class MemoryFileHandle {
  // oxlint-disable-next-line @typescript-eslint/parameter-properties -- erasableSyntaxOnly forbids parameter properties
  public readonly name: string;
  readonly #parent: Map<string, MemoryEntry>;
  readonly #entry: MemoryFile;

  public constructor(name: string, parent: Map<string, MemoryEntry>, entry: MemoryFile) {
    this.name = name;
    this.#parent = parent;
    this.#entry = entry;
  }

  public get kind(): 'file' {
    return 'file';
  }

  public async getFile(): Promise<File> {
    if (this.#parent.get(this.name) !== this.#entry) {
      throw notFound(this.name);
    }
    return new File([this.#entry.bytes], this.name, { lastModified: this.#entry.lastModified });
  }

  public async createWritable(options?: { keepExistingData?: boolean }): Promise<{
    write: (data: unknown) => Promise<void>;
    close: () => Promise<void>;
    abort: () => Promise<void>;
  }> {
    let content = options?.keepExistingData === true ? [...this.#entry.bytes] : [];
    let position = 0;
    const entry = this.#entry;
    return {
      write: async (data: unknown) => {
        const command = typeof data === 'object' && data !== null && 'type' in data ? (data as WriteParams) : undefined;
        if (command?.type === 'seek') {
          position = command.position ?? 0;
          return;
        }
        if (command?.type === 'truncate') {
          content = content.slice(0, command.size ?? 0);
          return;
        }
        const payload = command?.type === 'write' ? command.data : data;
        const bytes =
          typeof payload === 'string'
            ? new TextEncoder().encode(payload)
            : payload instanceof Blob
              ? new Uint8Array(await payload.arrayBuffer())
              : ArrayBuffer.isView(payload)
                ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
                : new Uint8Array(payload as ArrayBuffer);
        const at = command?.type === 'write' && typeof command.position === 'number' ? command.position : position;
        for (const [offset, byte] of bytes.entries()) {
          content[at + offset] = byte;
        }
        position = at + bytes.byteLength;
      },
      close: async () => {
        entry.bytes = Uint8Array.from(content);
        entry.lastModified = Date.now();
      },
      abort: async () => undefined,
    };
  }

  public async isSameEntry(other: unknown): Promise<boolean> {
    return other instanceof MemoryFileHandle && other.#entry === this.#entry;
  }
}

/** A directory handle over a table of named entries. */
class MemoryDirectoryHandle {
  // oxlint-disable-next-line @typescript-eslint/parameter-properties -- erasableSyntaxOnly forbids parameter properties
  public readonly name: string;
  readonly #children = new Map<string, MemoryEntry>();

  public constructor(name: string) {
    this.name = name;
  }

  public get kind(): 'directory' {
    return 'directory';
  }

  public async queryPermission(): Promise<PermissionState> {
    return 'granted';
  }

  public async requestPermission(): Promise<PermissionState> {
    return 'granted';
  }

  public async getFileHandle(name: string, options?: { create?: boolean }): Promise<MemoryFileHandle> {
    const found = this.#children.get(name);
    if (found?.kind === 'file') {
      return new MemoryFileHandle(name, this.#children, found);
    }
    if (found !== undefined) {
      throw new DOMException(`Is a directory: ${name}`, 'TypeMismatchError');
    }
    if (options?.create !== true) {
      throw notFound(name);
    }
    const entry: MemoryFile = { kind: 'file', bytes: new Uint8Array(0), lastModified: Date.now() };
    this.#children.set(name, entry);
    return new MemoryFileHandle(name, this.#children, entry);
  }

  public async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MemoryDirectoryHandle> {
    const found = this.#children.get(name);
    if (found?.kind === 'directory') {
      return found.handle;
    }
    if (found !== undefined) {
      throw new DOMException(`Is a file: ${name}`, 'TypeMismatchError');
    }
    if (options?.create !== true) {
      throw notFound(name);
    }
    const handle = new MemoryDirectoryHandle(name);
    this.#children.set(name, { kind: 'directory', handle });
    return handle;
  }

  public async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    const found = this.#children.get(name);
    if (found === undefined) {
      throw notFound(name);
    }
    if (found.kind === 'directory' && options?.recursive !== true && found.handle.#children.size > 0) {
      throw new DOMException(`Directory not empty: ${name}`, 'InvalidModificationError');
    }
    this.#children.delete(name);
  }

  public async *entries(): AsyncGenerator<[string, MemoryFileHandle | MemoryDirectoryHandle]> {
    for (const [name, entry] of this.#children) {
      yield [name, entry.kind === 'file' ? new MemoryFileHandle(name, this.#children, entry) : entry.handle];
    }
  }

  public async *keys(): AsyncGenerator<string> {
    for (const name of this.#children.keys()) {
      yield name;
    }
  }

  public async *values(): AsyncGenerator<MemoryFileHandle | MemoryDirectoryHandle> {
    for await (const [, handle] of this.entries()) {
      yield handle;
    }
  }

  public async isSameEntry(other: unknown): Promise<boolean> {
    return other === this;
  }

  public async resolve(other: unknown): ReturnType<FileSystemDirectoryHandle['resolve']> {
    if (other === this) {
      return [];
    }
    for (const [name, entry] of this.#children) {
      if (entry.kind === 'directory') {
        // oxlint-disable-next-line no-await-in-loop -- a depth-first walk of an in-memory tree.
        const below = await entry.handle.resolve(other);
        if (below !== null) {
          return [name, ...below];
        }
      }
    }
    return null;
  }

  /** Write one file, creating its directories, with the modification time given (the root's own clock otherwise). */
  public put(path: string, content: string | Uint8Array<ArrayBuffer>, lastModified = Date.now()): void {
    const [segment = '', ...rest] = path.split('/');
    if (rest.length === 0) {
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
      this.#children.set(segment, { kind: 'file', bytes, lastModified });
      return;
    }
    let found = this.#children.get(segment);
    if (found === undefined) {
      found = { kind: 'directory', handle: new MemoryDirectoryHandle(segment) };
      this.#children.set(segment, found);
    }
    if (found.kind !== 'directory') {
      throw new Error(`Not a directory: ${segment}`);
    }
    found.handle.put(rest.join('/'), content, lastModified);
  }

  /** Every file below this directory, by its path, with its bytes as text and its modification time. */
  public snapshot(prefix = ''): Map<string, string> {
    const files = new Map<string, string>();
    for (const [name, entry] of this.#children) {
      const path = `${prefix}${name}`;
      if (entry.kind === 'file') {
        files.set(path, `${new TextDecoder().decode(entry.bytes)}@${String(entry.lastModified)}`);
      } else {
        files.set(`${path}/`, 'directory');
        for (const [below, value] of entry.handle.snapshot(`${path}/`)) {
          files.set(below, value);
        }
      }
    }
    return files;
  }
}

/** One in-memory root: what a test hands the providers as `FileSystemDirectoryHandle`. @public */
export type MemoryRoot = MemoryDirectoryHandle;

/**
 * A new, empty in-memory root.
 *
 * @param name - The folder's name, as the browser's handle reports it.
 * @returns The root.
 * @public
 */
export const createMemoryRoot = (name: string): MemoryRoot => new MemoryDirectoryHandle(name);

/**
 * Keep each memory handle by reference through `structuredClone`, as a browser keeps a serializable
 * `FileSystemHandle` through an IndexedDB write: fake-indexeddb clones every value it stores and reads.
 *
 * @returns Restores the original `structuredClone`.
 * @public
 */
export const keepHandlesByReference = (): (() => void) => {
  const original = globalThis.structuredClone;
  vi.stubGlobal(
    'structuredClone',
    <Value>(value: Value, options?: StructuredSerializeOptions): Value =>
      value instanceof MemoryDirectoryHandle ? value : original(value, options),
  );
  return () => {
    vi.stubGlobal('structuredClone', original);
  };
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The profile. */

/** A record device id: the shape `.git/ops-devices.json` holds. */
const device = (index: number): string => `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;

/** What a copy's `.git` holds: its record devices, and whether a remote names its project's cloud repository. */
export type CopyGit = Readonly<{ current?: readonly string[]; retired?: readonly string[]; cloudRemote?: boolean }>;

/** How a pair was made and what byte-copy detection should conclude for its folder twin (OQ18, OQ20). @public */
export type DiagnosticPair = Readonly<{
  /** The project id both copies carry. */
  projectId: ProjectId;
  /** The diagnostic's cloud intent for the project (`connected`, none, or a deletion receipt). */
  cloud: 'connected' | 'none' | 'deleted';
  /** Which copy was written first, and how long before the other, in minutes (the diagnostic's `earlier`, `lag`). */
  earlier: 'home' | 'workspace';
  lagMinutes: number;
  /** The `.tau` entries each copy holds (the diagnostic's `tau` lists; `project.json` is the identity). */
  homeTau: readonly string[];
  workspaceTau: readonly string[];
  /** Each copy's `.git`; absent for a copy with none. */
  homeGit?: CopyGit;
  workspaceGit?: CopyGit;
  /** Whether the folder twin is in Trash by its own `.tau/library.json`. */
  workspaceInTrash: boolean;
  /** The hold registration should give the folder twin: its devices, or none for a copy that joins. */
  expectedHold: Readonly<{ devices: readonly string[] }> | undefined;
  /** Why, in the words of the rule that decides it. */
  rule: string;
}>;

const pairId = (index: number): ProjectId => projectIdSchema.parse(`proj_pair${String(index).padStart(17, '0')}`);

/** The Home project at `index` that has no twin. @public */
export const homeOnlyId = (index: number): ProjectId =>
  projectIdSchema.parse(`proj_home${String(index).padStart(17, '0')}`);

/** The folder project at `index` that has no twin. @public */
export const folderOnlyId = (index: number): ProjectId =>
  projectIdSchema.parse(`proj_fold${String(index).padStart(17, '0')}`);

/**
 * The five pairs, in the diagnostic's order. Each `.tau` list and the cloud, earlier and lag columns are the
 * diagnostic's; the `.git` evidence is chosen per pair.
 *
 * @public
 */
export const diagnosticPairs: readonly DiagnosticPair[] = [
  {
    projectId: pairId(1),
    cloud: 'connected',
    earlier: 'home',
    lagMinutes: 90,
    homeTau: ['artifacts', 'chats', 'index', 'parameters', 'project.json', 'runs', 'workbench'],
    workspaceTau: ['chats', 'index', 'parameters', 'project.json', 'runs', 'workbench'],
    homeGit: { current: [device(1)], cloudRemote: true },
    workspaceGit: { current: [device(2)], cloudRemote: true },
    workspaceInTrash: false,
    expectedHold: undefined,
    rule: 'a clone Tau made has its own record devices, so it joins (F8)',
  },
  {
    projectId: pairId(2),
    cloud: 'none',
    earlier: 'home',
    lagMinutes: 570,
    homeTau: ['artifacts', 'chats', 'export', 'index', 'parameters', 'project.json', 'runs', 'workbench'],
    workspaceTau: ['chats', 'index', 'parameters', 'project.json', 'runs', 'workbench'],
    homeGit: { current: [device(3)] },
    workspaceGit: { current: [device(4)] },
    workspaceInTrash: false,
    expectedHold: undefined,
    rule: 'two local copies with their own devices and no cloud repository join',
  },
  {
    projectId: pairId(3),
    cloud: 'connected',
    earlier: 'home',
    lagMinutes: 550,
    homeTau: ['chats', 'index', 'parameters', 'project.json', 'workbench'],
    workspaceTau: ['chats', 'index', 'parameters', 'project.json', 'workbench'],
    homeGit: { current: [device(6)], retired: [device(5)], cloudRemote: true },
    workspaceGit: { current: [device(5)], cloudRemote: true },
    workspaceInTrash: false,
    expectedHold: { devices: [device(5)] },
    rule: 'a backup restored beside a copy that has since retired its device shares that device: a byte copy (I9, OQ20)',
  },
  {
    projectId: pairId(4),
    cloud: 'none',
    earlier: 'home',
    lagMinutes: 2250,
    homeTau: ['chats', 'index', 'parameters', 'project.json', 'workbench'],
    workspaceTau: ['chats', 'index', 'parameters', 'project.json', 'workbench'],
    workspaceInTrash: false,
    expectedHold: undefined,
    rule: 'nothing to compare and no cloud repository named: nothing to hold from (OQ20)',
  },
  {
    projectId: pairId(5),
    cloud: 'deleted',
    earlier: 'workspace',
    lagMinutes: 460,
    homeTau: ['chats', 'index', 'parameters', 'project.json', 'workbench'],
    workspaceTau: [
      'artifacts',
      'chats',
      'library.json',
      'offloaded-tool-results',
      'parameters',
      'project.json',
      'runs',
      'workbench',
    ],
    workspaceGit: { cloudRemote: true },
    workspaceInTrash: true,
    expectedHold: { devices: [] },
    rule: 'it names a cloud repository and has no devices to compare: missing evidence holds (OQ20, operator ruling)',
  },
];

/** The diagnostic's root shape: directories in each root, and how many ids a copy in each carries. @public */
export const diagnosticShape = { home: 84, workspace: 302, pairs: diagnosticPairs.length } as const;

/** The folder's workspace id and name: synthetic. @public */
export const folderWorkspaceId = 'wsp_migrationprofile00000';
export const folderName = 'connected-folder';

/**
 * Synthetic times: the latest twin was written at `profileEpoch`, an arbitrary instant, and the rest relative to it.
 * Each lag is rounded, and chosen so every copy keeps the place the diagnostic gave it among the other copies' times.
 *
 * @public
 */
export const profileEpoch = Date.UTC(2030, 0, 1);

/** A pair's two copies' identity times, by the diagnostic's earlier and lag columns. */
export const pairTimes = (pair: DiagnosticPair, index: number): Readonly<{ home: number; workspace: number }> => {
  const later = profileEpoch - index * 3_600_000;
  const earlierAt = later - pair.lagMinutes * 60_000;
  return pair.earlier === 'home' ? { home: earlierAt, workspace: later } : { home: later, workspace: earlierAt };
};

/** Where each copy lives: its directory in its root. Synthetic names. @public */
export const pairDirectory = (pair: DiagnosticPair, root: 'home' | 'workspace'): string =>
  `${root === 'home' ? 'home' : 'folder'}-pair-${pair.projectId.slice(-2)}`;
export const homeOnlyDirectory = (index: number): string => `home-${String(index).padStart(3, '0')}`;
export const folderOnlyDirectory = (index: number): string => `folder-${String(index).padStart(3, '0')}`;

/** The chat each copy holds: one per copy, so a copy's chats name the copy. @public */
export const chatOf = (pair: DiagnosticPair, root: 'home' | 'workspace'): ChatId =>
  testChatId(`chat_${root}${pair.projectId.slice(-4)}`);

/** A cloud repository URL for a project, as a `tau` remote names it. */
const cloudUrl = (projectId: string): string => `https://api.example.test/v1/git/${projectId}.git`;

const gitConfig = (projectId: string, cloudRemote: boolean): string =>
  [
    '[core]',
    '\trepositoryformatversion = 0',
    ...(cloudRemote
      ? ['[remote "tau"]', `\turl = ${cloudUrl(projectId)}`, '\tfetch = +refs/heads/*:refs/remotes/tau/*']
      : []),
    '',
  ].join('\n');

/** Write one project directory: manifest, identity, the `.tau` entries named, a chat, and its `.git`. */
const writeProject = (
  root: MemoryRoot,
  {
    directory,
    projectId,
    name,
    at,
    tau = ['chats', 'project.json'],
    git,
    chatId,
    inTrashAt,
  }: Readonly<{
    directory: string;
    projectId: string;
    name: string;
    at: number;
    tau?: readonly string[];
    git?: CopyGit;
    chatId?: string;
    inTrashAt?: number;
  }>,
): void => {
  root.put(
    `${directory}/tau.json`,
    serializeProjectManifest(
      projectToManifest({ name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } }),
    ),
    at,
  );
  root.put(`${directory}/main.ts`, `// ${directory}\n`, at);
  root.put(`${directory}/${projectIdentityPath}`, serializeProjectIdentity({ version: 1, projectId }), at);
  for (const entry of tau) {
    if (entry === 'project.json') {
      continue;
    }
    if (entry === 'library.json') {
      root.put(
        `${directory}/.tau/library.json`,
        JSON.stringify(inTrashAt === undefined ? {} : { deletedAt: inTrashAt }),
        at,
      );
      continue;
    }
    if (entry === 'chats') {
      if (chatId !== undefined) {
        root.put(
          `${directory}/.tau/chats/${chatId}/chat.json`,
          `${JSON.stringify({ id: chatId, resourceId: projectId, name: `Chat ${chatId}`, createdAt: at, updatedAt: at }, undefined, 2)}\n`,
          at,
        );
      }
      continue;
    }
    root.put(`${directory}/.tau/${entry}/.keep`, '', at);
  }
  if (git !== undefined) {
    root.put(`${directory}/.git/config`, gitConfig(projectId, git.cloudRemote === true), at);
    if (git.current !== undefined || git.retired !== undefined) {
      root.put(
        `${directory}/.git/ops-devices.json`,
        `${JSON.stringify({
          version: 1,
          devices: Object.fromEntries(
            (git.current ?? []).map((id, index) => [index === 0 ? 'web' : `form${String(index)}`, id]),
          ),
          retired: git.retired ?? [],
        })}\n`,
        at,
      );
    }
  }
};

/** The two roots of the profile, written. @public */
export type ProfileRoots = Readonly<{ home: MemoryRoot; workspace: MemoryRoot }>;

/**
 * Write both roots: every pair's two copies, the projects that have no twin, and each root's own app-state entry.
 *
 * @returns The two roots.
 * @public
 */
export const writeProfileRoots = (): ProfileRoots => {
  const home = createMemoryRoot('opfs');
  const workspace = createMemoryRoot(folderName);
  for (const [index, pair] of diagnosticPairs.entries()) {
    const times = pairTimes(pair, index);
    writeProject(home, {
      directory: pairDirectory(pair, 'home'),
      projectId: pair.projectId,
      name: `Pair ${String(index + 1)}`,
      at: times.home,
      tau: pair.homeTau,
      ...(pair.homeGit === undefined ? {} : { git: pair.homeGit }),
      chatId: chatOf(pair, 'home'),
    });
    writeProject(workspace, {
      directory: pairDirectory(pair, 'workspace'),
      projectId: pair.projectId,
      name: `Pair ${String(index + 1)}`,
      at: times.workspace,
      tau: pair.workspaceTau,
      ...(pair.workspaceGit === undefined ? {} : { git: pair.workspaceGit }),
      chatId: chatOf(pair, 'workspace'),
      ...(pair.workspaceInTrash ? { inTrashAt: times.workspace + 60_000 } : {}),
    });
  }
  for (let index = 0; index < diagnosticShape.home - diagnosticShape.pairs; index += 1) {
    writeProject(home, {
      directory: homeOnlyDirectory(index),
      projectId: homeOnlyId(index),
      name: `Home ${String(index)}`,
      at: profileEpoch - (index + 10) * 86_400_000,
    });
  }
  for (let index = 0; index < diagnosticShape.workspace - diagnosticShape.pairs; index += 1) {
    writeProject(workspace, {
      directory: folderOnlyDirectory(index),
      projectId: folderOnlyId(index),
      name: `Folder ${String(index)}`,
      at: profileEpoch - (index + 10) * 3_600_000,
    });
  }
  /* Each root's one dot entry (app state, never scanned) and Home's loose files. */
  home.put('.tau/composers/new-project.json', JSON.stringify({ version: 1 }), profileEpoch);
  for (let index = 0; index < 3; index += 1) {
    home.put(`loose-${String(index)}.txt`, 'not a project', profileEpoch);
  }
  workspace.put('.tau/workspace.json', JSON.stringify({ workspaceId: folderWorkspaceId }), profileEpoch);
  workspace.put('readme.txt', 'not a project', profileEpoch);
  return { home, workspace };
};
