/**
 * HA-I10: a provider open on a folder shared with `tau serve` honours a fresh Node writer's marker, takes a stale one
 * over after the XD3 bound, and always takes a provider marker (H51).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserChatStore } from '#browser.js';
import { chatStoreBinding } from '#launchers/chat-store.js';
import { foreignRunStaleMilliseconds } from '#log/foreign-runs.js';
import { testChatId } from '#test/wire-ids.fixture.js';
import { agentWorkerIdSchema } from '#wire/ids.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

const logPath = '.tau/chats/chat/events.jsonl';
const lockPath = `${logPath}.lock`;
const now = Date.parse('2026-11-26T12:00:00.000Z');
const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const row = (recordedAt: number): string =>
  `${JSON.stringify({
    version: 1,
    leaderEpoch: 'node-term',
    sequence: 0,
    recordedAt: new Date(recordedAt).toISOString(),
    runId: 'run-1',
    type: 'run.lifecycle',
    state: 'admitted',
  })}\n`;

/** Holds the next read of the marker: it reads the bytes there now and answers once `release` resolves. */
type MarkerReadHold = { armed?: PromiseWithResolvers<void> };

/** A `webaccess`-like provider: `stat` answers `File.lastModified` as `mtimeMs`. */
const createFileSystem = (
  files: Map<string, Uint8Array<ArrayBuffer>>,
  mtimes: Map<string, number>,
  hold: MarkerReadHold = {},
) => ({
  exists: async (path: string) => files.has(path),
  readFile: async (path: string) => {
    const bytes = files.get(path);
    if (bytes === undefined) {
      throw Object.assign(new Error(`Missing ${path}`), { code: 'ENOENT' });
    }
    const { armed } = hold;
    if (armed !== undefined && path === lockPath) {
      hold.armed = undefined;
      await armed.promise;
    }
    return new Uint8Array(bytes);
  },
  writeFile: async (path: string, data: Uint8Array<ArrayBuffer> | string) => {
    files.set(path, typeof data === 'string' ? encode(data) : new Uint8Array(data));
  },
  appendFile: async (path: string, data: Uint8Array<ArrayBuffer> | string) => {
    const prior = files.get(path) ?? new Uint8Array();
    const added = typeof data === 'string' ? encode(data) : data;
    const next = new Uint8Array(prior.byteLength + added.byteLength);
    next.set(prior);
    next.set(added, prior.byteLength);
    files.set(path, next);
  },
  unlink: async (path: string) => {
    files.delete(path);
  },
  stat: async (path: string) => {
    const bytes = files.get(path);
    if (bytes === undefined) {
      throw Object.assign(new Error(`Missing ${path}`), { code: 'ENOENT' });
    }
    return { size: bytes.byteLength, mtimeMs: mtimes.get(path) ?? 0 };
  },
});

const open = async (
  files: Map<string, Uint8Array<ArrayBuffer>>,
  mtimes: Map<string, number>,
  hold: MarkerReadHold = {},
) =>
  chatStoreBinding(
    createBrowserChatStore({
      projectId: exampleId(projectIdSchema, 'project'),
      tabId: agentWorkerIdSchema.parse('tab'),
      build: 'build',
      log: { kind: 'provider', fileSystem: createFileSystem(files, mtimes, hold) },
    }),
  ).openWriter(testChatId('chat'));

const nodeMarker = encode('4242\n/projects/p/.tau/chats/chat/events.jsonl\n');

describe('provider open and a Node writer marker (HA-I10)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses WRITER_LOCKED while a just-opened Node writer on an idle chat is fresh by its marker mtime', async () => {
    const files = new Map([
      [logPath, encode(row(now - 3 * 60 * 60 * 1000))],
      [lockPath, nodeMarker],
    ]);
    const mtimes = new Map([[lockPath, now - 1000]]);

    await expect(open(files, mtimes)).rejects.toMatchObject({ code: 'WRITER_LOCKED' });
    expect(files.get(lockPath)).toEqual(nodeMarker);
  });

  it('refuses while the newest row is fresh, even with an old marker mtime', async () => {
    const files = new Map([
      [logPath, encode(row(now - 60_000))],
      [lockPath, nodeMarker],
    ]);

    await expect(open(files, new Map([[lockPath, now - foreignRunStaleMilliseconds * 2]]))).rejects.toMatchObject({
      code: 'WRITER_LOCKED',
    });
  });

  it('takes a stale Node marker over once both its row and its mtime are past the XD3 bound', async () => {
    const stale = now - foreignRunStaleMilliseconds - 1;
    const files = new Map([
      [logPath, encode(row(stale))],
      [lockPath, nodeMarker],
    ]);

    const writer = await open(files, new Map([[lockPath, stale]]));

    expect(new TextDecoder().decode(files.get(lockPath))).toMatch(/^\d+\n$/u);
    await writer.close();
  });

  it('treats a non-numeric marker as Node format and honours it while fresh', async () => {
    const files = new Map([[lockPath, encode('not a number\n')]]);

    await expect(open(files, new Map([[lockPath, now]]))).rejects.toMatchObject({ code: 'WRITER_LOCKED' });
  });

  it('treats a bare pid marker from an older Node build as Node format, not a provider marker', async () => {
    const files = new Map([[lockPath, encode('4242\n')]]);

    await expect(open(files, new Map([[lockPath, now - 1000]]))).rejects.toMatchObject({ code: 'WRITER_LOCKED' });
    expect(new TextDecoder().decode(files.get(lockPath))).toBe('4242\n');
  });

  it('touches its own provider marker and never a successor’s', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const writer = await open(files, new Map());
    const own = files.get(lockPath);
    files.set(lockPath, new Uint8Array(own!));
    await writer.touch?.();
    expect(files.get(lockPath)).toEqual(own);
    expect(files.get(lockPath)).not.toBe(own);

    const successor = encode('4242\n/elsewhere\n');
    files.set(lockPath, successor);
    await writer.touch?.();
    expect(files.get(lockPath)).toBe(successor);
    await writer.close();
  });

  /* Review: a `tau serve` that took this tab's stale marker over keeps it when the tab closes, so no second writer. */
  it('leaves a Node writer’s takeover marker in place on close, so the next provider open is refused', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const mtimes = new Map<string, number>();
    const writer = await open(files, mtimes);
    files.set(lockPath, nodeMarker);
    mtimes.set(lockPath, now);

    await writer.touch?.();
    await writer.close();

    expect(files.get(lockPath)).toEqual(nodeMarker);
    await expect(open(files, mtimes)).rejects.toMatchObject({ code: 'WRITER_LOCKED' });
  });

  it('never writes its marker back once closed, even when a touch races the close', async () => {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const hold: MarkerReadHold = {};
    const writer = await open(files, new Map(), hold);
    /* The touch reads its own marker, then waits; the close removes it meanwhile; then the touch's read answers. */
    const release = Promise.withResolvers<void>();
    hold.armed = release;
    const touching = writer.touch?.();
    await writer.close();
    expect(files.has(lockPath)).toBe(false);
    release.resolve();
    await touching;
    expect(files.has(lockPath)).toBe(false);
  });

  it('always takes a provider marker (one epoch-millisecond line), however fresh', async () => {
    const files = new Map([[lockPath, encode(`${String(now)}\n`)]]);

    const writer = await open(files, new Map([[lockPath, now]]));

    await writer.close();
    expect(files.has(lockPath)).toBe(false);
  });

  it('takes a paused run past its hold over: no touch and no row for longer than the bound', async () => {
    /* Heartbeats stop past `pausedRunHoldMilliseconds`, so the marker and the newest row age together. */
    const pausedAt = now - foreignRunStaleMilliseconds - 60_000;
    const files = new Map([
      [logPath, encode(row(pausedAt))],
      [lockPath, nodeMarker],
    ]);

    const writer = await open(files, new Map([[lockPath, pausedAt]]));

    await writer.close();
  });
});
