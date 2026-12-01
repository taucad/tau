// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
/**
 * STO-25 E1b-3, the wiring: a checkout comparison from the trust table's rows through the revision effects, over a real
 * trust table and the filesystem's own trust rule (trust on, as a Blink realm with Web Locks has it).
 *
 * A real restore writes its changesets with the target's ids, so the rows it leaves carry blob ids; the first reopen
 * measures only what no writer recorded ids for and keeps its answer, and the next reopen reads no working-tree byte.
 * The trust world is the filesystem's own test support (its rule, seam and table), reached by path because it is not a
 * published surface.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import {
  applyChangesetToProvider,
  ChangeEventBus,
  MountTable,
  ProviderRegistry,
  ResourceQueue,
  WorkspaceFileService,
} from '@taucad/filesystem';
import type { Changeset, ChangesetReceipt, MeasuredFile, RootedFileSystem, TrustAnswer } from '@taucad/filesystem';
import { createMemoryProvider, MemoryProvider } from '@taucad/filesystem/backend';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { captureRevisionTree, ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import { blobOid } from '#tree-id-memo.js';
import { digestHex } from '#object-hash.js';
import { testIdentity } from '#test/identity.js';
/* The filesystem's trust test support and the epoch's canary, by the test-only aliases in `vitest.config.ts`. */
import { bindRealm, newSeededTable, seedTrustReader, trustStorageRootKey } from '#filesystem-testing/trust-rows.js';
import { resetEpoch } from '#filesystem-testing/canary.js';

const textEncoder = new TextEncoder();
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
    const running = createActor(actor as Parameters<typeof createActor>[0], { input });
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

/** A project at `/proj` of a memory storage, its realm bound to a real trust table (no id-recording stand-in). */
const trustedProject = async (trust: 'on' | 'off' = 'on') => {
  restores.push(seedTrustReader());
  const storage = new MemoryProvider();
  const { table } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  /* One tab's service over the storage, its realm bound to the table: a reload is another (`reopen`). */
  let realms = 0;
  const serviceOf = (): WorkspaceFileService => {
    const realm = bindRealm({ storage, policy: tauPathPolicy }, `realm-${String(realms++)}`, { table });
    const mountTable = new MountTable();
    mountTable.mount('/proj', realm, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: trustStorageRootKey,
      providerBasePath: 'proj',
    });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry({ databasePrefix: `tau-e1b3-wiring-${String(Math.random()).slice(2)}` }),
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable,
      policy: tauPathPolicy,
      trust,
    });
    settles.push(async () => service.close());
    return service;
  };
  const service = serviceOf();
  const rooted: RootedFileSystem = service.createRootedFileSystem('/proj');
  const port = createIsomorphicGitRevisionPort({ filesystem: rooted });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  /* Each reopen is a fresh session's effects over the same files and table. */
  const open = (view: RevisionFileSystem = rooted) => {
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: 'project-1',
      filesystem: async () => view,
      completeChanges: true,
    });
    settles.push(actors.settled);
    return actors;
  };
  return {
    rooted,
    port,
    open,
    reset: async () => {
      await resetEpoch({ table, store: storage });
    },
  };
};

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

/** Three files saved as R1, edited and saved as R2 (the head): what a restore of R1 then writes over. */
const savedTwice = async (project: Awaited<ReturnType<typeof trustedProject>>) => {
  const { rooted, port, open } = project;
  await rooted.writeFile('main.ts', 'export const width = 10;\n');
  await rooted.writeFile('src/part.ts', 'export const part = 1;\n');
  await rooted.writeFile('README.md', '# part\n');
  const session = open();
  const save = async (parents: readonly string[]) => {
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
    await port.updateRef({
      name: 'main',
      expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
      head: revisionId(written.revisionId),
    });
    return { treeId: cut.treeId, revisionId: written.revisionId };
  };
  const first = await save([]);
  await rooted.writeFile('main.ts', 'export const width = 20;\n');
  await rooted.unlink('README.md');
  await rooted.writeFile('notes.md', 'draft\n');
  const second = await save([first.revisionId]);
  const restore = async (target: string) => {
    const plan = await run<{ planId: string }>(session.restore.computePlan, { checkoutId: 'live', target });
    await run(session.restore.applyPlan, { checkoutId: 'live', planId: plan.planId });
  };
  return { first, second, restore, session };
};

const live = checkoutIdSchema.parse('live');

/** A view of `rooted` whose `measure` is a spy on the real one. */
const measuring = (rooted: RootedFileSystem) => {
  const measure = vi.fn(rooted.measure!.bind(rooted));
  const view = new Proxy(rooted, {
    get: (target, property) => {
      if (property === 'measure') {
        return measure;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { view, measured: () => measure.mock.calls.flatMap(([paths]) => paths).toSorted() };
};

describe('a checkout comparison from rows, through the revision effects', () => {
  it('should answer a second reopen after a restore with no working-tree read, and the restored tree id', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    expect(rooted.trustedEntries).toBeDefined();
    const { first, restore } = await savedTwice(project);
    await restore(first.revisionId);

    /* The rows the restore wrote carry the blob ids of what it wrote. */
    const after = await rooted.trustedEntries!();
    const main = after.trusted.find(({ path }) => path === 'main.ts');
    expect(main?.ids.blobOid).toBe(blobOid(textEncoder.encode('export const width = 10;\n'), 'sha1'));

    /* The first reopen measures what no writer recorded ids for, reads nothing itself, and keeps its answer. */
    const reopened = countingReads(rooted);
    const firstTree = await run<{ treeId: string }>(open(reopened.view).checkout.captureTree, { checkoutId: 'live' });
    expect(firstTree.treeId).toBe(first.treeId);
    expect(reopened.read.mock.calls).toEqual([]);
    /* Kept off the comparison's path. */
    await vi.waitFor(async () => {
      await expect(rooted.answered!(live)).resolves.toMatchObject({ treeId: first.treeId });
    });

    /* The second reopen reads no working-tree byte, measures nothing and builds no tree: its answered row holds. */
    const again = countingReads(rooted);
    const spied = measuring(again.view);
    const keepAnswered = vi.spyOn(rooted, 'keepAnswered');
    const secondTree = await run<{ treeId: string }>(open(spied.view).checkout.captureTree, { checkoutId: 'live' });
    expect(secondTree.treeId).toBe(first.treeId);
    expect(again.read.mock.calls).toEqual([]);
    expect(spied.measured()).toEqual([]);
    expect(keepAnswered).not.toHaveBeenCalled();
  }, 30_000);

  it('should measure exactly the k files saved since, and read none itself', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    await run(open().checkout.captureTree, { checkoutId: 'live' });
    /* Two plain saves, whose rows carry no ids: exactly those two are measured. */
    await rooted.writeFile('main.ts', 'export const width = 30;\n');
    await rooted.writeFile('src/part.ts', 'export const part = 3;\n');
    const reads = countingReads(rooted);
    const spied = measuring(reads.view);

    const compared = await run<{ treeId: string }>(open(spied.view).checkout.captureTree, { checkoutId: 'live' });

    expect(spied.measured()).toEqual(['main.ts', 'src/part.ts']);
    expect(reads.read.mock.calls).toEqual([]);
    const truth = await run<{ treeId: string }>(open().checkout.cut, { checkoutId: 'live', trigger: 'save' });
    expect(compared.treeId).toBe(truth.treeId);
    expect(compared.treeId).not.toBe(second.treeId);
  }, 30_000);

  it('should not take an answered row from before a reset, and measure each path once in the new epoch', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    await run(open().checkout.captureTree, { checkoutId: 'live' });
    await project.reset();
    const spied = measuring(rooted);

    const afterReset = await run<{ treeId: string }>(open(spied.view).checkout.captureTree, { checkoutId: 'live' });
    const once = spied.measured();
    const settled = await run<{ treeId: string }>(open(spied.view).checkout.captureTree, { checkoutId: 'live' });

    expect(afterReset.treeId).toBe(second.treeId);
    expect(settled.treeId).toBe(second.treeId);
    expect(once).toEqual(['.gitattributes', '.gitignore', 'main.ts', 'notes.md', 'src/part.ts']);
    /* Each path once in the epoch: the second comparison measured nothing more. */
    expect(spied.measured()).toEqual(once);
  }, 30_000);

  it('should never read the old comparison record on the row path, and remove it on the first measured pass', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    await savedTwice(project);
    await rooted.writeFile('.git/tau-compare-live.json', '{"stale":true}\n');
    const reads = vi.spyOn(rooted, 'readFile');

    await run(open().checkout.captureTree, { checkoutId: 'live' });

    expect(reads.mock.calls.filter(([path]) => String(path).includes('tau-compare-'))).toEqual([]);
    await vi.waitFor(async () => {
      await expect(rooted.exists('.git/tau-compare-live.json')).resolves.toBe(false);
    });
  }, 30_000);

  it('should take today’s path, and never ask the rule, where the provider reports file modes', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    const trustedEntries = vi.spyOn(rooted, 'trustedEntries');
    const withModes = new Proxy(rooted, {
      get: (target, property) => {
        if (property === 'getFileMode') {
          return async () => '100644';
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
      },
    });

    const compared = await run<{ treeId: string }>(open(withModes).checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(second.treeId);
    expect(trustedEntries).not.toHaveBeenCalled();
  }, 30_000);

  it('should take today’s path with trust off, the rule absent from the view', async () => {
    const project = await trustedProject('off');
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    expect(rooted.trustedEntries).toBeUndefined();

    await rooted.writeFile('.git/tau-compare-live.json', '{"stale":true}\n');

    const compared = await run<{ treeId: string }>(open().checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(second.treeId);
    /* Today's path keeps the old record (ruling 1): only the row path's measured pass removes it. */
    await expect(rooted.exists('.git/tau-compare-live.json')).resolves.toBe(true);
  }, 30_000);

  it('should measure then read an untrusted file the size of a pointer that the attributes track, and read nothing else', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    await savedTwice(project);
    await run(open().checkout.captureTree, { checkoutId: 'live' });
    /* Tracked by the generated block (`*.stl`), the size of a pointer and not one: its measure tells its size only. */
    await rooted.writeFile('part.stl', new Uint8Array(130).fill(7));
    const reads = countingReads(rooted);

    const compared = await run<{ treeId: string }>(open(reads.view).checkout.captureTree, { checkoutId: 'live' });

    /* Its one read, besides the placeholder check's own look at a pointer-sized file (`checkFill`, not the comparison). */
    expect(new Set(reads.read.mock.calls.flat())).toEqual(new Set(['part.stl']));
    const truth = await run<{ treeId: string }>(open().checkout.cut, { checkoutId: 'live', trigger: 'save' });
    expect(compared.treeId).toBe(truth.treeId);
  }, 30_000);

  it('should fall back to today’s capture when one round of measures cannot answer', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    /* A measure that records nothing: the paths it was asked for are as unknown after it as before. */
    const refusing = new Proxy(rooted, {
      get: (target, property) => {
        if (property === 'measure') {
          return async () => [];
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
      },
    });
    const reads = countingReads(refusing);

    const compared = await run<{ treeId: string }>(open(reads.view).checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(second.treeId);
    /* The capture read the files: the row path never looped. */
    expect(reads.read.mock.calls.length).toBeGreaterThan(0);
    await expect(rooted.answered!(live)).resolves.toBeUndefined();
  }, 30_000);

  it('should leave out what the checkout’s own ignore rules ignore, as a capture does', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    await rooted.writeFile('.gitignore', 'dist/\n*.log\n');
    await rooted.writeFile('dist/out.js', 'built\n');
    await rooted.writeFile('run.log', 'log\n');
    const { second } = await savedTwice(project);

    const compared = await run<{ treeId: string }>(open().checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(second.treeId);
  }, 30_000);

  it('should ask about a path new since its ignore listing by name, and leave it out when ignored', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    await rooted.writeFile('.gitignore', '*.log\n');
    const { second } = await savedTwice(project);
    const session = open();
    /* The first comparison measures `.gitignore`; the next, after a save, keeps a listing under its ids. */
    await run(session.checkout.captureTree, { checkoutId: 'live' });
    await rooted.writeFile('added.ts', 'added\n');
    await run(session.checkout.captureTree, { checkoutId: 'live' });
    /* A file the listing was not taken over: ignored by a rule that has not changed. */
    await rooted.writeFile('later.log', 'log\n');

    const compared = await run<{ treeId: string }>(session.checkout.captureTree, { checkoutId: 'live' });

    const truth = await run<{ treeId: string }>(open().checkout.cut, { checkoutId: 'live', trigger: 'save' });
    expect(compared.treeId).toBe(truth.treeId);
    expect(compared.treeId).not.toBe(second.treeId);
  }, 30_000);

  it('should keep the head’s pointer for unchanged content the attributes no longer track (rule 13)', async () => {
    const project = await trustedProject();
    const { rooted, open } = project;
    const { second } = await savedTwice(project);
    const session = open();
    const save = async (parents: readonly string[]) => {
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
        expectedHead: revisionId(parents[0]!),
        head: revisionId(written.revisionId),
      });
      return { treeId: cut.treeId, revisionId: written.revisionId };
    };
    const attributes = await rooted.readFile('.gitattributes', 'utf8');
    await rooted.writeFile('.gitattributes', `${attributes}*.dat filter=lfs diff=lfs merge=lfs -text\n`);
    await rooted.writeFile('data.dat', new Uint8Array(4096).fill(5));
    const tracked = await save([second.revisionId]);
    /* The line goes; `data.dat` is unchanged, so the next cut keeps it a pointer. */
    await rooted.writeFile('.gitattributes', attributes);
    const kept = await save([tracked.revisionId]);

    const compared = await run<{ treeId: string }>(open().checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(kept.treeId);
  }, 30_000);

  it('should give a file the head’s mode, as a capture over a provider with no modes does', async () => {
    const project = await trustedProject();
    const { rooted, port, open } = project;
    const { second } = await savedTwice(project);
    /* The head records `main.ts` executable; the files are unchanged. */
    const record = (await port.readRevision(revisionId(second.revisionId)))!;
    const tree = (await port.readTree(revisionId(second.revisionId)))!;
    const executable = await port.writeRevision({
      parents: [revisionId(second.revisionId)],
      tree: new ImmutableRevisionTree(
        tree.entries().map(({ path, content, mode }) => [path, content, path === 'main.ts' ? '100755' : mode]),
      ),
      provenance: record.provenance,
      summary: record.summary,
    } as Parameters<typeof port.writeRevision>[0]);
    await port.updateRef({
      name: 'main',
      expectedHead: revisionId(second.revisionId),
      head: revisionId(executable.commitId),
    });
    const head = await port.readRevision(revisionId(executable.commitId));
    await rooted.writeFile('touch.ts', 'x\n');
    await rooted.unlink('touch.ts');

    const compared = await run<{ treeId: string }>(open().checkout.captureTree, { checkoutId: 'live' });

    expect(compared.treeId).toBe(head?.treeId);
    expect(compared.treeId).not.toBe(second.treeId);
  }, 30_000);

  it('should measure a path a failed write could not verify before trusting its row again (rulings 22, 27)', async () => {
    /*
     * The trust table's seam leaves a root unavailable after a failed tree write until recovery, so this case runs over
     * a view whose rule is a stand-in: every file trusted with the ids of what it holds. A write that lands other bytes
     * than its changeset says fails its read-back and rolls back; its path is then measured before it is trusted.
     */
    const filesystem = await createMemoryProvider();
    await filesystem.writeFile('main.ts', 'one\n');
    const port = createIsomorphicGitRevisionPort({ filesystem });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    let tampering = false;
    const measure = vi.fn(
      async (paths: readonly string[]): Promise<MeasuredFile[]> =>
        Promise.all(
          paths.map(async (path): Promise<MeasuredFile> => {
            const content = await filesystem.readFile(path);
            const stat = await filesystem.stat(path);
            return {
              path,
              stat: { size: stat.size, mtimeMs: stat.mtimeMs },
              ids: { blobOid: blobOid(content, 'sha1'), sha256: digestHex('sha256', content) },
              recorded: true,
            };
          }),
        ),
    );
    const keepAnswered = vi.fn(async () => true);
    const view = new Proxy(filesystem, {
      get: (target, property) => {
        if (property === 'trustedEntries') {
          return async (): Promise<TrustAnswer> => {
            const files = await captureRevisionTree(target, {
              exclude: (path) => path === '.git' || path === '.tau',
            });
            const trusted = await Promise.all(
              files.entries().map(async ({ path, content }) => {
                const stat = await target.stat(path);
                return {
                  path,
                  size: stat.size,
                  mtimeMs: stat.mtimeMs,
                  version: 1,
                  ids: { blobOid: blobOid(content, 'sha1'), sha256: digestHex('sha256', content) },
                };
              }),
            );
            return { epoch: 1, version: 1, trusted, untrusted: [] };
          };
        }
        if (property === 'measure') {
          return measure;
        }
        if (property === 'keepAnswered') {
          return keepAnswered;
        }
        if (property === 'apply') {
          /* Only the write's own changeset is tampered: its rollback lands what it says. */
          return async (changeset: Changeset): Promise<ChangesetReceipt> => {
            const tampered =
              tampering && changeset.entries.some((entry) => entry.op === 'write' && entry.path === 'main.ts');
            tampering &&= !tampered;
            return applyChangesetToProvider(
              target,
              tampered
                ? {
                    ...changeset,
                    entries: changeset.entries.map((entry) =>
                      entry.op === 'write' && entry.path === 'main.ts'
                        ? { ...entry, data: textEncoder.encode('tampered\n') }
                        : entry,
                    ),
                  }
                : changeset,
            );
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as RevisionFileSystem;
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: 'project-1',
      filesystem: async () => view,
      completeChanges: true,
    });
    settles.push(actors.settled);
    const save = async (parents: readonly string[]) => {
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: 'live',
        trigger: 'save',
      });
      const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
        checkoutId: 'live',
        cutId: cut.cutId,
        treeId: cut.treeId,
        parents,
        trigger: 'save',
        leaseIds: [],
      });
      await port.updateRef({
        name: 'main',
        expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
        head: revisionId(written.revisionId),
      });
      return { treeId: cut.treeId, revisionId: written.revisionId };
    };
    const first = await save([]);
    await filesystem.writeFile('main.ts', 'two\n');
    const second = await save([first.revisionId]);
    tampering = true;
    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: 'live',
      target: first.revisionId,
    });
    await expect(run(actors.restore.applyPlan, { checkoutId: 'live', planId: plan.planId })).rejects.toThrow();
    /* The rollback leaves what it did not write itself: the other bytes stay for the person to see. */
    await expect(filesystem.readFile('main.ts', 'utf8')).resolves.toBe('tampered\n');
    measure.mockClear();

    const compared = await run<{ treeId: string }>(actors.checkout.captureTree, { checkoutId: 'live' });

    expect(measure.mock.calls.flatMap(([paths]) => paths)).toContain('main.ts');
    /* No answered row is kept over a path its rule still vouched for while its ids were void. */
    expect(keepAnswered).not.toHaveBeenCalled();
    const truth = await run<{ treeId: string }>(actors.checkout.cut, { checkoutId: 'live', trigger: 'save' });
    expect(compared.treeId).toBe(truth.treeId);
    expect(compared.treeId).not.toBe(second.treeId);
    /* Once a measure recorded it, its row is trusted again. */
    measure.mockClear();
    await run(actors.checkout.captureTree, { checkoutId: 'live' });
    expect(measure.mock.calls.flatMap(([paths]) => paths)).not.toContain('main.ts');
  }, 30_000);
});
