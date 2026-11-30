/**
 * A provider confined to one child of its root (`confineTo`): how a host serves one folder to a client whose
 * storage model names a project as a directory under a root. The root is the folder's parent; nothing of the
 * parent but that one folder is readable, listable, writable or watchable.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import parcelWatcher from '@parcel/watcher';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NodeFsProvider, drainNodeFsProviderWatchClosures, nodeEntryObserver } from '#backend/node/provider.js';
import type { NodeFsWatchEvent } from '#backend/node/protocol.js';
import { tauPathPolicy } from '#path-registry.js';

const parents: string[] = [];
const providers: NodeFsProvider[] = [];

/** A parent holding the served folder, a sibling project, a file and the parent's own `.tau`. */
const createParent = (): string => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'tau-node-confined-')));
  parents.push(parent);
  mkdirSync(join(parent, 'served', 'src'), { recursive: true });
  writeFileSync(join(parent, 'served', 'tau.json'), '{}');
  writeFileSync(join(parent, 'served', 'src', 'main.ts'), 'export const part = 1;');
  mkdirSync(join(parent, 'sibling'));
  writeFileSync(join(parent, 'sibling', 'secret.txt'), 'sibling secret');
  mkdirSync(join(parent, 'served-two'));
  writeFileSync(join(parent, 'served-two', 'secret.txt'), 'prefix sibling secret');
  mkdirSync(join(parent, '.tau'));
  writeFileSync(join(parent, '.tau', 'workspace.json'), '{"parent":true}');
  writeFileSync(join(parent, 'notes.txt'), 'parent notes');
  return parent;
};

const confined = (parent: string): NodeFsProvider => {
  const provider = new NodeFsProvider(parent, { policy: tauPathPolicy, confineTo: 'served' });
  providers.push(provider);
  return provider;
};

afterEach(async () => {
  vi.restoreAllMocks();
  for (const provider of providers.splice(0)) {
    provider.dispose();
    // oxlint-disable-next-line no-await-in-loop -- Native watcher closures settle before their directory is removed.
    await drainNodeFsProviderWatchClosures(provider);
  }
  for (const parent of parents.splice(0)) {
    rmSync(parent, { recursive: true, force: true });
  }
});

describe('NodeFsProvider confined to one child', () => {
  it.each(['', '.', '..', 'a/b', String.raw`a\b`])('should refuse the confinement %j at construction', (confineTo) => {
    expect(() => new NodeFsProvider(tmpdir(), { confineTo })).toThrow(TypeError);
  });

  it('should read, list and stat inside the served folder', async () => {
    const provider = confined(createParent());

    await expect(provider.readFile('served/src/main.ts', 'utf8')).resolves.toBe('export const part = 1;');
    await expect(provider.readdir('served')).resolves.toEqual(expect.arrayContaining(['src', 'tau.json']));
    await expect(provider.stat('served')).resolves.toMatchObject({ type: 'dir' });
    await expect(provider.stat('served/tau.json')).resolves.toMatchObject({ type: 'file' });
    await expect(provider.hashFiles(['served/tau.json'])).resolves.toEqual({
      'served/tau.json': expect.stringMatching(/^[\da-f]{64}$/u) as string,
    });
  });

  it('should list the root as the served folder alone, in every listing', async () => {
    const provider = confined(createParent());

    await expect(provider.stat('')).resolves.toMatchObject({ type: 'dir' });
    await expect(provider.readdir('')).resolves.toEqual(['served']);
    await expect(provider.readdirEntries('')).resolves.toEqual([{ name: 'served', kind: 'dir' }]);
    const rows = await provider.readdirWithStats('');
    expect(rows.map(({ name }) => name)).toEqual(['served']);
  });

  it.each(['sibling', 'sibling/secret.txt', 'served-two/secret.txt', 'notes.txt', '.tau', '.tau/workspace.json'])(
    'should answer a read of %j as absent',
    async (outside) => {
      const provider = confined(createParent());

      await expect(provider.stat(outside)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.readFile(outside)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.readdir(outside)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(provider.exists(outside)).resolves.toBe(false);
      await expect(provider.hashFiles([outside])).resolves.toEqual({ [outside]: 'missing' });
    },
  );

  it('should refuse a path that climbs out of the root or the served folder', async () => {
    const provider = confined(createParent());

    await expect(provider.readFile('served/../sibling/secret.txt')).rejects.toThrow();
    await expect(provider.readFile('../outside.txt')).rejects.toThrow();
    await expect(provider.writeFile('served/../notes.txt', 'changed')).rejects.toThrow();
  });

  it('should refuse every mutation outside the served folder and leave the parent as it was', async () => {
    const parent = createParent();
    const provider = confined(parent);

    await expect(provider.writeFile('sibling/secret.txt', 'changed')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.writeFile('fresh.txt', 'new')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.writeFile('.tau/workspace.json', '{}')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.mkdir('fresh')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.mkdir('.tau/chats', { recursive: true })).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.unlink('notes.txt')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.rmdir('sibling')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.rename('served/tau.json', 'stolen.json')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.rename('sibling/secret.txt', 'served/secret.txt')).rejects.toMatchObject({
      code: 'EACCES',
    });
    const receipts = await provider.applyBatch([
      { op: 'write', path: 'sibling/batch.txt', data: new TextEncoder().encode('batch') },
      { op: 'delete', path: 'notes.txt' },
      { op: 'move', from: 'served/tau.json', to: 'moved.json' },
    ]);
    /* A refused move is reported `uncertain` by the batch runner, as any failed move is, and a delete looks its
     * entry up first, so it finds nothing. Nothing was applied. */
    expect(receipts.map(({ outcome }) => outcome)).not.toContain('applied');
    expect(receipts.map(({ error }) => (error as { code?: string } | undefined)?.code)).toEqual([
      'EACCES',
      'ENOENT',
      'EACCES',
    ]);

    expect(readFileSync(join(parent, 'sibling', 'secret.txt'), 'utf8')).toBe('sibling secret');
    expect(readFileSync(join(parent, 'notes.txt'), 'utf8')).toBe('parent notes');
    expect(readFileSync(join(parent, '.tau', 'workspace.json'), 'utf8')).toBe('{"parent":true}');
    expect(existsSync(join(parent, 'fresh.txt'))).toBe(false);
    expect(existsSync(join(parent, 'fresh'))).toBe(false);
    expect(existsSync(join(parent, 'stolen.json'))).toBe(false);
    expect(existsSync(join(parent, 'sibling', 'batch.txt'))).toBe(false);
    expect(existsSync(join(parent, 'served', 'tau.json'))).toBe(true);
  });

  it('should refuse to remove, rename or replace the served folder itself', async () => {
    const parent = createParent();
    const provider = confined(parent);
    mkdirSync(join(parent, 'empty-parent', 'served'), { recursive: true });
    const empty = new NodeFsProvider(join(parent, 'empty-parent'), { confineTo: 'served' });
    providers.push(empty);

    await expect(empty.rmdir('served')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.rename('served', 'served/inside')).rejects.toThrow();
    await expect(provider.rename('served/src', 'served')).rejects.toMatchObject({ code: 'EACCES' });
    await expect(provider.writeFile('served', 'a file now')).rejects.toThrow();
    await expect(provider.mkdir('served')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(existsSync(join(parent, 'empty-parent', 'served'))).toBe(true);
  });

  it('should write, create, move and delete inside the served folder', async () => {
    const parent = createParent();
    const provider = confined(parent);

    await provider.writeFile('served/fresh/nested/file.ts', 'export const fresh = 1;');
    await provider.mkdir('served/made/deep', { recursive: true });
    await provider.rename('served/tau.json', 'served/made/tau.json');
    await provider.unlink('served/src/main.ts');
    await provider.rmdir('served/src');

    expect(readFileSync(join(parent, 'served', 'fresh', 'nested', 'file.ts'), 'utf8')).toBe('export const fresh = 1;');
    expect(existsSync(join(parent, 'served', 'made', 'deep'))).toBe(true);
    expect(existsSync(join(parent, 'served', 'made', 'tau.json'))).toBe(true);
    expect(existsSync(join(parent, 'served', 'src'))).toBe(false);
  });

  it('should refuse a link that leaves the served folder, even one that stays inside the root', async () => {
    const parent = createParent();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'tau-node-confined-outside-')));
    parents.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'outside secret');
    symlinkSync(join(parent, 'sibling'), join(parent, 'served', 'to-sibling'));
    symlinkSync(join(parent, 'sibling', 'secret.txt'), join(parent, 'served', 'to-sibling-file'));
    symlinkSync(parent, join(parent, 'served', 'to-parent'));
    symlinkSync(join(parent, '.tau'), join(parent, 'served', 'to-parent-tau'));
    symlinkSync(outside, join(parent, 'served', 'to-outside'));
    symlinkSync(join(parent, 'served', 'src'), join(parent, 'served', 'to-src'));
    const provider = confined(parent);

    for (const escape of [
      'served/to-sibling/secret.txt',
      'served/to-sibling-file',
      'served/to-parent/notes.txt',
      'served/to-parent/sibling/secret.txt',
      'served/to-parent-tau/workspace.json',
      'served/to-outside/secret.txt',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- Each refusal is asserted in turn.
      await expect(provider.readFile(escape)).rejects.toThrow();
      // oxlint-disable-next-line no-await-in-loop -- Each refusal is asserted in turn.
      await expect(provider.stat(escape)).rejects.toThrow();
    }
    await expect(provider.writeFile('served/to-sibling/planted.txt', 'planted')).rejects.toThrow();
    await expect(provider.writeFile('served/to-sibling-file', 'overwritten')).rejects.toThrow();
    await expect(provider.writeFile('served/to-outside/planted.txt', 'planted')).rejects.toThrow();
    await expect(provider.mkdir('served/to-parent/planted')).rejects.toThrow();
    expect(existsSync(join(parent, 'sibling', 'planted.txt'))).toBe(false);
    expect(existsSync(join(outside, 'planted.txt'))).toBe(false);
    expect(existsSync(join(parent, 'planted'))).toBe(false);
    expect(readFileSync(join(parent, 'sibling', 'secret.txt'), 'utf8')).toBe('sibling secret');

    /* A link that stays inside the served folder is served, and the escaping ones are not listed. */
    await expect(provider.readFile('served/to-src/main.ts', 'utf8')).resolves.toBe('export const part = 1;');
    const listed = await provider.readdir('served');
    expect(listed).toContain('to-src');
    expect(listed.filter((name) => name.startsWith('to-') && name !== 'to-src')).toEqual([]);
  });

  it('should serve nothing once the served folder itself is replaced by a link', async () => {
    const parent = createParent();
    const provider = confined(parent);
    rmSync(join(parent, 'served'), { recursive: true });
    symlinkSync(join(parent, 'sibling'), join(parent, 'served'));

    await expect(provider.readFile('served/secret.txt')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(provider.writeFile('served/planted.txt', 'planted')).rejects.toThrow();
    expect(existsSync(join(parent, 'sibling', 'planted.txt'))).toBe(false);
  });

  it('should take no descriptor-relative entry claim', async () => {
    const provider = confined(createParent());

    await expect(
      nodeEntryObserver(provider).observe({ path: 'sibling/secret.txt', maximumBytes: 1024, maximumEntries: 8 }, () => {
        /* Never reached. */
      }),
    ).rejects.toMatchObject({ code: 'EOPNOTSUPP' });
  });

  it('should report a watch of the root for the served folder only', async () => {
    const parent = createParent();
    const provider = confined(parent);
    const events: NodeFsWatchEvent[] = [];
    await provider.watch({ paths: [''], recursive: true }, (event) => events.push(event));

    writeFileSync(join(parent, 'sibling', 'changed.txt'), 'sibling change');
    writeFileSync(join(parent, 'notes.txt'), 'parent change');
    writeFileSync(join(parent, 'served', 'src', 'added.ts'), 'export const added = 1;');

    await vi.waitFor(
      () => {
        expect(events).toContainEqual({ type: 'change', path: 'served/src/added.ts', kind: 'file' });
      },
      { timeout: 10_000 },
    );
    expect(
      events.filter((event) => event.type !== 'reset' && event.path !== 'served' && !event.path.startsWith('served/')),
    ).toEqual([]);
  });

  it('should watch nothing for a path outside the served folder', async () => {
    const parent = createParent();
    const provider = confined(parent);
    const events: NodeFsWatchEvent[] = [];
    await provider.watch({ paths: ['sibling', 'notes.txt', '.tau', ''], recursive: false }, (event) =>
      events.push(event),
    );
    const inside: NodeFsWatchEvent[] = [];
    await provider.watch({ paths: ['served'], recursive: true }, (event) => inside.push(event));

    writeFileSync(join(parent, 'sibling', 'changed.txt'), 'sibling change');
    writeFileSync(join(parent, 'notes.txt'), 'parent change');
    writeFileSync(join(parent, '.tau', 'workspace.json'), '{"parent":"changed"}');
    writeFileSync(join(parent, 'served', 'marker.txt'), 'marker');

    /* The marker inside the served folder proves the native watcher has reported by now. */
    await vi.waitFor(
      () => {
        expect(inside).toContainEqual({ type: 'change', path: 'served/marker.txt', kind: 'file' });
      },
      { timeout: 10_000 },
    );
    expect(events).toEqual([]);
  });

  it.each([
    [
      'deleted',
      (parent: string): void => {
        rmSync(join(parent, 'served'), { recursive: true });
      },
    ],
    [
      'moved',
      (parent: string): void => {
        renameSync(join(parent, 'served'), join(parent, 'moved-away'));
      },
    ],
  ])('should never watch above the served folder once it is %s under an open watch', async (removal, remove) => {
    const parent = createParent();
    const provider = confined(parent);
    const subscribe = vi.spyOn(parcelWatcher, 'subscribe');
    const events: NodeFsWatchEvent[] = [];
    await provider.watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await provider.watch({ paths: ['served/src/main.ts'], recursive: false }, (event) => events.push(event));

    const served = join(parent, 'served');
    const outsideServed = (): string[] =>
      subscribe.mock.calls.map(([directory]) => directory).filter((directory) => !directory.startsWith(served));

    if (removal === 'moved' && process.platform === 'win32') {
      /* Windows refuses to rename a directory that has an open watch handle, so the folder cannot move out from
       * under the watch there. */
      expect(() => {
        remove(parent);
      }).toThrow(expect.objectContaining({ code: 'EPERM' }));
      expect(outsideServed()).toEqual([]);
      return;
    }

    remove(parent);
    await vi.waitFor(
      () => {
        expect(events).toContainEqual({ type: 'reset' });
      },
      { timeout: 10_000 },
    );
    events.length = 0;
    writeFileSync(join(parent, 'notes.txt'), 'parent change');

    /* The folder comes back; the watch finds it again and reports what happens inside it. */
    mkdirSync(join(parent, 'served', 'src'), { recursive: true });
    await vi.waitFor(
      () => {
        writeFileSync(join(parent, 'served', 'src', 'again.ts'), String(Date.now()));
        expect(events).toContainEqual({ type: 'change', path: 'served/src/again.ts', kind: 'file' });
      },
      { timeout: 10_000, interval: 250 },
    );

    expect(outsideServed()).toEqual([]);
  });

  it('should settle a watch whose served folder was deleted even when the kernel already dropped its native watch', async () => {
    const parent = createParent();
    const provider = confined(parent);
    const subscribe = parcelWatcher.subscribe.bind(parcelWatcher);
    vi.spyOn(parcelWatcher, 'subscribe').mockImplementation(async (...arguments_) => {
      const subscription = await subscribe(...arguments_);
      return {
        unsubscribe: async () => {
          await subscription.unsubscribe();
          throw new Error('Unable to remove watcher: Invalid argument');
        },
      };
    });
    const events: NodeFsWatchEvent[] = [];
    await provider.watch({ paths: [''], recursive: true }, (event) => events.push(event));

    rmSync(join(parent, 'served'), { recursive: true });
    await vi.waitFor(
      () => {
        expect(events).toContainEqual({ type: 'reset' });
      },
      { timeout: 10_000 },
    );

    await expect(drainNodeFsProviderWatchClosures(provider)).resolves.toBeUndefined();
  });
});
