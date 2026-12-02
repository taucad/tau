// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
/**
 * HL-M (ruling 30), through the revision effects over a real trust table: the row path's head listing is pruned by
 * subtree id. A reopen whose rows are the head's reads no tree object and no working-tree file; where the rows and the
 * head differ (an executable file, a large-family path the head holds as a blob, a placeholder, an ignored untracked
 * file, an attributes file the cut regenerates, k saves) it reads more trees and answers exactly as the full listing
 * and the full walk do. A port without `listTreeExcept`, and a store in another format, list in full; an answered row
 * that holds lists nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import type { RootedFileSystem, TrustedEntry } from '@taucad/filesystem';
import type * as FilesystemModuleNamespace from '@taucad/filesystem';
import { MemoryProvider } from '@taucad/filesystem/backend';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import type { RevisionTreeInput } from '#algorithms/index.js';
import { candidateEntries } from '#compare-rows.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { lfsPointerFor } from '#lfs.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import type { RevisionPort, RevisionTreeListingExcept } from '#revision-port.js';
import { testIdentity } from '#test/identity.js';
import { largeObjectThresholdBytes } from '#workspace-config.js';
/* The filesystem's trust test support and the epoch's canary, by the test-only aliases in `vitest.config.ts` and
 * `tsconfig.spec.json`. */
import { bindRealm, newSeededTable, seedTrustReader, trustStorageRootKey } from 'filesystem-testing/trust-rows';
import { resetEpoch } from 'filesystem-testing/canary';

type FilesystemModule = typeof FilesystemModuleNamespace;

/* What the revision effects count, heard through the package entry they import (the recorder itself is frozen). */
const counted = vi.hoisted(() => vi.fn<(counter: string, amount?: number) => void>());
vi.mock('@taucad/filesystem', async (importOriginal) => {
  const original = await importOriginal<FilesystemModule>();
  return {
    ...original,
    workerTimings: {
      ...original.workerTimings,
      count: (counter: Parameters<typeof original.workerTimings.count>[0], amount?: number) => {
        counted(counter, amount);
        original.workerTimings.count(counter, amount);
      },
    },
  };
});

const textEncoder = new TextEncoder();
const live = checkoutIdSchema.parse('live');
const settles: Array<() => Promise<void>> = [];
const restores: Array<() => void> = [];

afterEach(async () => {
  await Promise.all(settles.splice(0).map(async (settle) => settle()));
  for (const restore of restores.splice(0)) {
    restore();
  }
});

const run = async <Output>(actor: unknown, input: unknown): Promise<Output> =>
  new Promise<Output>((resolve, reject) => {
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the actor logic is the machine's own; this drives it directly.
    const running = createActor(actor as Parameters<typeof createActor>[0], {
      input,
    });
    running.subscribe({
      next: (snapshot) => {
        if (snapshot.status === 'done') {
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the output type is the caller's contract.
          resolve(snapshot.output as Output);
        }
      },
      error: (error) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    });
    running.start();
  });

/** A project at `/proj` of a memory storage, its realm bound to a real trust table, trust on. */
const trustedProject = async () => {
  restores.push(seedTrustReader());
  const storage = new MemoryProvider();
  const { table } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  const realm = bindRealm({ storage, policy: tauPathPolicy }, 'realm-0', {
    table,
  });
  const mountTable = new MountTable();
  mountTable.mount('/proj', realm, {
    class: 'authored',
    backend: 'memory',
    storageRootKey: trustStorageRootKey,
    providerBasePath: 'proj',
  });
  const service = new WorkspaceFileService({
    providerRegistry: new ProviderRegistry({
      databasePrefix: `tau-e1b-hl-${String(Math.random()).slice(2)}`,
    }),
    resourceQueue: new ResourceQueue(),
    eventBus: new ChangeEventBus(),
    mountTable,
    policy: tauPathPolicy,
    trust: 'on',
  });
  settles.push(async () => service.close());
  const rooted: RootedFileSystem = service.createRootedFileSystem('/proj');
  const port = createIsomorphicGitRevisionPort({ filesystem: rooted });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  /* Each reopen is a fresh session's effects over the same files and table. */
  const open = (over: RevisionPort = port, view: RevisionFileSystem = rooted) => {
    const actors = createRevisionActors({
      identity: testIdentity,
      port: over,
      projectId: 'project-1',
      filesystem: async () => view,
      completeChanges: true,
    });
    settles.push(actors.settled);
    return actors;
  };
  return { rooted, port, open };
};
type Project = Awaited<ReturnType<typeof trustedProject>>;

/** A view of `rooted` that counts reads of working-tree bytes: never the store, never an ignore file (ruling 10). */
const countingReads = (rooted: RootedFileSystem) => {
  const read = vi.fn<(path: string) => void>();
  const view = new Proxy(rooted, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property, target);
      if (property === 'readFile' || property === 'readFileStream') {
        return (path: string, ...rest: unknown[]): unknown => {
          if (!path.startsWith('.git/') && !/(?:^|\/)\.gitignore$/u.test(path)) {
            read(path);
          }
          return (value as (...values: unknown[]) => unknown).call(target, path, ...rest);
        };
      }
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { view, read };
};

/** The port with both listings spied on, and what each pruned listing answered. */
const spiedPort = (port: RevisionPort) => {
  const pruned: RevisionTreeListingExcept[] = [];
  const listTree = vi.fn(async (...values: Parameters<NonNullable<RevisionPort['listTree']>>) =>
    port.listTree!(...values),
  );
  const listTreeExcept = vi.fn(async (...values: Parameters<NonNullable<RevisionPort['listTreeExcept']>>) => {
    const listed = await port.listTreeExcept!(...values);
    if (listed !== undefined) {
      pruned.push(listed);
    }
    return listed;
  });
  const spied: RevisionPort = { ...port, listTree, listTreeExcept };
  return {
    port: spied,
    listTree,
    listTreeExcept,
    pruned,
  };
};

const save = async (project: Project, parents: readonly string[]) => {
  const session = project.open();
  const cut = await run<{ treeId: string; cutId: string }>(session.checkout.cut, {
    checkoutId: 'live',
    trigger: 'save',
  });
  const written = await run<{ revisionId: string }>(session.checkout.writeRevision, {
    checkoutId: 'live',
    cutId: cut.cutId,
    treeId: cut.treeId,
    parents,
    trigger: 'save',
    leaseIds: [],
  });
  await project.port.updateRef({
    name: 'main',
    expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
    head: revisionId(written.revisionId),
  });
  return { treeId: cut.treeId, revisionId: written.revisionId };
};

/** Three files and two saves; the head is the second. */
const savedTwice = async (project: Project) => {
  const { rooted } = project;
  await rooted.writeFile('main.ts', 'export const width = 10;\n');
  await rooted.writeFile('src/part.ts', 'export const part = 1;\n');
  await rooted.writeFile('src/lib/deep.ts', 'export const deep = 1;\n');
  await rooted.writeFile('README.md', '# part\n');
  const first = await save(project, []);
  await rooted.writeFile('main.ts', 'export const width = 20;\n');
  await rooted.unlink('README.md');
  await rooted.writeFile('notes.md', 'draft\n');
  return save(project, [first.revisionId]);
};

/** A new head over the old one's files, as `change` makes them, recorded exactly as given (no clean step). */
const rewriteHead = async (
  project: Project,
  head: string,
  change: (entries: RevisionTreeInput[]) => RevisionTreeInput[],
): Promise<Readonly<{ treeId: string; revisionId: string }>> => {
  const { port } = project;
  const record = (await port.readRevision(revisionId(head)))!;
  const tree = (await port.readTree(revisionId(head)))!;
  const written = await port.writeRevision({
    parents: [revisionId(head)],
    tree: new ImmutableRevisionTree(change(tree.entries().map(({ path, content, mode }) => [path, content, mode]))),
    provenance: record.provenance,
    summary: record.summary,
    largeObjects: false,
  } as Parameters<typeof port.writeRevision>[0]);
  await port.updateRef({
    name: 'main',
    expectedHead: revisionId(head),
    head: revisionId(written.commitId),
  });
  const next = (await port.readRevision(revisionId(written.commitId)))!;
  return { treeId: next.treeId, revisionId: written.commitId };
};

/* Moves the root's version with no file changed, so no answered row holds; the rows keep their ids. */
const bump = async ({ rooted }: Project) => {
  await rooted.writeFile('touch.ts', 'x\n');
  await rooted.unlink('touch.ts');
};

/* The comparison three ways: the pruned listing, the full listing (no `listTreeExcept`), and the full walk (a cut). */
const threeWays = async (project: Project) => {
  await bump(project);
  const spied = spiedPort(project.port);
  const pruned = await run<{ treeId: string }>(project.open(spied.port).checkout.captureTree, { checkoutId: 'live' });
  await bump(project);
  const fullListing = spiedPort({ ...project.port, listTreeExcept: undefined });
  const listed = await run<{ treeId: string }>(project.open(fullListing.port).checkout.captureTree, {
    checkoutId: 'live',
  });
  const truth = await run<{ treeId: string }>(project.open().checkout.cut, {
    checkoutId: 'live',
    trigger: 'save',
  });
  return {
    pruned: pruned.treeId,
    listed: listed.treeId,
    truth: truth.treeId,
    spied,
    fullListing,
  };
};

/* Each `compare.listing-objects` count a spy on the worker's timings saw. */
const listingObjects = (count: { mock: { calls: ReadonlyArray<readonly unknown[]> } }): unknown[] =>
  count.mock.calls.filter(([counter]) => counter === 'compare.listing-objects').map(([, amount]) => amount);

/* Every row given its ids, by a first reopen that measures what no writer recorded. */
const settle = async (project: Project) => {
  await run(project.open().checkout.captureTree, { checkoutId: 'live' });
};

describe('the row path’s head listing, pruned by subtree id', () => {
  it('should read no tree object and no file on a reopen whose rows are the head’s', async () => {
    const project = await trustedProject();
    const head = await savedTwice(project);
    await settle(project);
    await bump(project);
    const spied = spiedPort(project.port);
    counted.mockClear();
    const reads = countingReads(project.rooted);

    const compared = await run<{ treeId: string }>(project.open(spied.port, reads.view).checkout.captureTree, {
      checkoutId: 'live',
    });

    expect(compared.treeId).toBe(head.treeId);
    expect(spied.listTree).not.toHaveBeenCalled();
    expect(spied.listTreeExcept).toHaveBeenCalledTimes(1);
    expect(spied.pruned).toEqual([{ entries: [], same: [''], treesRead: 0 }]);
    expect(listingObjects(counted)).toEqual([0]);
    expect(reads.read.mock.calls).toEqual([]);
    const truth = await run<{ treeId: string }>(project.open().checkout.cut, {
      checkoutId: 'live',
      trigger: 'save',
    });
    expect(compared.treeId).toBe(truth.treeId);
  }, 30_000);

  it('should list nothing, of either kind, when the answered row holds', async () => {
    const project = await trustedProject();
    const head = await savedTwice(project);
    await settle(project);
    await bump(project);
    await settle(project);
    /* Kept off the comparison's path: the second keep, at the root's version after the bump, not the first's row. */
    const { version } = await project.rooted.trustedEntries!();
    await vi.waitFor(async () => {
      await expect(project.rooted.answered!(live)).resolves.toMatchObject({ treeId: head.treeId, version });
    });
    const spied = spiedPort(project.port);

    const compared = await run<{ treeId: string }>(project.open(spied.port).checkout.captureTree, {
      checkoutId: 'live',
    });

    expect(compared.treeId).toBe(head.treeId);
    expect(spied.listTree).not.toHaveBeenCalled();
    expect(spied.listTreeExcept).not.toHaveBeenCalled();
  }, 30_000);

  it('should give a file the head holds executable the head’s mode, reading the trees on its path', async () => {
    const project = await trustedProject();
    const second = await savedTwice(project);
    const head = await rewriteHead(project, second.revisionId, (entries) =>
      entries.map(([path, content, mode]) => [path, content, path === 'src/lib/deep.ts' ? '100755' : mode]),
    );
    await settle(project);

    const { pruned, listed, truth, spied, fullListing } = await threeWays(project);

    expect(pruned).toBe(head.treeId);
    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    expect(spied.listTree).not.toHaveBeenCalled();
    /* The root, `src` and `src/lib`: the three trees whose id the candidate's `100644` moved. */
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([3]);
    expect(fullListing.listTree).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('should keep a large-family path the head holds as a blob a blob (rule 13)', async () => {
    const project = await trustedProject();
    const second = await savedTwice(project);
    const stl = textEncoder.encode('solid part\nendsolid part\n');
    await project.rooted.writeFile('assets/part.stl', stl);
    const head = await rewriteHead(project, second.revisionId, (entries) => [...entries, ['assets/part.stl', stl]]);
    await settle(project);

    const { pruned, listed, truth, spied } = await threeWays(project);

    expect(pruned).toBe(head.treeId);
    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    /* The candidate guessed a pointer: the root and `assets` are read, `src` is not. */
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([2]);
    expect(spied.pruned[0]?.same).toEqual(['src']);
  }, 30_000);

  it('should answer an unfilled placeholder as the head’s pointer', async () => {
    const project = await trustedProject();
    const second = await savedTwice(project);
    const pointer = lfsPointerFor(new Uint8Array(4096).fill(9)).bytes;
    await project.rooted.writeFile('assets/mesh.glb', pointer);
    const head = await rewriteHead(project, second.revisionId, (entries) => [...entries, ['assets/mesh.glb', pointer]]);
    await settle(project);

    const { pruned, listed, truth, spied } = await threeWays(project);

    expect(pruned).toBe(head.treeId);
    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([2]);
  }, 30_000);

  it('should leave out an ignored untracked file whose row has ids, reading only the root', async () => {
    const project = await trustedProject();
    await project.rooted.writeFile('.gitignore', '*.log\n');
    const second = await savedTwice(project);
    /* Tracked although ignored, so a comparison measures it and its row gains ids; then no longer tracked. */
    const log = textEncoder.encode('log\n');
    await project.rooted.writeFile('logs/run.log', log);
    const tracked = await rewriteHead(project, second.revisionId, (entries) => [...entries, ['logs/run.log', log]]);
    await settle(project);
    const head = await rewriteHead(project, tracked.revisionId, (entries) =>
      entries.filter(([path]) => path !== 'logs/run.log'),
    );
    const { trusted } = await project.rooted.trustedEntries!();
    expect(trusted.find(({ path }) => path === 'logs/run.log')?.ids.blobOid).toBeDefined();

    const { pruned, listed, truth, spied } = await threeWays(project);

    expect(pruned).toBe(head.treeId);
    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    /* The candidate holds `logs/`, which the head does not: the root is read, `src` is not. */
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([1]);
    expect(spied.pruned[0]?.same).toEqual(['src']);
  }, 30_000);

  it('should answer as the full walk where the cut regenerates the attributes block', async () => {
    const project = await trustedProject();
    const head = await savedTwice(project);
    await settle(project);
    /* Over the threshold and of no large-object extension: the cut owes it a line in the generated block. */
    await project.rooted.writeFile('data/big.dat', new Uint8Array(largeObjectThresholdBytes).fill(3));
    await settle(project);

    const { pruned, listed, truth, spied } = await threeWays(project);

    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    expect(pruned).not.toBe(head.treeId);
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([1]);
    /* The tree it answered is the one a save records, its block regenerated with the file's line. */
    const saved = await save(project, [head.revisionId]);
    expect(saved.treeId).toBe(pruned);
    const recorded = (await project.port.readTree(revisionId(saved.revisionId)))!;
    expect(new TextDecoder().decode(recorded.get('.gitattributes'))).toContain('/data/big.dat filter=lfs');
  }, 60_000);

  it('should read only the trees on the paths of k saves', async () => {
    const project = await trustedProject();
    const head = await savedTwice(project);
    await settle(project);
    await project.rooted.writeFile('main.ts', 'export const width = 30;\n');
    await project.rooted.writeFile('src/lib/deep.ts', 'export const deep = 3;\n');

    counted.mockClear();
    const { pruned, listed, truth, spied } = await threeWays(project);

    expect(listed).toBe(pruned);
    expect(truth).toBe(pruned);
    expect(pruned).not.toBe(head.treeId);
    /* The root, `src` and `src/lib`; nothing else. */
    expect(spied.pruned.map(({ treesRead }) => treesRead)).toEqual([3]);
    /* Counted beside `compare.trusted`: the pruned run's trees; the full listing's are not counted. */
    expect(listingObjects(counted)).toEqual([3]);
  }, 30_000);
});

describe('the row path’s head listing, where it cannot be pruned', () => {
  it('should list in full through a port without `listTreeExcept`', async () => {
    const project = await trustedProject();
    const head = await savedTwice(project);
    await settle(project);
    await bump(project);
    const spied = spiedPort({ ...project.port, listTreeExcept: undefined });

    const compared = await run<{ treeId: string }>(project.open(spied.port).checkout.captureTree, {
      checkoutId: 'live',
    });

    expect(compared.treeId).toBe(head.treeId);
    expect(spied.listTree).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('should list in full for a store whose object format no row id is in', async () => {
    const project = await trustedProject();
    await savedTwice(project);
    await settle(project);
    await bump(project);
    const spied = spiedPort(project.port);
    const sha256: RevisionPort = {
      ...spied.port,
      describe: async () => ({
        ...(await project.port.describe()),
        objectFormat: 'sha256',
      }),
    };

    await run(project.open(sha256).checkout.captureTree, {
      checkoutId: 'live',
    });

    expect(spied.listTreeExcept).not.toHaveBeenCalled();
    expect(spied.listTree).toHaveBeenCalled();
  }, 30_000);

  it('should guess nothing for a SHA-256 store', () => {
    const trusted: TrustedEntry[] = [
      {
        path: 'a.ts',
        size: 1,
        mtimeMs: 0,
        version: 1,
        ids: { blobOid: 'a'.repeat(40) },
      },
    ];

    expect(candidateEntries({ trusted }, { format: 'sha256', largeObjects: false })).toBeUndefined();
    expect(candidateEntries({ trusted }, { format: 'sha1', largeObjects: false })).toEqual(
      new Map([['a.ts', { mode: '100644', oid: 'a'.repeat(40) }]]),
    );
  });
});
