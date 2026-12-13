/**
 * The disk host's change feed is complete (W4 a3, E1 on the native leg).
 *
 * A save re-reads only what the watcher named, and it still records a write
 * whose watcher event had not arrived when the save was asked for: the save
 * waits for the watcher first. A watcher that loses track makes the next save
 * read everything.
 */
import { mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import type * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createIsomorphicGitRevisionPort,
  generatedGitattributesContent,
  generatedGitattributesPath,
  generatedIgnoreContent,
  generatedIgnorePath,
} from '@taucad/revisions';
import { revisionId } from '@taucad/revisions/algorithms';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';

import { createProjectRevisions } from '#revisions.js';
import type { ProjectRevisions } from '#revisions.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

type WatchListener = nodeFs.WatchListener<string>;

/* Every listener the host hands `fs.watch`, so a row can speak for the platform, and the path it watches. */
const watched = vi.hoisted((): WatchListener[] => []);
const watchedPaths = vi.hoisted((): string[] => []);
/* What the platform reported, in order, so a failed row names what the watcher saw. */
const reported = vi.hoisted((): string[] => []);
/* While set, the platform delivers nothing, as macOS's FSEvents stream does until it has started; what it drops, by name. */
const notLive = vi.hoisted(() => ({ value: false }));
const dropped = vi.hoisted((): string[] => []);

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFs>();
  const recorded = (...arguments_: Parameters<typeof nodeFs.watch>): ReturnType<typeof nodeFs.watch> => {
    const listener = arguments_.at(-1);
    watchedPaths.push(String(arguments_[0]));
    if (typeof listener !== 'function') {
      return actual.watch(...arguments_);
    }
    watched.push(listener as WatchListener);
    const report: WatchListener = (event, filename) => {
      if (notLive.value) {
        dropped.push(String(filename));
        return;
      }
      reported.push(`${event}:${String(filename)}`);
      (listener as WatchListener)(event, filename);
    };
    const watcher = actual.watch(...(arguments_.slice(0, -1) as [string, nodeFs.WatchOptions]), report);
    watcher.on('error', (error) => reported.push(`error:${String(error)}`));
    return watcher;
  };
  return { ...actual, watch: recorded };
});

const roots: string[] = [];
const hosts: ProjectRevisions[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(async (host) => host.release().catch(() => undefined)));
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
  watched.length = 0;
  watchedPaths.length = 0;
  reported.length = 0;
  notLive.value = false;
  dropped.length = 0;
});

const fileCount = 40;

const open = async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-feed-'));
  roots.push(workspaceRoot);
  for (let index = 0; index < fileCount; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- fixture files, written in order.
    await writeFile(join(workspaceRoot, `f${String(index)}.txt`), `file ${String(index)}\n`);
  }
  /* A current project carries both setup files; opening writes neither (A4), so the first save records them as they are. */
  await writeFile(join(workspaceRoot, generatedIgnorePath), generatedIgnoreContent(undefined));
  await writeFile(join(workspaceRoot, generatedGitattributesPath), generatedGitattributesContent(undefined));
  const reads: string[] = [];
  const disk = new NodeFsProvider(workspaceRoot);
  const counted = Object.assign(Object.create(disk) as NodeFsProvider, {
    readFileStream: (path: string, ...rest: unknown[]) => {
      reads.push(path);
      // oxlint-disable-next-line typescript/no-unsafe-argument, typescript/no-explicit-any -- forwards the provider's own overloads.
      return (disk.readFileStream as (...arguments_: any[]) => ReturnType<NodeFsProvider['readFileStream']>)(
        path,
        ...rest,
      );
    },
  });
  const port = createIsomorphicGitRevisionPort({
    filesystem: new NodeFsProvider(workspaceRoot),
    checkouts: {
      projectId: projectIdSchema.parse('proj_Feed00000000000000000'),
      root: () => new NodeFsProvider(workspaceRoot),
    },
  });
  const revisions = createProjectRevisions({
    via: 'desktop',
    workspaceRoot,
    projectId: projectIdSchema.parse('proj_Feed00000000000000000'),
    port,
    filesystem: () => counted,
  });
  hosts.push(revisions);
  await expect.poll(() => revisions.status().checkoutId, { timeout: 20_000 }).toBeDefined();
  /* A save that records, answered by the head moving. */
  const save = async (): Promise<string> => {
    const before = revisions.status().headRevisionId;
    await revisions.channel.request({ command: 'saveRevision' });
    await expect.poll(() => revisions.status().headRevisionId, { timeout: 20_000 }).not.toBe(before);
    return revisions.status().headRevisionId ?? '';
  };
  const contentAt = async (head: string, path: string): Promise<string | undefined> => {
    const tree = await port.readTree(revisionId(head));
    const bytes = tree?.get(path);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  };
  return { workspaceRoot, reads, save, contentAt, revisions };
};

describe('the disk host’s change feed (E1)', () => {
  it('should re-read only the written file, and record a write the watcher had not reported yet', async () => {
    const host = await open();
    await host.save();
    /* The first save writes some fifty objects into the watched `.git`. On Windows that burst overflows the
     * watcher's buffer, which libuv reports as a change with no file name (run 44010131728: three `change:null`
     * after the first save's cookie), so the next save rightly reads everything. A one-file save consumes that
     * loss and writes too little to overflow, leaving the feed exact for the row's write. */
    await writeFile(join(host.workspaceRoot, 'f6.txt'), 'edited\n');
    await host.save();
    reported.length = 0;

    await writeFile(join(host.workspaceRoot, 'f7.txt'), 'edited\n');
    host.reads.length = 0;
    /* Asked at once: the watcher's event for that write is still on its way. */
    const head = await host.save();

    expect(host.reads, reported.join(' ')).toEqual(['f7.txt']);
    expect(await host.contentAt(head, 'f7.txt')).toBe('edited\n');
  }, 60_000);

  it('should watch the workspace by its long real path, which an 8.3 short Windows temp path is not', async () => {
    /* The workspace is spelled as `tmpdir()` gives it: `C:\Users\RUNNER~1\...` on the Windows runner, where libuv
     * aborts the process on the first event under a root watched by that spelling. */
    const host = await open();
    await host.save();

    await writeFile(join(host.workspaceRoot, 'f3.txt'), 'edited\n');
    const head = await host.save();

    expect(watchedPaths).toContain(await realpath(host.workspaceRoot));
    expect(await host.contentAt(head, 'f3.txt')).toBe('edited\n');
  }, 60_000);

  it('should read everything once a watch that started late goes live, so writes from before it are recorded', async () => {
    notLive.value = true;
    const host = await open();
    /* The cookie does not come back, so this save reads everything. */
    await host.save();
    await writeFile(join(host.workspaceRoot, 'f7.txt'), 'edited\n');
    await expect.poll(() => dropped, { timeout: 10_000 }).toContain('f7.txt');
    notLive.value = false;
    /* Live now: this write's event and the next cookie arrive, but the write above never will. */
    await writeFile(join(host.workspaceRoot, 'f8.txt'), 'edited\n');
    const head = await host.save();

    expect(await host.contentAt(head, 'f7.txt'), reported.join(' ')).toBe('edited\n');
  }, 60_000);

  it('should read everything after the watcher loses track', async () => {
    const host = await open();
    await host.save();

    /* The platform could not name the file it saw change. */
    for (const listener of watched) {
      // oxlint-disable-next-line typescript/no-restricted-types -- the platform's own "no file name" is `null`.
      listener('rename', null);
    }
    await writeFile(join(host.workspaceRoot, 'f7.txt'), 'edited\n');
    host.reads.length = 0;
    await host.save();

    expect(host.reads.length).toBeGreaterThanOrEqual(fileCount);
  }, 60_000);

  /* #2285: Node's own recursive `fs.watch` on Linux before 24.22 (Electron 43's 24.21 among them) kept a watch per
   * file, and a file replaced by rename kept the old inode's, so the next in-place write to it never made the checkout
   * dirty. `watchTree` watches directories, which report a write to any entry by its name. */
  it('should call an in-place write dirty after the file was replaced by rename', async () => {
    const host = await open();
    await host.save();

    const temporary = join(host.workspaceRoot, '.f7.txt.1.00000000-0000-4000-8000-000000000000.tmp');
    await writeFile(temporary, 'replaced\n');
    await rename(temporary, join(host.workspaceRoot, 'f7.txt'));
    await host.save();
    expect(host.revisions.status().dirty).toBe(false);

    await writeFile(join(host.workspaceRoot, 'f7.txt'), 'edited in place\n');

    await expect.poll(() => host.revisions.status().dirty, { timeout: 1000 }).toBe(true);
  }, 60_000);
});
