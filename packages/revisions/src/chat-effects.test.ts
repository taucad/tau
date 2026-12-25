import type { RecordDeviceId } from '@taucad/project-core/record-device-id';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import type { RevisionPort } from '#revision-port.js';
import { createChatEffects } from '#chat-effects.js';
import { chatSegmentPath } from '#chat-ref.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { recordedBy, testIdentity } from '#test/identity.js';
import { exampleChatId, exampleProjectId, exampleRecordDeviceId, exampleHostDeviceId } from '#test/example-ids.js';

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
});

const setup = async () => {
  const filesystem = await createMemoryProvider();
  const base = createIsomorphicGitRevisionPort({
    filesystem,
    checkouts: { projectId: exampleProjectId('push-record-test'), root: async () => filesystem },
  });
  const push = vi.fn<RevisionPort['push']>();
  const port = { ...base, push };
  const effects = createChatEffects({
    port,
    recordsFileSystem: async () => {
      throw new Error('No record filesystem is needed to offer refs.');
    },
    deviceId: undefined,
    identity: testIdentity,
    onChatsProjected: undefined,
    recordDevices: {
      deviceFor: async () => exampleRecordDeviceId('test-device'),
      ownDevices: async () => new Set<RecordDeviceId>(),
    },
    now: () => 0,
  });
  return { push, effects };
};

const name = 'refs/tau/chats/example';
const input = {
  names: [name],
  remote: 'origin',
  repositoryUrl: 'https://github.com/owner/repo.git',
  leases: {},
  offered: new Map<string, string>(),
};

describe('explicit record push refusals', () => {
  it('keeps an all-rejected result terminal instead of requesting per-ref retries', async () => {
    const { push, effects } = await setup();
    push.mockResolvedValue({ refs: [{ name, head: undefined, status: 'rejected', reason: 'fetch first' }] });
    const result = await effects.pushRecordSet({ ...input, retryRejected: false });
    expect(result?.get(name)).toMatchObject({ status: 'rejected', reason: 'fetch first' });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ repositoryUrl: input.repositoryUrl }));
  });

  it('keeps a failed request terminal instead of requesting per-ref retries', async () => {
    const { push, effects } = await setup();
    push.mockRejectedValue(new Error('Connection lost'));
    const result = await effects.pushRecordSet({ ...input, retryRejected: false });
    expect(result?.get(name)).toMatchObject({ status: 'rejected', reason: 'Connection lost' });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('makes a missing ref verdict terminal instead of requesting another push', async () => {
    const { push, effects } = await setup();
    push.mockResolvedValue({ refs: [] });
    const result = await effects.pushRecordSet({ ...input, retryRejected: false });
    expect(result?.get(name)).toMatchObject({
      status: 'rejected',
      reason: 'Couldn’t back up this project’s chats. Tau will try again.',
    });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('preserves the automatic Tau backup per-ref fallback', async () => {
    const { push, effects } = await setup();
    push.mockResolvedValue({ refs: [{ name, head: undefined, status: 'rejected', reason: 'fetch first' }] });
    await expect(effects.pushRecordSet(input)).resolves.toBeUndefined();
  });
});

describe('chat recovery cancellation', () => {
  it('forwards cancellation to recovery fetch and stops before projection or replay', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-chat-abort-'));
    roots.push(root);
    const filesystem = new NodeFsProvider(root);
    const base = createIsomorphicGitRevisionPort({ filesystem });
    const controller = new AbortController();
    const fetch = vi.fn<RevisionPort['fetch']>(async ({ signal }) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return { refs: [] };
    });
    const readRef = vi.fn<RevisionPort['readRef']>();
    const push = vi.fn<RevisionPort['push']>();
    const port = {
      ...base,
      fetch,
      readRef,
      push,
      listRemoteRefs: async () => [{ name, head: revisionId('a'.repeat(40)) }],
    };
    const effects = createChatEffects({
      port,
      recordsFileSystem: async () => filesystem,
      deviceId: () => exampleHostDeviceId('device'),
      identity: testIdentity,
      onChatsProjected: undefined,
      recordDevices: {
        deviceFor: async () => exampleRecordDeviceId('device'),
        ownDevices: async () => new Set([exampleRecordDeviceId('device')]),
      },
      now: () => 0,
    });
    await expect(
      effects.replayRejectedChat({
        chatId: exampleChatId('example'),
        name,
        remote: 'origin',
        signal: controller.signal,
        syncChats: true,
        refusal: 'fetch first',
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(readRef).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('chat projection', () => {
  /* Hosts named their chat segments after themselves before record devices did, and those segments are still on the
   * remotes: this host's own is never projected back over its live log, and another host's is read as before. */
  it("keeps a segment this host named before record devices its own, and reads another host's", async () => {
    /* In memory: a host id is `<host name>:<user>`, and Windows allows no colon in a file name. */
    const unchecked = async (): Promise<never> => {
      throw new Error('Projecting a chat makes no checked write.');
    };
    const filesystem = Object.assign(await createMemoryProvider(), {
      writeFileChecked: unchecked,
      deleteFileChecked: unchecked,
    });
    await filesystem.mkdir('.tau/chats/example', { recursive: true });
    await filesystem.writeFile('.tau/chats/example/events.jsonl', 'live and growing\n');
    const base = createIsomorphicGitRevisionPort({ filesystem });
    const [ours, theirs] = ['workshop.local:ada', 'laptop.local:ada'].map((host) => chatSegmentPath(host));
    const stored = await base.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([
        [ours!, 'written here\n'],
        [theirs!, 'written there\n'],
      ]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: 0 },
      summary: { generated: 'Chat example' },
    });
    const head = revisionId(stored.commitId);
    const tracking = 'refs/remotes/origin/tau/chats/example';
    await base.updateRef({ name: tracking, expectedHead: undefined, head });
    const effects = createChatEffects({
      port: {
        ...base,
        listRemoteRefs: async () => [{ name, head }],
        fetch: async () => ({ refs: [{ name: tracking, head }] }),
        push: async () => ({ refs: [] }),
      },
      recordsFileSystem: async () => filesystem,
      deviceId: () => exampleHostDeviceId('workshop.local:ada'),
      identity: testIdentity,
      onChatsProjected: undefined,
      recordDevices: {
        deviceFor: async () => exampleRecordDeviceId('device'),
        ownDevices: async () => new Set([exampleRecordDeviceId('device')]),
      },
      now: () => 0,
    });

    await effects.replayRejectedChat({
      chatId: exampleChatId('example'),
      name,
      remote: 'origin',
      signal: new AbortController().signal,
      syncChats: true,
      refusal: 'fetch first',
    });

    expect(await filesystem.exists(`.tau/chats/example/${ours!}`)).toBe(false);
    expect(await filesystem.readFile(`.tau/chats/example/${theirs!}`, 'utf8')).toBe('written there\n');
  });
});

describe('chat recording', () => {
  /* A directory is recorded under the name it has, a chat id or the name an earlier build gave its chat; one whose name
   * git cannot carry as a ref stays on disk, unrecorded, with a warning, and every other chat records. */
  it('records a chat an earlier build named, and none whose name git cannot carry as a ref, warning once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-chat-record-'));
    roots.push(root);
    const filesystem = new NodeFsProvider(root);
    await filesystem.mkdir('.tau/chats/chat-1', { recursive: true });
    await filesystem.writeFile('.tau/chats/chat-1/chat.json', '{"name":"Kept"}');
    await filesystem.mkdir('.tau/chats/not a chat', { recursive: true });
    await filesystem.writeFile('.tau/chats/not a chat/chat.json', '{"name":"Set aside"}');
    await filesystem.mkdir('.tau/chats/chat+1', { recursive: true });
    await filesystem.writeFile('.tau/chats/chat+1/chat.json', '{"name":"Older"}');
    const effects = createChatEffects({
      port: createIsomorphicGitRevisionPort({ filesystem }),
      recordsFileSystem: async () => filesystem,
      deviceId: () => exampleHostDeviceId('device'),
      identity: testIdentity,
      onChatsProjected: undefined,
      recordDevices: {
        deviceFor: async () => exampleRecordDeviceId('device'),
        ownDevices: async () => new Set([exampleRecordDeviceId('device')]),
      },
      now: () => 0,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const outcomes = await effects.recordChats(true, 'origin');
      expect(outcomes.map((outcome) => outcome.name).toSorted()).toEqual([
        'refs/tau/chats/chat+1',
        'refs/tau/chats/chat-1',
      ]);
      expect(outcomes.every((outcome) => outcome.status !== 'rejected')).toBe(true);
      expect(warn).toHaveBeenCalledOnce();
      expect(String(warn.mock.calls[0]?.[0])).toContain('.tau/chats/not a chat has a name git cannot carry');
      expect(await filesystem.exists('.tau/chats/not a chat/chat.json')).toBe(true);
      /* Every push debounce records again; the directory it set aside does not warn again. */
      await effects.recordChats(true, 'origin');
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});
