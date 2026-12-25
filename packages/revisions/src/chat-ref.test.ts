/**
 * Chats on the graph, on both legs (I4).
 *
 * One table, two adapters: `isomorphic-git` over a memory provider, and native
 * git over a `mktemp` repository wherever `git` is on `PATH`. The rows are the
 * W17 contract — a chat ref whose tree is the chat directory and whose parent is
 * the previous ref value; a projection the fetch path writes through the
 * checkout's own filesystem; a CAS loser that replays its segment onto the
 * remote tree and loses no record; and *Sync chats* off meaning no ref exists at
 * all.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import { classify } from '@taucad/filesystem/path-registry';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import type { FileSystemProvider } from '@taucad/filesystem';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  chatIdOfRef,
  chatRecordsPath,
  chatRefName,
  chatPulledAtPath,
  chatSegmentPath,
  projectChats,
  pullRecordAfter,
  replayChatSegment,
  writeChatRef,
} from '#chat-ref.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { createNativeGitRevisionPort } from '#native-git-port.js';
import { isHostLocalRef, refPatternIsHostLocal } from '#remotes.js';
import { startGitHttpBackend } from '#test/git-http-backend.js';
import type { RevisionId } from '#algorithms/index.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { legacyChatNameSchema } from '@taucad/project-core/stored-chat-id';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import { exampleChatId, exampleProjectId, exampleRecordDeviceId } from '#test/example-ids.js';
import type { RevisionPort } from '#revision-port.js';
import { gitToolchainOnPath } from '#test/native-git-harness.js';
import { recordedBy } from '#test/identity.js';

const decoder = new TextDecoder();
const projectId = exampleProjectId('project-chat-refs');
const chatId = exampleChatId('chat_one');
const actorId = 'actor-w17';
const now = Date.UTC(2026, 8, 13, 6, 0, 0);

type Harness = Readonly<{
  port: RevisionPort;
  /** The checkout whose `.tau/chats/**` is the canonical form. */
  checkout: FileSystemProvider;
  dispose: () => Promise<void>;
}>;

const isomorphicHarness = async (): Promise<Harness> => {
  const filesystem = await createMemoryProvider();
  const checkout = await createMemoryProvider();
  return {
    port: createIsomorphicGitRevisionPort({ filesystem }),
    checkout,
    dispose: async () => {
      await Promise.resolve();
    },
  };
};

const nativeHarness = async (): Promise<Harness> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-chat-refs-'));
  const repositoryPath = join(root, 'project');
  await mkdir(repositoryPath, { recursive: true });
  return {
    /* The checkout is a memory provider on both legs: the chat directory is
     * `records`, so the port never reads it and the leg under test is the object
     * and ref half, not the disk the files happen to sit on. */
    port: createNativeGitRevisionPort({ repositoryPath, checkouts: { projectId, directory: join(root, 'checkouts') } }),
    checkout: await createMemoryProvider(),
    dispose: async () => rm(root, { force: true, recursive: true }),
  };
};

const writeChatFiles = async (
  checkout: FileSystemProvider,
  files: Readonly<Record<string, string>>,
  id: ChatName = chatId,
): Promise<void> => {
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => checkout.writeFile(`${chatRecordsPath(id)}/${path}`, content)),
  );
};

const readChatFile = async (
  checkout: FileSystemProvider,
  path: string,
  id: ChatName = chatId,
): Promise<string | undefined> => {
  try {
    return await checkout.readFile(`${chatRecordsPath(id)}/${path}`, 'utf8');
  } catch {
    return undefined;
  }
};

const readChatBytes = async (
  checkout: FileSystemProvider,
  path: string,
  id = chatId,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  try {
    return await checkout.readFile(`${chatRecordsPath(id)}/${path}`);
  } catch {
    return undefined;
  }
};

/* Attachments as the closed tree spells them (D12): bytes named by their
 * lowercase SHA-256 hex and one of the five stored media types. The hashes here
 * are shaped, not computed — `chat-ref` validates the spelling, and the store
 * that mints the name is the UI's own. */
const imageHash = 'a1'.repeat(32);
const documentHash = 'b2'.repeat(32);
const imagePath = `attachments/${imageHash}.jpg`;
const documentPath = `attachments/${documentHash}.pdf`;
/* Binary on purpose: a JPEG's SOI/APP0 and a PDF header, so a leg that decoded
 * or re-encoded a blob on the way through would not round-trip. */
const imageBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const documentBytes = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00]);

describe('chat ref naming', () => {
  it('reads a chat id from a local ref and from its remote-tracking spelling', () => {
    expect(chatIdOfRef(chatRefName(chatId))).toBe(chatId);
    expect(chatIdOfRef(`refs/remotes/tau/tau/chats/${chatId}`)).toBe(chatId);
    expect(chatIdOfRef('refs/heads/main')).toBeUndefined();
    expect(chatIdOfRef('refs/tau/evidence/abc')).toBeUndefined();
  });

  /* Git admits ref names a chat id refuses, and an earlier build named chats so: such a ref is read by the name it carries. */
  it('reads the name an earlier build gave its chat from a chat ref that is no chat id', () => {
    expect(chatIdOfRef('refs/tau/chats/chat@one')).toBe(legacyChatNameSchema.parse('chat@one'));
    expect(chatIdOfRef('refs/remotes/tau/tau/chats/chat+one')).toBe(legacyChatNameSchema.parse('chat+one'));
    expect(chatIdOfRef(`refs/tau/chats/${'c'.repeat(129)}`)).toBe(legacyChatNameSchema.parse('c'.repeat(129)));
    expect(chatIdOfRef('refs/tau/chats/nested/chat')).toBeUndefined();
  });

  /* What the projection writes, and what the registry says about it: the watch
   * plane reports it (`watch: 'ui'`, so the chat list repaints) and the revision
   * cut never does (`versioned: false`, so a fetched chat mints nothing). A
   * write through the checkout's own filesystem is the host's, not a user edit
   * the tree has to reconcile. */
  it('projects only into paths the registry calls watched, unversioned records', () => {
    for (const path of [
      `${chatRecordsPath(chatId)}/chat.json`,
      `${chatRecordsPath(chatId)}/${chatSegmentPath(exampleRecordDeviceId('device-a'))}`,
    ]) {
      const provenance = classify(path);
      expect(provenance.class).toBe('records');
      expect(provenance.versioned).toBe(false);
      expect(provenance.watch).toBe('ui');
      expect(provenance.agentAccess).toBe('read-only');
    }
  });

  /* The one pin W11b's report asks this lane for: `refs/tau/chats/*` is the
   * record set the design pushes, so a guard that called it host-local would
   * silently stop every chat at the wire. */
  it('never treats a chat ref as host-local', () => {
    expect(isHostLocalRef(chatRefName(chatId))).toBe(false);
    expect(refPatternIsHostLocal('refs/tau/chats/*')).toBe(false);
    expect(isHostLocalRef('refs/tau/workspaces/w1')).toBe(true);
  });
});

describe.each([
  ['isomorphic-git', isomorphicHarness, true],
  ['native-git', nativeHarness, gitToolchainOnPath],
] as const)('%s chat refs', (_engine, createHarness, enabled) => {
  let harness: Harness;

  /* Every row owns its store: a shared one made each row read what the rows before it wrote, so the empty-namespace
   * row and the rows that build on `chat_one` held only in declaration order. */
  beforeEach(async () => {
    harness = await createHarness();
    await harness.port.init({ author: { name: 'Tau', email: 'tau@example.com' } });
  });

  afterEach(async () => {
    await harness.dispose();
  });

  const write = async (deviceId: string, syncChats = true): ReturnType<typeof writeChatRef> =>
    writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId(deviceId),
      chatId,
      syncChats,
      ...recordedBy(actorId),
      now,
    });

  /* Device A's `chat_one`, recorded twice: the ref the projection, replay and conflict rows read, as the recording
   * row leaves it. */
  const recordChatOne = async (): Promise<RevisionId> => {
    await writeChatFiles(harness.checkout, {
      'chat.json': '{"id":"chat_one","name":"First"}',
      'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n',
    });
    await write('device-a');
    await writeChatFiles(harness.checkout, { 'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n{"s":1}\n' });
    const { head } = await write('device-a');
    return head!;
  };

  /* Before the first write there is no `refs/tau/chats` at all: an empty
   * namespace has to answer empty on both legs, not throw — isomorphic-git
   * walks a directory that does not exist, and native git reads packed-refs. */
  it.runIf(enabled)('answers an empty list for a namespace that holds no ref yet', async () => {
    expect(await harness.port.listRefs('refs/tau/chats/')).toEqual([]);
  });

  it.runIf(enabled)('records the chat directory as the ref tree, parented on the previous ref', async () => {
    await writeChatFiles(harness.checkout, {
      'chat.json': '{"id":"chat_one","name":"First"}',
      'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n',
    });

    const first = await write('device-a');
    expect(first.status).toBe('updated');
    expect(first.expectedLocalHead).toBeUndefined();
    expect(first.head).toBeDefined();

    const tree = await harness.port.readTree(first.head!);
    expect(tree?.entries().map((entry) => entry.path)).toEqual([
      'chat.json',
      chatSegmentPath(exampleRecordDeviceId('device-a')),
    ]);
    expect(decoder.decode(tree?.get(chatSegmentPath(exampleRecordDeviceId('device-a'))))).toBe(
      '{"leaderEpoch":"e1","sequence":0}\n',
    );

    /* Orphan-parented: the first commit of the chain has no parents, so nothing
     * about a chat is reachable from a branch and a refused chat ref cannot
     * block one. */
    const record = await harness.port.readRevision(first.head!);
    expect(record?.parents).toEqual([]);

    await writeChatFiles(harness.checkout, { 'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n{"s":1}\n' });
    const second = await write('device-a');
    expect(second.status).toBe('updated');
    expect(second.expectedLocalHead).toBe(first.head);
    const secondRecord = await harness.port.readRevision(second.head!);
    expect(secondRecord?.parents).toEqual([first.head]);
    expect(await harness.port.readRef(chatRefName(chatId))).toBe(second.head);
  });

  it.runIf(enabled)('lists the chat ref in its own namespace and answers in full names', async () => {
    await recordChatOne();
    const listed = await harness.port.listRefs('refs/tau/chats/');
    expect(listed.map((reference) => reference.name)).toContain(chatRefName(chatId));
    /* And the branch vocabulary is unchanged: an unprefixed call still answers
     * short branch names, which is what every other caller reads. */
    const branches = await harness.port.listRefs();
    expect(branches.every((reference) => !reference.name.startsWith('refs/'))).toBe(true);
  });

  it.runIf(enabled)('writes nothing at all when Sync chats is off', async () => {
    const offChat = exampleChatId('chat_files_only');
    await writeChatFiles(harness.checkout, { 'chat.json': '{"id":"chat_files_only"}' }, offChat);
    const refused = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: offChat,
      syncChats: false,
      ...recordedBy(actorId),
      now,
    });
    expect(refused.status).toBe('disabled');
    expect(await harness.port.readRef(chatRefName(offChat))).toBeUndefined();
  });

  it.runIf(enabled)('writes no ref for a chat whose only log is empty', async () => {
    /* What the desktop registration probe left behind: a log opened, never written. */
    const emptyChat = exampleChatId('00000000-0000-4000-8000-000000000000');
    await writeChatFiles(
      harness.checkout,
      { 'events.jsonl': '', [chatSegmentPath(exampleRecordDeviceId('device-b'))]: '' },
      emptyChat,
    );
    const written = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: emptyChat,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });
    expect(written).toMatchObject({ status: 'upToDate', head: undefined });
    expect(await harness.port.readRef(chatRefName(emptyChat))).toBeUndefined();
  });

  it.runIf(enabled)('is a no-op when the directory already matches the ref', async () => {
    await recordChatOne();
    const repeated = await write('device-a');
    expect(repeated.status).toBe('upToDate');
  });

  it.runIf(enabled)('adopts a fetched head that already holds everything its own orphan chain has', async () => {
    const adoptedChat = exampleChatId('chat_adopted');
    await writeChatFiles(
      harness.checkout,
      { 'chat.json': '{"id":"chat_adopted"}', 'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n' },
      adoptedChat,
    );
    const orphan = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: adoptedChat,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });
    const tree = await harness.port.readTree(orphan.head!);
    /* What the remote holds: another orphan commit of the same tree, as a first
     * push that raced this device's own first write leaves it. */
    const fetched = await harness.port.writeRevision({
      parents: [],
      tree: tree!,
      largeObjects: false,
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 1 },
      summary: { generated: `Chat ${adoptedChat}` },
    });

    const replayed = await replayChatSegment({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: adoptedChat,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: revisionId(fetched.commitId),
    });

    /* Nothing to add, so the local ref becomes the remote's head, and the next
     * push offers a fast-forward instead of the refused orphan again. */
    expect(replayed.status).toBe('upToDate');
    expect(await harness.port.readRef(chatRefName(adoptedChat))).toBe(revisionId(fetched.commitId));
  });

  it.runIf(enabled)("projects a fetched tree into the checkout without touching this device's own log", async () => {
    /* Device B's world: its own log at `events.jsonl`, and device A's ref. */
    const head = await recordChatOne();
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(chatId)}/events.jsonl`, '{"leaderEpoch":"e2","sequence":0}\n');

    const projected = await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-b'),
      refs: [{ name: `refs/remotes/tau/tau/chats/${chatId}`, head }],
    });

    expect(projected).toEqual([chatId]);
    expect(await readChatFile(target, 'chat.json')).toBe('{"id":"chat_one","name":"First"}');
    expect(await readChatFile(target, chatSegmentPath(exampleRecordDeviceId('device-a')))).toBe(
      '{"leaderEpoch":"e1","sequence":0}\n{"s":1}\n',
    );
    /* Never rewritten: `events.jsonl` is the file this device's agent host is
     * appending to, and a tree's copy of it would truncate a live log. */
    expect(await readChatFile(target, 'events.jsonl')).toBe('{"leaderEpoch":"e2","sequence":0}\n');

    /* Idempotent: the same refs a second time change no bytes, so the watch
     * plane sees one change per real change (A38 "coalesce at the seam"). */
    expect(
      await projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-b'),
        refs: [{ name: `refs/remotes/tau/tau/chats/${chatId}`, head }],
      }),
    ).toEqual([]);
  });

  /* Before ID2c a chat could be named by any one path segment: such a chat is still recorded, and projected on another
   * device under the name it has, so it is not lost there (program rule). */
  it.runIf(enabled)('records, and projects on another device, a chat an earlier build named', async () => {
    const legacy = legacyChatNameSchema.parse('chat@one+café');
    await writeChatFiles(harness.checkout, { 'chat.json': '{"name":"Older"}', 'events.jsonl': '{"s":0}\n' }, legacy);
    const written = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: legacy,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });
    expect(written.status).toBe('updated');
    expect(await harness.port.readRef('refs/tau/chats/chat@one+café')).toBe(written.head);

    const target = await createMemoryProvider();
    const told: ChatName[] = [];
    const projected = await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-b'),
      refs: [
        {
          name: 'refs/remotes/tau/tau/chats/chat@one+café',
          head: written.head!,
        },
      ],
      onWritten: (id) => told.push(id),
    });

    expect(projected).toEqual([legacy]);
    expect(told).toEqual([legacy]);
    expect(await readChatFile(target, 'chat.json', legacy)).toBe('{"name":"Older"}');
    expect(await readChatFile(target, chatSegmentPath(exampleRecordDeviceId('device-a')), legacy)).toBe('{"s":0}\n');
  });

  /*
   * XD3, rounds 18 and 19: a pull records, beside the other devices' segments and once those are written, how long pulls
   * have found each segment as it is, so a reader can tell quiet pulls evidenced from quiet it only inferred. Quiet is
   * the sum of capped gaps between recorded pulls that found the same bytes, never one clock reading against another:
   * a clock that went back only shortens it, and one that jumped ahead adds one capped gap.
   */
  it.runIf(enabled)('records how long pulls found each other device’s segment as it is', async () => {
    const id = exampleChatId(`pulled_${_engine}`);
    const first = '{"leaderEpoch":"a","sequence":0}\n';
    const commit = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([[chatSegmentPath(exampleRecordDeviceId('device-a')), first]]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Pulled' },
    });
    const references = [{ name: chatRefName(id), head: revisionId(commit.commitId) }];
    const target = await createMemoryProvider();
    const pull = async (pulledAt?: number, listed = references) =>
      projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-b'),
        refs: listed,
        pulledAt,
      });
    const read = async (checkout: FileSystemProvider) => readChatFile(checkout, chatPulledAtPath, id);
    const record = (at: number, size: number, quiet: number) =>
      `${String(at)}\n${exampleRecordDeviceId('device-a')}.jsonl ${String(size)} ${String(quiet)}`;
    const size = new TextEncoder().encode(first).byteLength;

    await pull();
    expect(await read(target)).toBeUndefined();

    await pull(now);
    expect(await read(target)).toBe(record(now, size, 0));
    /* Under half a minute later, with nothing new: nothing is written. */
    await pull(now + 20_000);
    expect(await read(target)).toBe(record(now, size, 0));
    await pull(now + 60_000);
    expect(await read(target)).toBe(record(now + 60_000, size, 60_000));
    /* The clock went back an hour: the gap counts as nothing, and the pulls after it count as they go. */
    await pull(now - 3_600_000);
    expect(await read(target)).toBe(record(now - 3_600_000, size, 60_000));
    await pull(now - 3_540_000);
    expect(await read(target)).toBe(record(now - 3_540_000, size, 120_000));
    /* The clock jumped two hours ahead: one gap counts two minutes at most. */
    await pull(now + 3_600_000);
    expect(await read(target)).toBe(record(now + 3_600_000, size, 240_000));

    /* A pull that brings the other device's new rows starts its quiet again. */
    const second = `${first}{"leaderEpoch":"a","sequence":1}\n`;
    const grown = await harness.port.writeRevision({
      parents: [revisionId(commit.commitId)],
      tree: new ImmutableRevisionTree([[chatSegmentPath(exampleRecordDeviceId('device-a')), second]]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 1 },
      summary: { generated: 'Grown' },
    });
    await pull(now + 3_610_000, [{ name: chatRefName(id), head: revisionId(grown.commitId) }]);
    expect(await read(target)).toBe(record(now + 3_610_000, new TextEncoder().encode(second).byteLength, 0));

    /* A chat holding no other device's segment has no other device's run to observe. */
    const alone = await createMemoryProvider();
    await projectChats({
      port: harness.port,
      filesystem: alone,
      deviceId: exampleRecordDeviceId('device-a'),
      refs: references,
      pulledAt: now,
    });
    expect(await read(alone)).toBeUndefined();
  });

  /* The record's step is the agent host's Lean model's (`notePull`, T11): every case of its corpus answers the same. */
  it('answers every pull of the Lean model’s pull corpus as the model does', () => {
    const corpus = fileURLToPath(new URL('../../agent-host/specs/lean/corpus/pull-records', import.meta.url));
    const trace = readFileSync(`${corpus}.trace`, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('PULL '));
    const expected = readFileSync(`${corpus}.expected`, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('QN '));
    const answers = trace.map((line) => {
      const [, cap, throttle, prior, at, size] = line.split(' ');
      expect([cap, throttle]).toEqual(['120000', '30000']);
      const [clock, priorSize, quiet] = prior === '-' ? [] : prior!.split(':');
      const priorText = prior === '-' ? '' : `${clock!}\nx.jsonl ${priorSize!} ${quiet!}`;
      const next = pullRecordAfter(priorText, Number(at), [`x.jsonl ${size!}`]) ?? priorText;
      const [nextClock, entry] = next.split('\n');
      return `QN ${nextClock!} ${entry!.split(' ').slice(1).join(' ')}`;
    });

    expect(answers.length).toBeGreaterThan(100);
    expect(answers).toEqual(expected);
  });

  it.runIf(enabled)('never truncates a compatible foreign segment and rejects divergent bytes', async () => {
    const id = exampleChatId(`append_${_engine}`);
    const old = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['events/device-a.jsonl', '{"leaderEpoch":"a","sequence":0}\n']]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Old segment' },
    });
    const oldHead = revisionId(old.commitId);
    const longer = await harness.port.writeRevision({
      parents: [oldHead],
      tree: new ImmutableRevisionTree([
        ['events/device-a.jsonl', '{"leaderEpoch":"a","sequence":0}\n{"leaderEpoch":"a","sequence":1}\n'],
      ]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 1 },
      summary: { generated: 'Longer segment' },
    });
    const longerHead = revisionId(longer.commitId);
    const target = await createMemoryProvider();

    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-c'),
      refs: [{ name: chatRefName(id), head: longerHead }],
    });
    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-c'),
      refs: [{ name: chatRefName(id), head: oldHead }],
    });
    expect(await readChatFile(target, 'events/device-a.jsonl', id)).toBe(
      '{"leaderEpoch":"a","sequence":0}\n{"leaderEpoch":"a","sequence":1}\n',
    );

    const divergent = await harness.port.writeRevision({
      parents: [oldHead],
      tree: new ImmutableRevisionTree([
        ['events/device-a.jsonl', '{"leaderEpoch":"a","sequence":0}\n{"different":true}\n'],
      ]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 2 },
      summary: { generated: 'Divergent segment' },
    });
    await expect(
      projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-c'),
        refs: [{ name: chatRefName(id), head: revisionId(divergent.commitId) }],
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    expect(await readChatFile(target, 'events/device-a.jsonl', id)).toBe(
      '{"leaderEpoch":"a","sequence":0}\n{"leaderEpoch":"a","sequence":1}\n',
    );
  });

  it.runIf(enabled)('applies remote-only metadata changes and preserves conflicting local edits', async () => {
    const id = exampleChatId(`metadata_${_engine}`);
    const first = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['chat.json', '{"name":"First"}']]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'First metadata' },
    });
    const firstHead = revisionId(first.commitId);
    const renamed = await harness.port.writeRevision({
      parents: [firstHead],
      tree: new ImmutableRevisionTree([['chat.json', '{"name":"Renamed remotely"}']]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 1 },
      summary: { generated: 'Renamed metadata' },
    });
    const target = await createMemoryProvider();
    for (const head of [firstHead, revisionId(renamed.commitId)]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Replay order is the claim: the rename must land after the first head.
      await projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-c'),
        refs: [{ name: chatRefName(id), head }],
      });
    }
    expect(await readChatFile(target, 'chat.json', id)).toBe('{"name":"Renamed remotely"}');

    await target.writeFile(`${chatRecordsPath(id)}/chat.json`, '{"name":"Local edit"}');
    await expect(
      projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-c'),
        refs: [{ name: chatRefName(id), head: firstHead }],
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    expect(await readChatFile(target, 'chat.json', id)).toBe('{"name":"Local edit"}');
  });

  /* CH1: two devices that each only sent a turn diverge in `updatedAt` and
   * `recencyAt`, which must merge, and must never withhold the other log. */
  const twoSidedRecord = async (
    id: ChatId,
    records: Readonly<Record<'base' | 'incoming' | 'local', Record<string, unknown>>>,
  ): Promise<Readonly<{ target: FileSystemProvider; project: () => ReturnType<typeof projectChats> }>> => {
    const base = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['chat.json', JSON.stringify(records.base)]]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Base record' },
    });
    const incoming = await harness.port.writeRevision({
      parents: [revisionId(base.commitId)],
      tree: new ImmutableRevisionTree([
        ['chat.json', JSON.stringify(records.incoming)],
        ['events/device-a.jsonl', '{"leaderEpoch":"a","sequence":0}\n'],
      ]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now + 1 },
      summary: { generated: 'Incoming record' },
    });
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(id)}/chat.json`, JSON.stringify(records.local));
    return {
      target,
      project: async () =>
        projectChats({
          port: harness.port,
          filesystem: target,
          deviceId: exampleRecordDeviceId('device-b'),
          refs: [{ name: chatRefName(id), head: revisionId(incoming.commitId) }],
        }),
    };
  };

  it.runIf(enabled)('converges independent permanent deletions without resurrecting the chat', async () => {
    const id = exampleChatId(`purged_${_engine}`);
    const { target, project } = await twoSidedRecord(id, {
      base: { id, name: 'Chat', createdAt: 1, updatedAt: 10, deletedAt: 5 },
      incoming: { id, name: 'Chat', createdAt: 1, updatedAt: 20, deletedAt: 5, purgedAt: 20 },
      local: { id, name: 'Chat', createdAt: 1, updatedAt: 18, deletedAt: 5, purgedAt: 18 },
    });
    await expect(project()).resolves.toEqual([id]);
    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toStrictEqual({
      id,
      name: 'Chat',
      createdAt: 1,
      updatedAt: 20,
      deletedAt: 5,
      purgedAt: 18,
    });
    await expect(project()).resolves.toEqual([]);
    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toHaveProperty('purgedAt', 18);
  });

  /*
   * OQ2: a permanent delete removes the chat's bytes. The record carrying
   * `purgedAt` is the tombstone and the only entry that survives; an arriving
   * purge removes this device's logs and attachments, and a later projection
   * of a head that still carries them never writes them back.
   */
  const recordHead = async (
    record: Record<string, unknown>,
    extra: ReadonlyArray<readonly [string, string | Uint8Array<ArrayBuffer>]> = [],
  ): Promise<RevisionId> => {
    const written = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['chat.json', JSON.stringify(record)], ...extra]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Purge record' },
    });
    return revisionId(written.commitId);
  };

  const chatEntries = async (target: FileSystemProvider, id: ChatId): Promise<readonly string[]> => {
    const list = async (path: string): Promise<string[]> => {
      try {
        const names = await target.readdir(`${chatRecordsPath(id)}${path}`);
        const nested = await Promise.all(
          names.map(async (name) => {
            const stat = await target.stat(`${chatRecordsPath(id)}${path}/${name}`);
            return stat.type === 'dir' ? list(`${path}/${name}`) : [`${path}/${name}`.slice(1)];
          }),
        );
        return nested.flat();
      } catch {
        return [];
      }
    };
    const entries = await list('');
    return entries.toSorted();
  };

  it.runIf(enabled)('removes this device’s logs and attachments when a purged record arrives', async () => {
    const id = exampleChatId(`purge_arrives_${_engine}`);
    const target = await createMemoryProvider();
    await writeChatFiles(
      target,
      {
        'chat.json': JSON.stringify({
          id,
          name: 'Chat',
          createdAt: 1,
          updatedAt: 10,
          deletedAt: 5,
        }),
        'events.jsonl': 'B0\n',
        [chatSegmentPath(exampleRecordDeviceId('device-c'))]: 'C0\n',
        'events.jsonl.lock': '1\n',
      },
      id,
    );
    await target.writeFile(`${chatRecordsPath(id)}/${imagePath}`, imageBytes);
    const head = await recordHead(
      {
        id,
        name: 'Chat',
        createdAt: 1,
        updatedAt: 20,
        deletedAt: 5,
        purgedAt: 20,
      },
      [
        [chatSegmentPath(exampleRecordDeviceId('device-a')), 'A0\n'],
        [documentPath, documentBytes],
      ],
    );

    await expect(
      projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-b'),
        refs: [{ name: chatRefName(id), head }],
      }),
    ).resolves.toEqual([id]);

    expect(await chatEntries(target, id)).toEqual(['chat.json']);
    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toHaveProperty('purgedAt', 20);
  });

  it.runIf(enabled)(
    'never writes a purged chat’s logs or attachments back from a head that still has them',
    async () => {
      const id = exampleChatId(`purge_stays_${_engine}`);
      const target = await createMemoryProvider();
      await writeChatFiles(
        target,
        {
          'chat.json': JSON.stringify({
            id,
            name: 'Chat',
            createdAt: 1,
            updatedAt: 20,
            deletedAt: 5,
            purgedAt: 20,
          }),
        },
        id,
      );
      /* Another device's head from before it heard of the purge: a live record, its segment and an attachment. */
      const stale = await recordHead({ id, name: 'Chat', createdAt: 1, updatedAt: 30, deletedAt: 5 }, [
        [chatSegmentPath(exampleRecordDeviceId('device-a')), 'A0\nA1\n'],
        [imagePath, imageBytes],
      ]);

      await projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-b'),
        refs: [{ name: chatRefName(id), head: stale }],
      });

      expect(await chatEntries(target, id)).toEqual(['chat.json']);
      expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toHaveProperty('purgedAt', 20);
    },
  );

  it.runIf(enabled)('lets a purge win over a record conflict on another field', async () => {
    const id = exampleChatId(`purge_conflict_${_engine}`);
    const { target, project } = await twoSidedRecord(id, {
      base: { id, name: 'Chat', updatedAt: 10, deletedAt: 5 },
      incoming: {
        id,
        name: 'Remote name',
        updatedAt: 20,
        deletedAt: 5,
        purgedAt: 20,
      },
      local: { id, name: 'Local name', updatedAt: 12, deletedAt: 5 },
    });

    await expect(project()).resolves.toEqual([id]);

    expect(await chatEntries(target, id)).toEqual(['chat.json']);
    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toMatchObject({
      name: 'Remote name',
      purgedAt: 20,
    });
  });

  it.runIf(enabled)('records a purged chat as its record alone, whatever the base tree carried', async () => {
    const id = exampleChatId(`purge_records_${_engine}`);
    const purged = {
      id,
      name: 'Chat',
      createdAt: 1,
      updatedAt: 20,
      deletedAt: 5,
      purgedAt: 20,
    };
    const base = await recordHead({ id, name: 'Chat', createdAt: 1, updatedAt: 10, deletedAt: 5 }, [
      [chatSegmentPath(exampleRecordDeviceId('device-a')), 'A0\n'],
      [imagePath, imageBytes],
    ]);
    /* A leftover this device's purge could not remove yet (a writer held it). */
    await writeChatFiles(harness.checkout, { 'chat.json': JSON.stringify(purged), 'events.jsonl': 'B0\n' }, id);
    await harness.checkout.writeFile(`${chatRecordsPath(id)}/${documentPath}`, documentBytes);

    const replayed = await replayChatSegment({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: base,
    });

    expect(replayed.status).toBe('updated');
    const tree = await harness.port.readTree(replayed.head!);
    expect(tree?.entries().map((entry) => entry.path)).toEqual(['chat.json']);
    expect(JSON.parse(decoder.decode(tree?.get('chat.json')))).toStrictEqual(purged);
    expect(await chatEntries(harness.checkout, id)).toEqual(['chat.json']);
  });

  it.runIf(enabled)('keeps a fetched purge when this device replays a live record onto it', async () => {
    const id = exampleChatId(`purge_onto_${_engine}`);
    const purged = {
      id,
      name: 'Chat',
      createdAt: 1,
      updatedAt: 20,
      deletedAt: 5,
      purgedAt: 20,
    };
    const base = await recordHead(purged);
    await writeChatFiles(
      harness.checkout,
      {
        'chat.json': JSON.stringify({
          id,
          name: 'Chat',
          createdAt: 1,
          updatedAt: 30,
          deletedAt: 5,
        }),
        'events.jsonl': 'B1\n',
      },
      id,
    );

    const replayed = await replayChatSegment({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: base,
    });

    const tree = await harness.port.readTree(replayed.head!);
    expect(tree?.entries().map((entry) => entry.path)).toEqual(['chat.json']);
    expect(JSON.parse(decoder.decode(tree?.get('chat.json')))).toHaveProperty('purgedAt', 20);
  });

  it.runIf(enabled)('merges timestamps both devices moved and writes the other device’s log (CH1 a)', async () => {
    const id = exampleChatId(`timestamps_${_engine}`);
    const { target, project } = await twoSidedRecord(id, {
      base: { id, name: 'Chat', createdAt: 1, updatedAt: 10, recencyAt: 10 },
      incoming: { id, name: 'Chat', createdAt: 1, updatedAt: 20, recencyAt: 15 },
      local: { id, name: 'Chat', createdAt: 1, updatedAt: 12, recencyAt: 18 },
    });

    await expect(project()).resolves.toEqual([id]);

    expect(await readChatFile(target, 'events/device-a.jsonl', id)).toBe('{"leaderEpoch":"a","sequence":0}\n');
    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toStrictEqual({
      id,
      name: 'Chat',
      createdAt: 1,
      updatedAt: 20,
      recencyAt: 18,
    });
  });

  it.runIf(enabled)(
    'writes the other device’s log even when both renamed the chat, and reports the rename (CH1 b)',
    async () => {
      const id = exampleChatId(`renamed_${_engine}`);
      const { target, project } = await twoSidedRecord(id, {
        base: { id, name: 'Chat', updatedAt: 10 },
        incoming: { id, name: 'Remote name', updatedAt: 20 },
        local: { id, name: 'Local name', updatedAt: 12 },
      });

      await expect(project()).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });

      expect(await readChatFile(target, 'events/device-a.jsonl', id)).toBe('{"leaderEpoch":"a","sequence":0}\n');
      expect(await readChatFile(target, 'chat.json', id)).toBe(
        JSON.stringify({ id, name: 'Local name', updatedAt: 12 }),
      );
    },
  );

  /* RV-W7 #3: `checkoutId` and `error` are this device's alone. */
  it.runIf(enabled)('keeps this device’s checkoutId when only the other side changed it', async () => {
    const id = exampleChatId(`checkout_${_engine}`);
    const { target, project } = await twoSidedRecord(id, {
      base: { id, name: 'Chat', checkoutId: 'mine' },
      incoming: { id, name: 'Chat', checkoutId: 'theirs', error: 'their failure' },
      local: { id, name: 'Chat', checkoutId: 'mine' },
    });

    await project();

    expect(JSON.parse((await readChatFile(target, 'chat.json', id)) ?? '{}')).toStrictEqual({
      id,
      name: 'Chat',
      checkoutId: 'mine',
    });
  });

  it.runIf(enabled)('never records checkoutId or error into the chat ref', async () => {
    const id = exampleChatId(`untravelled_${_engine}`);
    await writeChatFiles(
      harness.checkout,
      { 'chat.json': JSON.stringify({ id, name: 'Chat', checkoutId: 'mine', error: 'failed here' }) },
      id,
    );

    const written = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });

    const tree = await harness.port.readTree(written.head!);
    expect(JSON.parse(decoder.decode(tree?.get('chat.json')))).toStrictEqual({ id, name: 'Chat' });
  });

  /* RV-W7 #4: whichever device merges, the record it writes is the same bytes. */
  it.runIf(enabled)('writes the same merged record whichever device merges', async () => {
    const base = { id: 'x', name: 'Chat', createdAt: 1, updatedAt: 10, recencyAt: 10, activeKernel: { b: 1, a: 2 } };
    const a = { ...base, updatedAt: 20, recencyAt: 12, activeKernel: { a: 2, b: 1 }, zeta: true };
    const b = { ...base, updatedAt: 15, recencyAt: 18, pinned: true };
    const merged = async (id: ChatId, local: Record<string, unknown>, incoming: Record<string, unknown>) => {
      const { target, project } = await twoSidedRecord(id, {
        base: { ...base, id },
        incoming: { ...incoming, id },
        local: { ...local, id },
      });
      await project();
      return readChatFile(target, 'chat.json', id);
    };

    const ab = await merged(exampleChatId(`symmetric_${_engine}`), a, b);
    const ba = await merged(exampleChatId(`symmetric_${_engine}`), b, a);

    expect(ab).toBeDefined();
    expect(ab).toBe(ba);
    expect(JSON.parse(ab ?? '{}')).toMatchObject({ updatedAt: 20, recencyAt: 18, zeta: true, pinned: true });
  });

  /* EQ10 ruling: a chat continued across a sign-in holds the same lines under
   * both forms' segments — accepted, since the person continued the same chat. */
  it.runIf(enabled)('keeps the earlier form’s segment beside the new one after a sign-in', async () => {
    const id = exampleChatId(`signin_${_engine}`);
    await writeChatFiles(harness.checkout, { 'chat.json': '{"name":"Chat"}', 'events.jsonl': 'A0\n' }, id);
    const signedOut = {
      port: harness.port,
      filesystem: harness.checkout,
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    };
    await writeChatRef({ ...signedOut, deviceId: exampleRecordDeviceId('form-pseudonym') });
    await writeChatFiles(harness.checkout, { 'events.jsonl': 'A0\nA1\n' }, id);

    const signedIn = await writeChatRef({
      ...signedOut,
      deviceId: exampleRecordDeviceId('form-account'),
      ownDevices: new Set([exampleRecordDeviceId('form-pseudonym'), exampleRecordDeviceId('form-account')]),
    });

    const tree = await harness.port.readTree(signedIn.head!);
    expect(decoder.decode(tree?.get(chatSegmentPath(exampleRecordDeviceId('form-pseudonym'))))).toBe('A0\n');
    expect(decoder.decode(tree?.get(chatSegmentPath(exampleRecordDeviceId('form-account'))))).toBe('A0\nA1\n');
  });

  it.runIf(enabled)('keeps a local metadata edit when the fetch brings back this device’s own ref (D40)', async () => {
    const id = exampleChatId(`echo_${_engine}`);
    await writeChatFiles(harness.checkout, { 'chat.json': '{"name":"Pushed"}' }, id);
    const pushed = await writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });
    /* A first chat ref has no parent, so the incoming commit names no base of its own. */
    await harness.checkout.writeFile(`${chatRecordsPath(id)}/chat.json`, '{"name":"Renamed here"}');

    await projectChats({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      refs: [{ name: `refs/remotes/tau/tau/chats/${id}`, head: pushed.head! }],
    });

    expect(await readChatFile(harness.checkout, 'chat.json', id)).toBe('{"name":"Renamed here"}');
  });

  it.runIf(enabled)('never projects this device back over its own segment', async () => {
    const head = await recordChatOne();
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(chatId)}/events.jsonl`, 'live and growing\n');

    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-a'),
      refs: [{ name: chatRefName(chatId), head }],
    });

    expect(await readChatFile(target, 'events.jsonl')).toBe('live and growing\n');
    expect(await readChatFile(target, chatSegmentPath(exampleRecordDeviceId('device-a')))).toBeUndefined();
  });

  /* EQ10(a): a sign-in changes which record device names this host's segment;
   * the segment it wrote under the earlier form is still its own. */
  it.runIf(enabled)('never projects a segment this host wrote under another actor form', async () => {
    const head = await recordChatOne();
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(chatId)}/events.jsonl`, 'live and growing\n');

    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-a-signed'),
      ownDevices: new Set([exampleRecordDeviceId('device-a'), exampleRecordDeviceId('device-a-signed')]),
      refs: [{ name: chatRefName(chatId), head }],
    });

    expect(await readChatFile(target, chatSegmentPath(exampleRecordDeviceId('device-a')))).toBeUndefined();
  });

  it.runIf(enabled)('rejects a malformed chat tree before changing any local record', async () => {
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(exampleChatId('malformed'))}/chat.json`, '{"name":"local"}');
    await target.writeFile(`${chatRecordsPath(exampleChatId('malformed'))}/events.jsonl`, 'local live log\n');
    const malicious = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        ['chat.json', '{"name":"remote"}'],
        ['events.jsonl', 'remote live log\n'],
        ['events/device-a.jsonl', 'remote segment\n'],
      ]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Malformed chat' },
    });

    await expect(
      projectChats({
        port: harness.port,
        filesystem: target,
        deviceId: exampleRecordDeviceId('device-b'),
        refs: [{ name: chatRefName(exampleChatId('malformed')), head: revisionId(malicious.commitId) }],
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    expect(await readChatFile(target, 'chat.json', exampleChatId('malformed'))).toBe('{"name":"local"}');
    expect(await readChatFile(target, 'events.jsonl', exampleChatId('malformed'))).toBe('local live log\n');
    expect(
      await readChatFile(target, chatSegmentPath(exampleRecordDeviceId('device-a')), exampleChatId('malformed')),
    ).toBeUndefined();
  });

  /* One entry family was widened, not the tree: an attachment is admitted only
   * when it is content-addressed under `attachments/`, and everything else is
   * still refused before a byte is written (Finding 11). */
  it.runIf(enabled)('admits content-addressed attachments and refuses every other sibling', async () => {
    const id = exampleChatId(`attachments_${_engine}`);
    const carried = await harness.port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        ['chat.json', '{"name":"with attachments"}'],
        ['events/device-a.jsonl', 'A0\n'],
        [imagePath, imageBytes],
        [documentPath, documentBytes],
      ]),
      provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
      summary: { generated: 'Chat with attachments' },
    });
    const target = await createMemoryProvider();
    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-b'),
      refs: [{ name: chatRefName(id), head: revisionId(carried.commitId) }],
    });
    expect(await readChatBytes(target, imagePath, id)).toEqual(imageBytes);
    expect(await readChatBytes(target, documentPath, id)).toEqual(documentBytes);

    /**
     * Offer one tree carrying `path` beside the record, and require a refusal.
     *
     * @param path - The sibling the closed tree must not admit.
     */
    const refusesSibling = async (path: string): Promise<void> => {
      const written = await harness.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          ['chat.json', '{"name":"remote"}'],
          [path, imageBytes],
        ]),
        provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
        summary: { generated: `Chat carrying ${path}` },
      });
      await expect(
        projectChats({
          port: harness.port,
          filesystem: await createMemoryProvider(),
          deviceId: exampleRecordDeviceId('device-b'),
          refs: [{ name: chatRefName(exampleChatId(`${id}_refused`)), head: revisionId(written.commitId) }],
        }),
        `expected ${path} to be refused`,
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
    };

    for (const path of [
      /* 63 hex digits: a name no content-addressed write produces. */
      `attachments/${imageHash.slice(1)}.jpg`,
      /* Outside the five stored media types (D12). */
      `attachments/${imageHash}.exe`,
      /* Upper-case hex: the store writes lower-case, so two spellings of one
       * blob would be two entries for one object. */
      `attachments/${imageHash.toUpperCase()}.jpg`,
      /* No sub-directories: the family is one flat level. */
      `attachments/nested/${imageHash}.jpg`,
      'attachments/notes.txt',
      'notes.txt',
    ]) {
      /* One at a time: each is a `git fast-import` against one repository on
       * the native leg, and six at once contend on its object store. */
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await refusesSibling(path);
    }
  });

  it.runIf(enabled)(
    'keeps newer projected segments and local metadata when recording from a stale parent',
    async () => {
      const staleChat = exampleChatId(`stale_${_engine}`);
      const old = await harness.port.writeRevision({
        parents: [],
        tree: new ImmutableRevisionTree([
          ['chat.json', '{"name":"old"}'],
          ['events/other.jsonl', 'old remote segment\n'],
        ]),
        provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
        summary: { generated: 'Old chat' },
      });
      const oldHead = revisionId(old.commitId);
      await harness.port.updateRef({ name: chatRefName(staleChat), expectedHead: undefined, head: oldHead });
      await writeChatFiles(
        harness.checkout,
        {
          'chat.json': '{"name":"local edit"}',
          'events.jsonl': 'mine\n',
          'events/other.jsonl': 'old remote segment\nnew remote event\n',
        },
        staleChat,
      );

      const written = await writeChatRef({
        port: harness.port,
        filesystem: harness.checkout,
        deviceId: exampleRecordDeviceId('mine'),
        chatId: staleChat,
        syncChats: true,
        ...recordedBy(actorId),
        now,
      });
      expect(written.status).toBe('updated');
      expect(await readChatFile(harness.checkout, 'events/other.jsonl', staleChat)).toBe(
        'old remote segment\nnew remote event\n',
      );
      const union = await harness.port.readTree(written.head!);
      expect(decoder.decode(union?.get('events/other.jsonl'))).toBe('old remote segment\nnew remote event\n');
      expect(decoder.decode(union?.get('chat.json'))).toBe('{"name":"local edit"}');

      const projected = await createMemoryProvider();
      await projected.writeFile(`${chatRecordsPath(staleChat)}/chat.json`, '{"name":"pending local edit"}');
      /* The third device shares this store, so its own chat ref is put back at
       * what it last recorded; the ref `mine` just wrote is not its own (D40). */
      await harness.port.updateRef({ name: chatRefName(staleChat), expectedHead: written.head!, head: oldHead });
      await expect(
        projectChats({
          port: harness.port,
          filesystem: projected,
          deviceId: exampleRecordDeviceId('third'),
          refs: [{ name: chatRefName(staleChat), head: written.head! }],
        }),
      ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
      expect(await readChatFile(projected, 'chat.json', staleChat)).toBe('{"name":"pending local edit"}');
    },
  );

  it.runIf(enabled)("replays a second device's segment onto a head it did not write, losing no record", async () => {
    const remoteHead = await recordChatOne();

    /* Device B's world: a projected copy of A's tree plus its own log. Its
     * replay parents on the head it fetched, and the union needs no merge
     * because the only path both devices claim is `chat.json`. */
    const target = await createMemoryProvider();
    await projectChats({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-b'),
      refs: [{ name: chatRefName(chatId), head: remoteHead }],
    });
    await target.writeFile(`${chatRecordsPath(chatId)}/events.jsonl`, '{"leaderEpoch":"e2","sequence":0}\n');

    const replayed = await replayChatSegment({
      port: harness.port,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: remoteHead,
    });
    expect(replayed.status).toBe('updated');

    const union = await harness.port.readTree(replayed.head!);
    expect(union?.entries().map((entry) => entry.path)).toEqual([
      'chat.json',
      chatSegmentPath(exampleRecordDeviceId('device-a')),
      chatSegmentPath(exampleRecordDeviceId('device-b')),
    ]);
    expect(decoder.decode(union?.get(chatSegmentPath(exampleRecordDeviceId('device-a'))))).toBe(
      '{"leaderEpoch":"e1","sequence":0}\n{"s":1}\n',
    );
    expect(decoder.decode(union?.get(chatSegmentPath(exampleRecordDeviceId('device-b'))))).toBe(
      '{"leaderEpoch":"e2","sequence":0}\n',
    );
  });

  /* The CAS this effect makes is the *same-host* guard: one store, one local
   * ref, two writers. The cross-device race is a push rejection and is proved
   * over a real remote below. */
  it.runIf(enabled)('reports a conflict when the local ref moves underneath the write', async () => {
    const before = await recordChatOne();
    const target = await createMemoryProvider();
    await target.writeFile(`${chatRecordsPath(chatId)}/events.jsonl`, 'a slow writer\n');

    /* Another writer lands between this one's `readRef` and its `updateRef`,
     * which is exactly what the lease exists to catch. */
    let interleaved = false;
    const racing: RevisionPort = {
      ...harness.port,
      writeRevision: async (revisionInput) => {
        if (!interleaved) {
          interleaved = true;
          await writeChatFiles(harness.checkout, {
            'events.jsonl': '{"leaderEpoch":"e1","sequence":0}\n{"s":1}\nthe other writer won\n',
          });
          await write('device-a');
        }
        return harness.port.writeRevision(revisionInput);
      },
    };

    const raced = await replayChatSegment({
      port: racing,
      filesystem: target,
      deviceId: exampleRecordDeviceId('device-c'),
      chatId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: before,
    });
    expect(raced.status).toBe('conflicted');
    expect(raced.expectedLocalHead).toBe(before);
    expect(raced.head).toBe(await harness.port.readRef(chatRefName(chatId)));
  });
});

describe.runIf(gitToolchainOnPath)('two devices, two stores, one remote', () => {
  const sharedChatId = exampleChatId('chat_two_devices');
  let root: string;
  let remote: Awaited<ReturnType<typeof startGitHttpBackend>>;
  let deviceA: Harness;
  let deviceB: Harness;

  const device = async (name: string): Promise<Harness> => {
    const repositoryPath = join(root, name);
    await mkdir(repositoryPath, { recursive: true });
    const port = createNativeGitRevisionPort({ repositoryPath });
    await port.init({ author: { name: 'Tau', email: 'tau@example.com' } });
    await port.setRemote({ name: 'origin', url: remote.url });
    return {
      port,
      checkout: await createMemoryProvider(),
      dispose: async () => {
        await Promise.resolve();
      },
    };
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'tau-chat-two-devices-'));
    remote = await startGitHttpBackend({ root, name: 'chats' });
    deviceA = await device('device-a-store');
    deviceB = await device('device-b-store');
  }, 120_000);

  afterAll(async () => {
    await remote.close();
    await rm(root, { force: true, recursive: true });
  });

  const writeOn = async (harness: Harness, deviceId: string, id = sharedChatId): ReturnType<typeof writeChatRef> =>
    writeChatRef({
      port: harness.port,
      filesystem: harness.checkout,
      deviceId: exampleRecordDeviceId(deviceId),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
    });

  const fetchChat = async (harness: Harness, id = sharedChatId): Promise<RevisionId> => {
    const fetched = await harness.port.fetch({ remote: 'origin', refs: [chatRefName(id)] });
    const found = fetched.refs.find((reference) => chatIdOfRef(reference.name) === id);
    expect(found).toBeDefined();
    return found!.head;
  };

  /* A chat both devices published, as the first row leaves one: A wrote and pushed, B projected A's head, replayed its
   * own segment onto it and pushed, and A projected B's. A row that needs one makes its own, so no row reads what
   * another row pushed to the shared remote. */
  const publishedByBoth = async (id: ChatId): Promise<void> => {
    await writeChatFiles(
      deviceA.checkout,
      { 'chat.json': JSON.stringify({ id, name: 'A' }), 'events.jsonl': 'A0\n' },
      id,
    );
    await writeOn(deviceA, 'device-a', id);
    await deviceA.port.push({ remote: 'origin', refs: [{ name: chatRefName(id) }] });

    const head = await fetchChat(deviceB, id);
    await projectChats({
      port: deviceB.port,
      filesystem: deviceB.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      refs: [{ name: chatRefName(id), head }],
    });
    await writeChatFiles(deviceB.checkout, { 'events.jsonl': 'B0\n' }, id);
    await replayChatSegment({
      port: deviceB.port,
      filesystem: deviceB.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId: id,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: head,
    });
    await deviceB.port.push({ remote: 'origin', refs: [{ name: chatRefName(id), expected: head }] });

    await projectChats({
      port: deviceA.port,
      filesystem: deviceA.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      refs: [{ name: chatRefName(id), head: await fetchChat(deviceA, id) }],
    });
  };

  it('publishes the second device after a fetch, and both ends hold both segments', async () => {
    await writeChatFiles(
      deviceA.checkout,
      { 'chat.json': '{"id":"chat_two_devices","name":"A"}', 'events.jsonl': 'A0\n' },
      sharedChatId,
    );
    const first = await writeOn(deviceA, 'device-a');
    expect(first.status).toBe('updated');
    const pushedA = await deviceA.port.push({ remote: 'origin', refs: [{ name: chatRefName(sharedChatId) }] });
    expect(pushedA.refs[0]?.status).toBe('updated');

    /* Device B has its own chain, written before it ever saw A's. */
    await writeChatFiles(
      deviceB.checkout,
      { 'chat.json': '{"id":"chat_two_devices","name":"B"}', 'events.jsonl': 'B0\n' },
      sharedChatId,
    );
    const localB = await writeOn(deviceB, 'device-b');
    expect(localB.status).toBe('updated');

    /* The race is at the wire, not in B's own store: two orphan chains, so the
     * remote refuses the push and B has to fetch and replay. */
    const refused = await deviceB.port.push({ remote: 'origin', refs: [{ name: chatRefName(sharedChatId) }] });
    expect(refused.refs[0]?.status).toBe('rejected');

    const remoteHead = await fetchChat(deviceB);
    const replayed = await replayChatSegment({
      port: deviceB.port,
      filesystem: deviceB.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId: sharedChatId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: remoteHead,
    });
    /* The lease the ref update makes is B's *local* head, which is B's own
     * commit — not the remote head it is parenting on. */
    expect(replayed.status).toBe('updated');
    expect(replayed.expectedLocalHead).toBe(localB.head);
    const replayedRecord = await deviceB.port.readRevision(replayed.head!);
    expect(replayedRecord?.parents).toEqual([remoteHead]);
    expect(await deviceB.port.readRef(chatRefName(sharedChatId))).toBe(replayed.head);

    /* Recording never projects remote bytes: B's published union carries A's
     * segment from the fetched base, while only the fetch projection owner may
     * write that segment into B's checkout. */
    const union = await deviceB.port.readTree(replayed.head!);
    expect(union?.entries().map((entry) => entry.path)).toEqual([
      'chat.json',
      chatSegmentPath(exampleRecordDeviceId('device-a')),
      chatSegmentPath(exampleRecordDeviceId('device-b')),
    ]);
    expect(
      await readChatFile(deviceB.checkout, chatSegmentPath(exampleRecordDeviceId('device-a')), sharedChatId),
    ).toBeUndefined();
    expect(await readChatFile(deviceB.checkout, 'events.jsonl', sharedChatId)).toBe('B0\n');

    /* P18: the push lease is the head B last fetched, never what the local
     * write expected. */
    const pushedB = await deviceB.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(sharedChatId), expected: remoteHead }],
    });
    expect(pushedB.refs[0]?.status).toBe('updated');

    await projectChats({
      port: deviceA.port,
      filesystem: deviceA.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      refs: [{ name: chatRefName(sharedChatId), head: await fetchChat(deviceA) }],
    });
    expect(await readChatFile(deviceA.checkout, chatSegmentPath(exampleRecordDeviceId('device-b')), sharedChatId)).toBe(
      'B0\n',
    );
    expect(await readChatFile(deviceA.checkout, 'events.jsonl', sharedChatId)).toBe('A0\n');
  }, 180_000);

  /*
   * W13c chat-ref C (a): the fetch writes only the remote-tracking ref, so a
   * device that received a chat and then wrote it built on nothing — a root
   * chain the remote refuses as not a fast-forward. A write builds on the
   * fetched head whenever the local chain does not already hold it.
   */
  it('builds on the fetched head, never a root chain, for a chat this device received', async () => {
    const receivedId = exampleChatId('chat_received');
    const writeReceived = async (harness: Harness, deviceId: string): ReturnType<typeof writeChatRef> =>
      writeChatRef({
        port: harness.port,
        filesystem: harness.checkout,
        deviceId: exampleRecordDeviceId(deviceId),
        chatId: receivedId,
        syncChats: true,
        ...recordedBy(actorId),
        now,
        remote: 'origin',
      });
    const parentsOf = async (
      harness: Harness,
      head: RevisionId | undefined,
    ): Promise<readonly string[] | undefined> => {
      const revision = await harness.port.readRevision(head!);
      return revision?.parents;
    };
    const receive = async (harness: Harness, deviceId: string): Promise<RevisionId> => {
      const fetched = await harness.port.fetch({ remote: 'origin', refs: [chatRefName(receivedId)] });
      await projectChats({
        port: harness.port,
        filesystem: harness.checkout,
        deviceId: exampleRecordDeviceId(deviceId),
        refs: fetched.refs,
      });
      return fetched.refs[0]!.head;
    };

    await writeChatFiles(
      deviceA.checkout,
      { 'chat.json': '{"id":"chat_received"}', 'events.jsonl': 'A0\n' },
      receivedId,
    );
    const fromA = await writeReceived(deviceA, 'device-a');
    await deviceA.port.push({ remote: 'origin', refs: [{ name: chatRefName(receivedId) }] });

    /* B only received it: nothing of B's to add, and B's ref follows the remote. */
    const fetchedByB = await receive(deviceB, 'device-b');
    const received = await writeReceived(deviceB, 'device-b');
    expect(received).toMatchObject({ status: 'upToDate', head: fromA.head });
    expect(await deviceB.port.readRef(chatRefName(receivedId))).toBe(fetchedByB);

    /* B continues the chat: its segment parents on A's head, so the push fast-forwards. */
    await writeChatFiles(deviceB.checkout, { 'events.jsonl': 'B0\n' }, receivedId);
    const continued = await writeReceived(deviceB, 'device-b');
    expect(continued.status).toBe('updated');
    expect(await parentsOf(deviceB, continued.head)).toEqual([fromA.head]);
    const pushedB = await deviceB.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(receivedId), expected: fromA.head }],
    });
    expect(pushedB.refs[0]?.status).toBe('updated');

    /* A's chain is behind the remote now: A's next write builds on B's head, not its own. */
    await receive(deviceA, 'device-a');
    await writeChatFiles(deviceA.checkout, { 'events.jsonl': 'A0\nA1\n' }, receivedId);
    const answered = await writeReceived(deviceA, 'device-a');
    expect(await parentsOf(deviceA, answered.head)).toEqual([continued.head]);
    const pushedA = await deviceA.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(receivedId), expected: continued.head }],
    });
    expect(pushedA.refs[0]?.status).toBe('updated');
    const union = await deviceA.port.readTree(answered.head!);
    expect(decoder.decode(union?.get(chatSegmentPath(exampleRecordDeviceId('device-a'))))).toBe('A0\nA1\n');
    expect(decoder.decode(union?.get(chatSegmentPath(exampleRecordDeviceId('device-b'))))).toBe('B0\n');

    /* A chain that already holds the fetched head stays its own (a native push moves no tracking ref). */
    await writeChatFiles(deviceA.checkout, { 'events.jsonl': 'A0\nA1\nA2\n' }, receivedId);
    const ahead = await writeReceived(deviceA, 'device-a');
    expect(await parentsOf(deviceA, ahead.head)).toEqual([answered.head]);
  }, 180_000);

  /* An image and a PDF beside the log: one entry each in the ref's tree, exact
   * bytes, and never re-entered once the device already holds them. */
  it('carries an image and a PDF to the other device as plain blobs, never pointers', async () => {
    const attachedId = exampleChatId('chat_attachments_two_devices');
    await publishedByBoth(attachedId);
    const base = await fetchChat(deviceA, attachedId);
    await deviceA.checkout.writeFile(`${chatRecordsPath(attachedId)}/${imagePath}`, imageBytes);
    await deviceA.checkout.writeFile(`${chatRecordsPath(attachedId)}/${documentPath}`, documentBytes);

    const withAttachments = await replayChatSegment({
      port: deviceA.port,
      filesystem: deviceA.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: attachedId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: base,
    });
    expect(withAttachments.status).toBe('updated');
    const carried = await deviceA.port.readTree(withAttachments.head!);
    expect(carried?.entries().map((entry) => entry.path)).toEqual([
      imagePath,
      documentPath,
      'chat.json',
      chatSegmentPath(exampleRecordDeviceId('device-a')),
      chatSegmentPath(exampleRecordDeviceId('device-b')),
    ]);
    expect(carried?.get(imagePath)).toEqual(imageBytes);
    expect(carried?.get(documentPath)).toEqual(documentBytes);

    /*
     * Raw, not through the port: `readTree` smudges, so it would answer with the
     * real bytes even if the stored blob were a pointer. A chat ref is recorded
     * with `largeObjects: false`, so nothing on this path is ever pointerised
     * and the store has no LFS object directory at all.
     */
    await expect(stat(join(root, 'device-a-store', '.git', 'lfs'))).rejects.toMatchObject({ code: 'ENOENT' });

    /* Written once: the same bytes recorded again are the tree the ref already
     * holds, so content addressing costs one object per blob however many turns
     * reference it. */
    const again = await replayChatSegment({
      port: deviceA.port,
      filesystem: deviceA.checkout,
      deviceId: exampleRecordDeviceId('device-a'),
      chatId: attachedId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: withAttachments.head,
    });
    expect(again.status).toBe('upToDate');
    expect(again.head).toBe(withAttachments.head);

    /*
     * A plain remote carries them. Nothing in the tree is a pointer, so the P20
     * gate has nothing to refuse: attachments reach the other device as ordinary
     * git blobs, which is what "one object each, written once" has to mean for a
     * closed tree that can never carry a `.gitattributes` to smudge against.
     */
    const pushed = await deviceA.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(attachedId), expected: base }],
    });
    expect(pushed.refs[0]?.status).toBe('updated');

    const fetchedB = await fetchChat(deviceB, attachedId);
    const onB = await deviceB.port.readTree(fetchedB);
    expect(onB?.get(imagePath)).toEqual(imageBytes);
    expect(onB?.get(documentPath)).toEqual(documentBytes);
    await expect(stat(join(root, 'device-b-store', '.git', 'lfs'))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 180_000);

  /*
   * OQ2 end to end: device A deletes the chat permanently; device B syncs and
   * its logs and attachments go; B's own late append, its push and A's next
   * fetch never bring any of them back.
   */
  it('removes the chat’s bytes on the other device and keeps them gone', async () => {
    const purgedId = exampleChatId('chat_purged_two_devices');
    const writePurgedOn = async (harness: Harness, deviceId: string): ReturnType<typeof writeChatRef> =>
      writeChatRef({
        port: harness.port,
        filesystem: harness.checkout,
        deviceId: exampleRecordDeviceId(deviceId),
        chatId: purgedId,
        syncChats: true,
        ...recordedBy(actorId),
        now,
        remote: 'origin',
      });
    const receive = async (harness: Harness, deviceId: string): Promise<RevisionId> => {
      const fetched = await harness.port.fetch({
        remote: 'origin',
        refs: [chatRefName(purgedId)],
      });
      await projectChats({
        port: harness.port,
        filesystem: harness.checkout,
        deviceId: exampleRecordDeviceId(deviceId),
        refs: fetched.refs,
      });
      return fetched.refs[0]!.head;
    };
    const entriesOf = async (harness: Harness): Promise<readonly string[]> => {
      const directory = chatRecordsPath(purgedId);
      const names = await harness.checkout.readdir(directory);
      const nested = await Promise.all(
        names.map(async (name) => {
          const entry = await harness.checkout.stat(`${directory}/${name}`);
          if (entry.type !== 'dir') {
            return [name];
          }
          const children = await harness.checkout.readdir(`${directory}/${name}`);
          return children.map((child) => `${name}/${child}`);
        }),
      );
      return nested.flat().toSorted();
    };
    const treePaths = async (
      harness: Harness,
      head: RevisionId | undefined,
    ): Promise<readonly string[] | undefined> => {
      const tree = await harness.port.readTree(head!);
      return tree?.entries().map((entry) => entry.path);
    };
    const record = {
      id: purgedId,
      name: 'Chat',
      createdAt: 1,
      updatedAt: 10,
      deletedAt: 5,
    };

    /* Both devices hold the chat: A's log and image, B's log, each other's segment. */
    await writeChatFiles(deviceA.checkout, { 'chat.json': JSON.stringify(record), 'events.jsonl': 'A0\n' }, purgedId);
    await deviceA.checkout.writeFile(`${chatRecordsPath(purgedId)}/${imagePath}`, imageBytes);
    const fromA = await writePurgedOn(deviceA, 'device-a');
    await deviceA.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(purgedId) }],
    });
    await receive(deviceB, 'device-b');
    await writeChatFiles(deviceB.checkout, { 'events.jsonl': 'B0\n' }, purgedId);
    const fromB = await writePurgedOn(deviceB, 'device-b');
    await deviceB.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(purgedId), expected: fromA.head }],
    });
    await receive(deviceA, 'device-a');
    expect(await entriesOf(deviceB)).toEqual([
      imagePath,
      'chat.json',
      'events.jsonl',
      chatSegmentPath(exampleRecordDeviceId('device-a')),
    ]);

    /* A deletes it permanently: the record keeps `purgedAt` and A's bytes go. */
    const purged = { ...record, updatedAt: 20, purgedAt: 20 };
    await writeChatFiles(deviceA.checkout, { 'chat.json': JSON.stringify(purged) }, purgedId);
    const purgedHeadA = await writePurgedOn(deviceA, 'device-a');
    expect(await treePaths(deviceA, purgedHeadA.head)).toEqual(['chat.json']);
    const pushedPurge = await deviceA.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(purgedId), expected: fromB.head }],
    });
    expect(pushedPurge.refs[0]?.status).toBe('updated');
    expect(await entriesOf(deviceA)).toEqual(['chat.json']);

    /* B appended before it heard: its push is refused, the fetch removes its bytes, the replay ships the record alone. */
    await writeChatFiles(deviceB.checkout, { 'events.jsonl': 'B0\nB1\n' }, purgedId);
    const late = await writePurgedOn(deviceB, 'device-b');
    const refused = await deviceB.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(purgedId), expected: fromB.head }],
    });
    expect(refused.refs[0]?.status).toBe('rejected');
    const remoteHead = await receive(deviceB, 'device-b');
    expect(await entriesOf(deviceB)).toEqual(['chat.json']);
    expect(JSON.parse((await readChatFile(deviceB.checkout, 'chat.json', purgedId)) ?? '{}')).toHaveProperty(
      'purgedAt',
      20,
    );
    const replayed = await replayChatSegment({
      port: deviceB.port,
      filesystem: deviceB.checkout,
      deviceId: exampleRecordDeviceId('device-b'),
      chatId: purgedId,
      syncChats: true,
      ...recordedBy(actorId),
      now,
      onto: remoteHead,
    });
    expect(late.head).not.toBe(replayed.head);
    expect(await treePaths(deviceB, replayed.head)).toEqual(['chat.json']);
    await deviceB.port.push({
      remote: 'origin',
      refs: [{ name: chatRefName(purgedId), expected: remoteHead }],
    });

    /* And they stay gone on both devices after another round. */
    await receive(deviceA, 'device-a');
    await writePurgedOn(deviceA, 'device-a');
    await receive(deviceB, 'device-b');
    expect(await entriesOf(deviceA)).toEqual(['chat.json']);
    expect(await entriesOf(deviceB)).toEqual(['chat.json']);
  }, 180_000);
});

/*
 * L4-F10 (R34): a second device's first open can fetch every chat the project
 * has, and each projection reads up to three trees. The fan-out is bounded, and
 * every chat is still projected.
 */
describe('projectChats fan-out', () => {
  it('projects 20 chats with at most 16 tree reads in flight', async () => {
    const store = await createMemoryProvider();
    const inner = createIsomorphicGitRevisionPort({ filesystem: store });
    await inner.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const ids = Array.from({ length: 20 }, (_, index) => `chat_${String(index)}`);
    const fetched = await Promise.all(
      ids.map(async (id) => {
        const receipt = await inner.writeRevision({
          parents: [],
          tree: new ImmutableRevisionTree([['events/device-a.jsonl', '{"leaderEpoch":"a","sequence":0}\n']]),
          provenance: { source: 'user', ...recordedBy(actorId), createdAt: now },
          summary: { generated: `Chat ${id}` },
        });
        return { name: `refs/remotes/tau/tau/chats/${id}`, head: revisionId(receipt.commitId) };
      }),
    );
    let inFlight = 0;
    let peak = 0;
    const port: RevisionPort = {
      ...inner,
      readTree: async (id) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
          });
          return await inner.readTree(id);
        } finally {
          inFlight -= 1;
        }
      },
    };

    const projected = await projectChats({
      port,
      filesystem: await createMemoryProvider(),
      deviceId: exampleRecordDeviceId('device-b'),
      refs: fetched,
    });

    expect(projected.toSorted()).toEqual(ids.toSorted());
    expect(peak).toBeLessThanOrEqual(16);
  });
});
