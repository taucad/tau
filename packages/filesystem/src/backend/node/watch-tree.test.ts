import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { watchTree } from '#backend/node/watch-tree.js';
import type { TreeWatcher } from '#backend/node/watch-tree.js';

/**
 * Write `name` at the root until a watch reports it.
 *
 * macOS starts a watch's FSEvents stream some time after `fs.watch` returns and drops what lands
 * before it, so one write can go unseen; the first report means the watch is live.
 *
 * @param root - The watched root.
 * @param name - The marker's name.
 * @param waiting - Where the watch's listener finds the marker's resolver by its path.
 */
const reported = async (root: string, name: string, waiting: Map<string, () => void>): Promise<void> => {
  const seen = Promise.withResolvers<boolean>();
  waiting.set(name, () => {
    seen.resolve(true);
  });
  for (;;) {
    writeFileSync(join(root, name), '');
    // oxlint-disable-next-line no-await-in-loop -- each write waits for the watch before the next.
    if (await Promise.race([seen.promise, delay(100, false)])) {
      break;
    }
  }
  waiting.delete(name);
};

/**
 * A live watch over a fresh temporary root that records what it reports.
 *
 * `barrier` writes a marker at the root and resolves once the watch reports it.
 * Every watch shares the process's one inotify queue, which delivers in order,
 * so by then each event raised by an earlier write has been handled too.
 *
 * @param root - The root to watch.
 * @returns The watch, once it has reported a write, with nothing recorded yet.
 */
const watched = async (root: string) => {
  const changes: Array<string | undefined> = [];
  const errors: Error[] = [];
  const waiting = new Map<string, () => void>();
  let markers = 0;
  const watcher: TreeWatcher = watchTree(root, {
    change: (path) => {
      changes.push(path);
      if (path !== undefined) {
        waiting.get(path)?.();
      }
    },
    error: (error) => {
      errors.push(error);
    },
  });
  const barrier = async (): Promise<void> => {
    markers += 1;
    await reported(root, `marker-${String(markers)}`, waiting);
  };
  await barrier();
  changes.length = 0;
  return { watcher, changes, errors, barrier };
};

describe('watchTree', () => {
  let root: string;
  let watch: Awaited<ReturnType<typeof watched>> | undefined;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tau-watch-tree-')));
  });

  afterEach(async () => {
    watch?.watcher.close();
    watch = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it('should report a watched directory replaced by a file of the same name without throwing (#2972)', async () => {
    watch = await watched(root);
    mkdirSync(join(root, 'main.ts'));
    writeFileSync(join(root, 'main.ts', 'child.ts'), 'export {};');
    await watch.barrier();
    watch.changes.length = 0;

    /* In one turn, so the removed directory's own events are handled only once the file stands in its place. */
    rmSync(join(root, 'main.ts'), { recursive: true });
    writeFileSync(join(root, 'main.ts'), '');
    await watch.barrier();

    expect(watch.changes).toContain('main.ts');
    expect(watch.changes).not.toContain('main.ts/main.ts');
    expect(watch.errors).toEqual([]);
  });

  it('should report writes inside a directory created after the watch started', async () => {
    watch = await watched(root);
    mkdirSync(join(root, 'parts', 'deep'), { recursive: true });
    await watch.barrier();
    writeFileSync(join(root, 'parts', 'deep', 'gear.ts'), 'export {};');
    await watch.barrier();

    expect(watch.changes).toContain('parts/deep/gear.ts');
  });

  it('should report each entry of a directory found after the watch started', async () => {
    watch = await watched(root);
    const staged = await mkdtemp(join(tmpdir(), 'tau-watch-tree-staged-'));
    mkdirSync(join(staged, 'nested'));
    writeFileSync(join(staged, 'nested', 'a.ts'), '');
    renameSync(staged, join(root, 'moved'));
    await watch.barrier();

    /*
     * The directory's own path stands for everything under it on every platform. On Linux the
     * per-directory watches also report each entry, since writes may land before a new
     * directory's watch does; the platforms' own recursive watches report the directory alone.
     */
    const expected = process.platform === 'linux' ? ['moved', 'moved/nested', 'moved/nested/a.ts'] : ['moved'];
    expect(watch.changes).toEqual(expect.arrayContaining(expected));
  });

  it('should keep reporting writes in a directory that replaced a file, and in one that replaced that directory', async () => {
    watch = await watched(root);
    writeFileSync(join(root, 'main.ts'), '');
    await watch.barrier();
    rmSync(join(root, 'main.ts'));
    mkdirSync(join(root, 'main.ts'));
    await watch.barrier();
    writeFileSync(join(root, 'main.ts', 'child.ts'), '');
    await watch.barrier();
    expect(watch.changes).toContain('main.ts/child.ts');

    rmSync(join(root, 'main.ts'), { recursive: true });
    mkdirSync(join(root, 'main.ts'));
    await watch.barrier();
    watch.changes.length = 0;
    writeFileSync(join(root, 'main.ts', 'other.ts'), '');
    await watch.barrier();

    expect(watch.changes).toContain('main.ts/other.ts');
    expect(watch.errors).toEqual([]);
  });

  it('should report an error once its root goes away', async () => {
    const failed = Promise.withResolvers<Error>();
    const waiting = new Map<string, () => void>();
    const watcher = watchTree(root, {
      change: (path) => {
        waiting.get(path ?? '')?.();
      },
      error: failed.resolve,
    });
    await reported(root, 'live', waiting);
    await rm(root, { recursive: true });
    const error = await failed.promise;
    watcher.close();

    expect(error).toMatchObject({ code: 'ENOENT' });
  });

  it('should report nothing after close', async () => {
    watch = await watched(root);
    await watch.barrier();
    watch.watcher.close();
    const count = watch.changes.length;
    writeFileSync(join(root, 'after-close.ts'), '');
    /* A second watch on the same root shares the inotify queue, so its report means the closed one was offered the event. */
    const control = await watched(root);
    await control.barrier();
    control.watcher.close();

    expect(watch.changes).toHaveLength(count);
  });

  it('should watch the directory a symbolic link to the root names', async () => {
    const real = join(root, 'real');
    mkdirSync(real);
    const link = join(root, 'link');
    /* A junction needs no privilege on Windows; elsewhere the type is ignored. */
    symlinkSync(real, link, 'junction');
    watch = await watched(link);
    writeFileSync(join(link, 'inside.ts'), '');
    await watch.barrier();

    expect(watch.changes).toContain('inside.ts');
    expect(watch.errors).toEqual([]);
  });

  it('should open no further watch once a change callback closes it', async () => {
    const changes: Array<string | undefined> = [];
    const seen = Promise.withResolvers<void>();
    const waiting = new Map<string, () => void>();
    const watcher: TreeWatcher = watchTree(root, {
      change: (path) => {
        /* The marker, and macOS's own report of the root, come before the move this test closes on. */
        if (path === 'live' || path === '') {
          waiting.get(path)?.();
          return;
        }
        changes.push(path);
        watcher.close();
        seen.resolve();
      },
      error: () => undefined,
    });
    await reported(root, 'live', waiting);
    const staged = await mkdtemp(join(tmpdir(), 'tau-watch-tree-closing-'));
    mkdirSync(join(staged, 'nested'));
    writeFileSync(join(staged, 'nested', 'a.ts'), '');
    renameSync(staged, join(root, 'moved'));
    await seen.promise;
    /* A second watch on the same root shares the event queue, so its report means the closed one was offered everything. */
    const control = await watched(root);
    writeFileSync(join(root, 'moved', 'nested', 'b.ts'), '');
    await control.barrier();
    control.watcher.close();

    /* Linux and Windows would otherwise go on to name `moved/nested` and `moved/nested/a.ts` after the close. */
    expect(changes).toHaveLength(1);
  });

  /* Linux and Windows report a moved-in directory's entries themselves; macOS reports the move alone. */
  it.runIf(process.platform === 'linux' || process.platform === 'win32')(
    'should report nothing more once a callback closes it inside a nested directory found after the watch started',
    async () => {
      const changes: string[] = [];
      const closedAt = Promise.withResolvers<number>();
      const watcher: TreeWatcher = watchTree(root, {
        change: (path) => {
          changes.push(path ?? '');
          if (path?.startsWith('moved/nested/') === true) {
            watcher.close();
            closedAt.resolve(changes.length);
          }
        },
        error: () => undefined,
      });
      const staged = await mkdtemp(join(tmpdir(), 'tau-watch-tree-nested-'));
      mkdirSync(join(staged, 'nested'));
      writeFileSync(join(staged, 'nested', 'a.ts'), '');
      /* Siblings the parent's discovery would still name after the nested close. */
      for (let index = 0; index < 20; index += 1) {
        writeFileSync(join(staged, `sibling-${String(index)}.ts`), '');
      }
      renameSync(staged, join(root, 'moved'));
      const count = await closedAt.promise;
      const control = await watched(root);
      await control.barrier();
      control.watcher.close();

      expect(changes).toHaveLength(count);
    },
  );

  it('should report a change to the root itself as the root, not as an entry named like it', async () => {
    const changes: Array<string | undefined> = [];
    const waiting = new Map<string, () => void>();
    const watcher = watchTree(root, {
      change: (path) => {
        changes.push(path);
        waiting.get(path ?? '')?.();
      },
      error: () => undefined,
    });
    /* On macOS every watch opens with a report of the root itself, under the root's own name. */
    await reported(root, 'live', waiting);
    watcher.close();

    expect(changes).not.toContain(basename(root));
  });

  it('should throw when its root cannot be watched', () => {
    expect(() => watchTree(join(root, 'missing'), { change: () => undefined, error: () => undefined })).toThrow();
  });
});
