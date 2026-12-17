/**
 * The page's GitHub credential lifecycle (D2, D3, ruling G2).
 *
 * The token a GitHub remote is reached with expires. The page re-mints it
 * before it does, re-mints once when the provider refuses it, and treats the
 * same repository picked again as a re-grant. Each row scripts the revision
 * client's projection and reads the frames and verbs the page sent it.
 */

import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import { githubRepositoryIdSchema } from '@taucad/revisions';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';
import { createActor, setup, types } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { useEffect } from 'react';
import { startSessionRevisionsStandIn } from '#runtime/session-revisions.fixture.js';
import type { fileManagerMachine as realFileManagerMachine } from '#machines/file-manager.machine.js';
import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';
import { Topic } from '@taucad/events';
import type { GitRemoteCredential, RemoteFacet, RevisionStatusProjection, SyncFacet } from '@taucad/revisions';
import { UnloadProvider } from '#hooks/use-flush-on-close.js';
import { githubCredentialRenewDelay } from '@taucad/revisions-ui/hooks/use-revision-status';
import { revisionClientTestApi, useRevisionCommands } from '#hooks/use-revision-status.js';
import type { RevisionClient } from '@taucad/revisions-ui/types/revision-client.types';
import { revisionStatusHarness } from '#hooks/use-revision-status.test-harness.js';
import { GithubRequestError } from '#lib/github-connections.js';
import type * as GithubConnectionsModule from '#lib/github-connections.js';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import type { WorkerRevisionCommand } from '@taucad/revisions-ui/types/revision-worker-protocol';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const githubRepository42 = githubRepositoryIdSchema.parse('42');
const githubRepository99 = githubRepositoryIdSchema.parse('99');

const projectId = routeKeyFixture('alpha');
const connectionId = githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001');
const repositoryUrl = 'https://github.com/o/r.git';

type Token = Readonly<{ accessToken: string; expiresAt: string; generation: number }>;
const githubToken = vi.hoisted(() => vi.fn<(connectionId: string) => Promise<Token>>());
const githubList = vi.hoisted(() =>
  vi.fn(async () => [{ id: connectionId, subject: 7, login: 'octo', generation: 3 }]),
);

vi.mock('#lib/github-connections.js', async (importOriginal) => ({
  ...(await importOriginal<typeof GithubConnectionsModule>()),
  githubConnections: { token: githubToken, list: githubList },
}));

const fileManagerMachine = setup({
  schemas: {
    context: types<{ worker: Worker | undefined }>(),
    events: eventSchemas<{ type: 'worker'; worker: Worker | undefined }>(),
  },
}).createMachine({
  context: { worker: undefined },
  on: { worker: { context: ({ event }) => ({ worker: event.worker }) } },
});
const fileManagerRef = createActor(fileManagerMachine).start();
const worker = mock<Worker>();

vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ routeKey: projectId }) }));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ fileManagerRef }) }));

const basic = (accessToken: string): string => `Basic ${globalThis.btoa(`x-access-token:${accessToken}`)}`;
const expiringIn = (milliseconds: number): string => new Date(Date.now() + milliseconds).toISOString();
const renewWindow = 5 * 60_000;
const eightHours = 8 * 60 * 60_000;

/**
 * A revision client whose projection the row moves, and which records what
 * the page sent it.
 *
 * @returns The client, the projection pump, and what was sent.
 */
const scriptedClient = (): Readonly<{
  client: MockProxy<RevisionClient>;
  show: (remote: Partial<RemoteFacet>, sync?: Partial<SyncFacet>) => void;
  frames: () => GitRemoteCredential[];
  /** Remote commands only; `setActor` is asserted through {@link actors}. */
  sent: () => WorkerRevisionCommand[];
  actors: () => WorkerRevisionCommand[];
}> => {
  const changed = new Topic<void>({ name: 'ScriptedRevisionClient' });
  let projection: RevisionStatusProjection = revisionStatusHarness.status;
  const client = mock<RevisionClient>();
  client.status.mockImplementation(() => projection);
  client.subscribe.mockImplementation((listener) => changed.subscribe(listener));
  /* The identity commands are the real client's, over this scripted connection (audit R6). */
  const identity = revisionClientTestApi.identity(projectId, client);
  client.setUser.mockImplementation(identity.setUser);
  client.setCredential.mockImplementation(identity.setCredential);
  client.close.mockImplementation(identity.release);
  return {
    client,
    show: (remote, sync = {}) => {
      projection = {
        ...projection,
        remote: { ...projection.remote, ...remote },
        sync: { ...projection.sync, ...sync },
      };
      changed.emit();
    },
    frames: () => client.remoteCredential.mock.calls.map(([frame]) => frame),
    sent: () => client.send.mock.calls.map(([command]) => command).filter(({ command }) => command !== 'setActor'),
    actors: () => client.send.mock.calls.map(([command]) => command).filter(({ command }) => command === 'setActor'),
  };
};

let commands: ReturnType<typeof useRevisionCommands> | undefined;

/* A7b: the session's `revisions` child owns the lifecycle; this starts it for as long as the row mounts it. */
function Owner(): React.JSX.Element {
  useEffect(
    () =>
      startSessionRevisionsStandIn({
        projectId,
        fileManagerRef: fileManagerRef as unknown as ActorRefFrom<typeof realFileManagerMachine>,
      }),
    [],
  );
  commands = useRevisionCommands();
  return <div data-testid='owner' />;
}

const unmounts: Array<() => void> = [];

/**
 * Mount the lifecycle owner over a scripted client, bound to a GitHub repository.
 *
 * @returns The scripted client.
 */
const mountBound = (): ReturnType<typeof scriptedClient> => {
  const scripted = scriptedClient();
  revisionClientTestApi.adopt(projectId, worker, scripted.client);
  fileManagerRef.send({ type: 'worker', worker });
  const view = render(
    <UnloadProvider>
      <Owner />
    </UnloadProvider>,
  );
  unmounts.push(view.unmount);
  return scripted;
};

const apiBaseUrl = 'http://localhost:4000';

/**
 * Let every pending promise and every timer due within `milliseconds` run.
 *
 * @param milliseconds - How far to move the fake clock.
 */
const elapse = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

const githubRemote = {
  kind: 'git',
  url: repositoryUrl,
  provider: 'github',
  repositoryId: githubRepository99,
} as const satisfies Partial<RemoteFacet>;

beforeEach(() => {
  revisionStatusHarness.reset();
  githubProjectBinding.set(projectId, { connectionId, repositoryId: 99, repositoryUrl, generation: 3 });
  setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
});

afterEach(() => {
  vi.useRealTimers();
  for (const unmount of unmounts.splice(0)) {
    unmount();
  }
  revisionClientTestApi.reset();
  githubProjectBinding.remove(projectId);
  setRevisionSessionUser(undefined);
  githubToken.mockReset();
  commands = undefined;
});

describe('githubCredentialRenewDelay', () => {
  it('should wait until the renewal window opens', () => {
    const now = Date.parse('2026-09-23T00:00:00Z');

    expect(githubCredentialRenewDelay(new Date(now + eightHours).toISOString(), now)).toBe(eightHours - renewWindow);
  });

  it('should ask again in a minute inside the window, past expiry, or for an unreadable expiry', () => {
    const now = Date.parse('2026-09-23T00:00:00Z');

    expect(githubCredentialRenewDelay(new Date(now + 60_000).toISOString(), now)).toBe(60_000);
    expect(githubCredentialRenewDelay(new Date(now - 60_000).toISOString(), now)).toBe(60_000);
    expect(githubCredentialRenewDelay('not a date', now)).toBe(60_000);
  });

  it('should never hand setTimeout a delay it would fire at once', () => {
    const now = Date.parse('2026-09-23T00:00:00Z');

    expect(githubCredentialRenewDelay('2100-01-01T00:00:00Z', now)).toBe(2_147_483_647);
  });
});

describe('the GitHub credential frame (D2)', () => {
  it('should re-mint the credential before it expires and re-send the frame', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const soon = expiringIn(renewWindow + 50);
    const later = expiringIn(eightHours);
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: soon, generation: 3 })
      .mockResolvedValueOnce({ accessToken: 'second', expiresAt: later, generation: 3 });

    const scripted = mountBound();

    await elapse(50);
    expect(scripted.frames()).toHaveLength(2);
    expect(scripted.frames()).toStrictEqual([
      expect.objectContaining({ repositoryUrl, authorization: basic('first'), expiresAt: soon }),
      expect.objectContaining({ repositoryUrl, authorization: basic('second'), expiresAt: later }),
    ]);
    expect(githubToken).toHaveBeenCalledWith(connectionId, { repositoryId: 99, operation: 'read' });
  });

  it('should keep the held credential when a renewal fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: expiringIn(renewWindow + 50), generation: 3 })
      .mockRejectedValueOnce(new GithubRequestError(503, 'GITHUB_UPSTREAM_UNAVAILABLE'));

    const scripted = mountBound();

    await elapse(50);
    expect(githubToken).toHaveBeenCalledTimes(2);
    await elapse(20);
    expect(scripted.frames()).toStrictEqual([expect.objectContaining({ authorization: basic('first') })]);
  });

  it('should stop renewing once the project closes', async () => {
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(renewWindow + 300), generation: 3 });

    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    for (const unmount of unmounts.splice(0)) {
      unmount();
    }
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 400);
    });

    expect(githubToken).toHaveBeenCalledOnce();
  });
});

describe('a renewal GitHub refuses for good (R-U3)', () => {
  it.each([
    [
      'the connection was removed',
      new GithubRequestError(404, 'GITHUB_CONNECTION_NOT_FOUND'),
      'This GitHub account is no longer connected. Refresh and choose another account.',
    ],
    [
      'the grant must be renewed',
      new GithubRequestError(409, 'GITHUB_RECONNECT_REQUIRED'),
      'Your GitHub connection needs to be renewed. Connect GitHub again.',
    ],
  ])('should say why and stop asking when %s', async (_label, refusal, sentence) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 })
      .mockRejectedValueOnce(refusal);

    const scripted = mountBound();
    await elapse(eightHours - renewWindow);

    expect(githubToken).toHaveBeenCalledTimes(2);
    expect(scripted.frames().at(-1)).toStrictEqual({
      apiBaseUrl,
      origin: 'https://github.com',
      repositoryUrl,
      unavailable: sentence,
    });
    await elapse(10 * 60_000);
    expect(githubToken).toHaveBeenCalledTimes(2);
  });

  it('should treat a connection older than the binding as terminal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 })
      .mockResolvedValueOnce({ accessToken: 'stale', expiresAt: expiringIn(eightHours), generation: 2 });

    const scripted = mountBound();
    await elapse(eightHours - renewWindow);

    expect(scripted.frames().at(-1)).toMatchObject({
      repositoryUrl,
      unavailable: 'Your GitHub connection needs to be renewed. Connect GitHub again.',
    });
    await elapse(10 * 60_000);
    expect(githubToken).toHaveBeenCalledTimes(2);
  });

  it('should keep asking after a rate limit, a server error or a lost network', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 })
      .mockRejectedValueOnce(new GithubRequestError(429, 'GITHUB_RATE_LIMITED'))
      .mockRejectedValueOnce(new GithubRequestError(502, undefined))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ accessToken: 'second', expiresAt: expiringIn(eightHours), generation: 3 });

    const scripted = mountBound();
    await elapse(eightHours - renewWindow + 3 * 60_000);

    expect(githubToken).toHaveBeenCalledTimes(5);
    expect(scripted.frames().map((frame) => frame.authorization)).toStrictEqual([basic('first'), basic('second')]);
  });
});

describe('opening a GitHub-bound project', () => {
  it('should withdraw the credential for its repository when there is no Tau session (R-U2)', async () => {
    setRevisionSessionUser(undefined);

    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    expect(githubToken).not.toHaveBeenCalled();
    expect(scripted.frames()).toStrictEqual([
      { apiBaseUrl, origin: 'https://github.com', repositoryUrl, unavailable: 'Sign in to Tau to back up to GitHub.' },
    ]);
  });

  it('should withdraw the credential for its repository when the project closes (R-U2)', async () => {
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    for (const unmount of unmounts.splice(0)) {
      unmount();
    }

    expect(scripted.frames().at(-1)).toStrictEqual({
      apiBaseUrl,
      origin: 'https://github.com',
      repositoryUrl,
      unavailable: 'Open this project in Tau to back up to GitHub.',
    });
    expect(scripted.client.close).toHaveBeenCalledOnce();
  });

  it('should send a bare frame for a project with no GitHub binding', async () => {
    githubProjectBinding.remove(projectId);
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    for (const unmount of unmounts.splice(0)) {
      unmount();
    }

    expect(scripted.frames()).toStrictEqual([{ apiBaseUrl }, { apiBaseUrl }]);
  });

  it('should retry a mint that failed for a passing reason, then have the refused remote try again (R-U5)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken
      .mockRejectedValueOnce(new GithubRequestError(503, 'GITHUB_UPSTREAM_UNAVAILABLE'))
      .mockResolvedValueOnce({ accessToken: 'late', expiresAt: expiringIn(eightHours), generation: 3 });

    const scripted = mountBound();
    await elapse(0);
    expect(scripted.frames()).toStrictEqual([
      {
        apiBaseUrl,
        origin: 'https://github.com',
        repositoryUrl,
        unavailable: "Tau couldn't reach GitHub. Try again shortly.",
      },
    ]);
    /* The open's first request met the withdrawn credential. */
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });
    scripted.client.send.mockClear();

    await elapse(60_000);

    expect(githubToken).toHaveBeenCalledTimes(2);
    expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('late') });
    expect(scripted.sent()).toStrictEqual([{ command: 'authorizeRemote' }]);
  });
});

describe('recovery from a refused GitHub credential (D2)', () => {
  it('should re-mint once and re-validate a remote that needs reconnecting', async () => {
    githubToken.mockResolvedValue({ accessToken: 'fresh', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    scripted.show({
      ...githubRemote,
      phase: 'reconnectRequired',
      error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
    });

    await vi.waitFor(() => {
      expect(scripted.sent()).toContainEqual({ command: 'authorizeRemote' });
    });
    expect(githubToken).toHaveBeenCalledTimes(2);
    expect(scripted.frames().at(-1)).toMatchObject({ authorization: basic('fresh') });

    /* A revoked grant is refused again: that lands in *Reconnect GitHub*. */
    scripted.show({ ...githubRemote, phase: 'reconnectRequired', error: 'Refused again.' });
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 20);
    });
    expect(githubToken).toHaveBeenCalledTimes(2);

    /* Backed up again, the next refusal gets its own one retry. */
    scripted.show({ ...githubRemote, phase: 'connected', error: undefined }, { state: 'backedUp' });
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' }, { state: 'failed' });
    await vi.waitFor(() => {
      expect(githubToken).toHaveBeenCalledTimes(3);
    });
  });

  it('should retry a push GitHub refused once, with a fresh credential', async () => {
    githubToken.mockResolvedValue({ accessToken: 'fresh', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    scripted.show(
      { ...githubRemote, phase: 'connected' },
      {
        state: 'failed',
        reason: 'unauthorized',
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
      },
    );

    await vi.waitFor(() => {
      expect(scripted.sent()).toContainEqual({ command: 'syncNow' });
    });
    expect(githubToken).toHaveBeenCalledTimes(2);
  });

  it('should say why when the re-mint is refused, and not retry', async () => {
    githubToken
      .mockResolvedValueOnce({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 })
      .mockRejectedValueOnce(new GithubRequestError(409, 'GITHUB_RECONNECT_REQUIRED'));
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toStrictEqual({
        apiBaseUrl: 'http://localhost:4000',
        origin: 'https://github.com',
        repositoryUrl,
        unavailable: 'Your GitHub connection needs to be renewed. Connect GitHub again.',
      });
    });
    expect(scripted.sent()).not.toContainEqual({ command: 'authorizeRemote' });
  });
});

describe('an identity change on the open client (audit R6)', () => {
  it('should keep the connection open when the person signs in, and mint on it', async () => {
    setRevisionSessionUser(undefined);
    githubToken.mockResolvedValue({ accessToken: 'fresh', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    /* The open's first request met the signed-out frame. */
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });
    scripted.client.send.mockClear();
    const taken = Promise.withResolvers<void>();
    scripted.client.sessionChanged.mockReturnValueOnce(taken.promise);

    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });

    await vi.waitFor(() => {
      expect(scripted.client.sessionChanged).toHaveBeenCalledOnce();
    });
    expect(scripted.sent()).toStrictEqual([{ command: 'authorizeRemote' }]);
    expect(scripted.client.close).not.toHaveBeenCalled();
    expect(scripted.client.open).toHaveBeenCalledOnce();
    expect(githubToken).toHaveBeenCalledOnce();

    /* A frame the root projected before it took the change is the last session's: the one retry is kept. */
    scripted.show({ ...githubRemote, phase: 'reconnectRequired', error: 'Still signed out.' });
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 20);
    });
    expect(githubToken).toHaveBeenCalledOnce();
    /* The root takes the change; its refusal of the fresh credential, the first frame after, gets the one retry. */
    taken.resolve();
    await Promise.resolve();
    scripted.show({ ...githubRemote, phase: 'reconnectRequired', error: 'Refused.' });
    await vi.waitFor(() => {
      expect(githubToken).toHaveBeenCalledTimes(2);
    });
    expect(scripted.frames().slice(0, 2)).toStrictEqual([
      { apiBaseUrl, origin: 'https://github.com', repositoryUrl, unavailable: 'Sign in to Tau to back up to GitHub.' },
      expect.objectContaining({ repositoryUrl, authorization: basic('fresh') }),
    ]);
  });

  it('should withdraw the credential on the open connection when the person signs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(renewWindow + 50), generation: 3 });
    const scripted = mountBound();
    await elapse(0);
    expect(scripted.client.open).toHaveBeenCalledOnce();

    setRevisionSessionUser(undefined);
    await elapse(0);

    expect(scripted.client.close).not.toHaveBeenCalled();
    expect(scripted.frames().at(-1)).toStrictEqual({
      apiBaseUrl,
      origin: 'https://github.com',
      repositoryUrl,
      unavailable: 'Sign in to Tau to back up to GitHub.',
    });
    /* The signed-out session's renewal never runs. */
    await elapse(60_000);
    expect(githubToken).toHaveBeenCalledOnce();
  });

  it('should keep the spent retry when the same person is said again', async () => {
    githubToken.mockResolvedValue({ accessToken: 'fresh', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });
    await vi.waitFor(() => {
      expect(scripted.sent()).toContainEqual({ command: 'authorizeRemote' });
    });
    expect(githubToken).toHaveBeenCalledTimes(2);

    /* A session refetch with a new display name is the same person. */
    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada Lovelace' });
    scripted.show({ ...githubRemote, phase: 'reconnectRequired', error: 'Refused again.' });
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 20);
    });

    expect(githubToken).toHaveBeenCalledTimes(2);
    expect(scripted.client.close).not.toHaveBeenCalled();
    expect(scripted.client.open).toHaveBeenCalledOnce();
  });

  it('should withdraw on the open connection for a project with no GitHub binding when the person signs out', async () => {
    githubProjectBinding.remove(projectId);
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    setRevisionSessionUser(undefined);
    await Promise.resolve();

    expect(scripted.frames()).toStrictEqual([{ apiBaseUrl }, { apiBaseUrl }]);
    expect(scripted.client.close).not.toHaveBeenCalled();
  });

  it('should have the root read a Tau Cloud remote afresh on sign-in', async () => {
    githubProjectBinding.remove(projectId);
    setRevisionSessionUser(undefined);
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.show({ kind: 'tau', phase: 'connected' }, { state: 'failed', reason: 'unauthorized' });
    scripted.client.send.mockClear();

    setRevisionSessionUser({ id: testUserId('user-1'), name: 'Ada' });
    await vi.waitFor(() => {
      expect(scripted.client.sessionChanged).toHaveBeenCalledOnce();
    });

    expect(scripted.sent()).toStrictEqual([]);
    expect(scripted.frames()).toStrictEqual([{ apiBaseUrl }]);
    expect(scripted.client.close).not.toHaveBeenCalled();
    expect(scripted.client.open).toHaveBeenCalledOnce();
  });

  it('should withdraw the last person credential before minting for the next one', async () => {
    const second = Promise.withResolvers<Token>();
    githubToken
      .mockResolvedValueOnce({ accessToken: 'ada', expiresAt: expiringIn(eightHours), generation: 3 })
      .mockReturnValueOnce(second.promise);
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    setRevisionSessionUser({ id: testUserId('user-2'), name: 'Grace' });
    await Promise.resolve();

    /* While the next person's mint is out, the root holds no credential of the last one's. */
    expect(scripted.frames()).toStrictEqual([
      expect.objectContaining({ authorization: basic('ada') }),
      { apiBaseUrl, origin: 'https://github.com', repositoryUrl, unavailable: 'Sign in to Tau to back up to GitHub.' },
    ]);
    second.resolve({ accessToken: 'grace', expiresAt: expiringIn(eightHours), generation: 3 });
    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toMatchObject({ authorization: basic('grace') });
    });
    expect(scripted.client.close).not.toHaveBeenCalled();
  });

  it('should have a remote refused just before the root took the change try the new credential', async () => {
    githubToken.mockResolvedValue({ accessToken: 'fresh', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.show({ ...githubRemote, phase: 'connecting' });
    scripted.client.send.mockClear();
    const taken = Promise.withResolvers<void>();
    scripted.client.sessionChanged.mockReturnValueOnce(taken.promise);

    setRevisionSessionUser({ id: testUserId('user-2'), name: 'Grace' });
    await vi.waitFor(() => {
      expect(scripted.client.sessionChanged).toHaveBeenCalledOnce();
    });
    expect(scripted.sent()).toStrictEqual([]);
    /* The last credential's validation is refused after the change was sent, before the root took it. */
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });
    taken.resolve();

    await vi.waitFor(() => {
      expect(scripted.sent()).toStrictEqual([{ command: 'authorizeRemote' }]);
    });
  });

  it('should open only once the newest identity has its frame (D36)', async () => {
    const first = Promise.withResolvers<Token>();
    githubToken.mockReturnValueOnce(first.promise);
    const scripted = mountBound();
    await Promise.resolve();

    /* Signed out while the open's own mint is still out. */
    setRevisionSessionUser(undefined);
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    first.resolve({ accessToken: 'late', expiresAt: expiringIn(eightHours), generation: 3 });
    await Promise.resolve();

    expect(scripted.frames()).toStrictEqual([
      { apiBaseUrl, origin: 'https://github.com', repositoryUrl, unavailable: 'Sign in to Tau to back up to GitHub.' },
    ]);
    expect(scripted.client.remoteCredential.mock.invocationCallOrder[0]).toBeLessThan(
      scripted.client.open.mock.invocationCallOrder[0] ?? 0,
    );
  });
});

describe('connecting a remote', () => {
  it('should re-grant rather than reconnect when the recorded repository is picked again (D3)', async () => {
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.client.send.mockClear();
    scripted.show({ ...githubRemote, phase: 'reconnectRequired' });
    await vi.waitFor(() => {
      expect(scripted.sent()).toContainEqual({ command: 'authorizeRemote' });
    });
    scripted.client.send.mockClear();
    const expiresAt = expiringIn(eightHours);

    await commands?.connectRemote('git', repositoryUrl, {
      authorization: basic('picked'),
      provider: 'github',
      repositoryId: githubRepository99,
      connectionId,
      generation: 3,
      expiresAt,
    });

    expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('picked'), expiresAt });
    expect(scripted.sent()).toStrictEqual([{ command: 'authorizeRemote' }]);
  });

  it('should re-send the link when the recorded repository is picked again with changed access (R-U6)', async () => {
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.show({ ...githubRemote, phase: 'connected', fetchOnly: false }, { state: 'backedUp' });
    scripted.client.send.mockClear();

    await commands?.connectRemote('git', repositoryUrl, {
      authorization: basic('picked'),
      provider: 'github',
      repositoryId: githubRepository99,
      connectionId,
      generation: 3,
      expiresAt: expiringIn(eightHours),
      fetchOnly: true,
    });

    expect(scripted.sent()).toStrictEqual([
      {
        command: 'connectRemote',
        kind: 'git',
        url: repositoryUrl,
        provider: 'github',
        repositoryId: githubRepository99,
        fetchOnly: true,
      },
    ]);
  });

  it('should author the next revisions with the linked account no-reply address (D33)', async () => {
    githubProjectBinding.remove(projectId);
    githubToken.mockResolvedValue({ accessToken: 'first', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    await commands?.connectRemote('git', repositoryUrl, {
      authorization: basic('picked'),
      provider: 'github',
      repositoryId: githubRepository99,
      connectionId,
      generation: 3,
      expiresAt: expiringIn(eightHours),
    });

    /* The forge identity rides beside the person, for the author line alone (D33, I3). */
    const sent = scripted.actors().at(-1);
    expect(sent).toMatchObject({
      command: 'setActor',
      actor: { kind: 'user' },
      commitAuthor: { name: 'octo', email: '7+octo@users.noreply.github.com' },
    });
    expect(JSON.stringify(sent?.command === 'setActor' ? sent.actor : undefined)).not.toContain('noreply.github.com');
  });

  it('should link a github.com address with no App credential as an anonymous read-only remote (G2)', async () => {
    githubProjectBinding.remove(projectId);
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });

    await commands?.connectRemote('git', 'https://github.com/o/public.git');

    expect(scripted.frames().at(-1)).toStrictEqual({
      apiBaseUrl: 'http://localhost:4000',
      origin: 'https://github.com',
    });
    expect(scripted.sent().at(-1)).toStrictEqual({
      command: 'connectRemote',
      kind: 'git',
      url: 'https://github.com/o/public.git',
      fetchOnly: true,
    });
  });
});

describe('replacing a backup with another remote (R2)', () => {
  const pickedUrl = 'https://github.com/o/new.git';
  const picked = {
    authorization: basic('picked'),
    provider: 'github',
    repositoryId: githubRepository42,
    connectionId,
    generation: 3,
    expiresAt: expiringIn(eightHours),
  } as const;
  const refused = (attempt: number): NonNullable<RemoteFacet['refusedReplacement']> => ({
    kind: 'git',
    url: pickedUrl,
    error: 'Repository not found.',
    reason: 'notFound',
    attempt,
  });

  let regionCommands: ReturnType<typeof useRevisionCommands> | undefined;

  /** The surface that sends *Replace backup*: mounted beside the lifecycle owner, and unmountable on its own. */
  function SyncRegion(): React.JSX.Element {
    regionCommands = useRevisionCommands();
    return <div data-testid='sync-region' />;
  }

  /**
   * Open the project backed up to `remote`, with the Sync region mounted.
   *
   * @param remote - The recorded remote.
   * @returns The scripted client and the region's unmount.
   */
  const mountBackedUp = async (
    remote: Partial<RemoteFacet>,
  ): Promise<ReturnType<typeof scriptedClient> & Readonly<{ unmountRegion: () => void }>> => {
    githubToken.mockResolvedValue({ accessToken: 'kept', expiresAt: expiringIn(eightHours), generation: 3 });
    const scripted = mountBound();
    await vi.waitFor(() => {
      expect(scripted.client.open).toHaveBeenCalledOnce();
    });
    scripted.show({ phase: 'connected', ...remote }, { state: 'backedUp' });
    const region = render(<SyncRegion />);
    let mounted = true;
    const unmountRegion = (): void => {
      if (mounted) {
        mounted = false;
        region.unmount();
      }
    };
    unmounts.push(unmountRegion);
    scripted.client.send.mockClear();
    scripted.client.remoteCredential.mockClear();
    return { ...scripted, unmountRegion };
  };

  afterEach(() => {
    regionCommands = undefined;
  });

  it('should leave the previous GitHub binding and credential when the new repository refuses after the Sync region unmounts', async () => {
    const scripted = await mountBackedUp(githubRemote);

    await regionCommands?.connectRemote('git', pickedUrl, picked);
    /* The probe needs the new repository's credential; the binding waits for its answer. */
    expect(scripted.frames()).toStrictEqual([
      expect.objectContaining({ repositoryUrl: pickedUrl, authorization: basic('picked') }),
    ]);
    expect(githubProjectBinding.get(projectId)).toMatchObject({ repositoryId: 99, repositoryUrl });

    scripted.unmountRegion();
    scripted.show({ phase: 'connecting' });
    scripted.show({ ...githubRemote, phase: 'connected', refusedReplacement: refused(1) });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('kept') });
    });
    expect(githubToken).toHaveBeenLastCalledWith(connectionId, { repositoryId: 99, operation: 'read' });
    expect(githubProjectBinding.get(projectId)).toMatchObject({ repositoryId: 99, repositoryUrl, generation: 3 });
    expect(scripted.sent().at(-1)).toStrictEqual({ command: 'syncNow' });
  });

  it('should bind the new repository once it reports connected', async () => {
    const scripted = await mountBackedUp(githubRemote);

    await regionCommands?.connectRemote('git', pickedUrl, picked);
    scripted.unmountRegion();
    scripted.show({ phase: 'connecting' });
    expect(githubProjectBinding.get(projectId)?.repositoryId).toBe(99);

    scripted.show({
      kind: 'git',
      url: pickedUrl,
      provider: 'github',
      repositoryId: githubRepository42,
      phase: 'connected',
    });

    await vi.waitFor(() => {
      expect(githubProjectBinding.get(projectId)).toMatchObject({ repositoryId: 42, repositoryUrl: pickedUrl });
    });
    expect(scripted.frames()).toStrictEqual([expect.objectContaining({ repositoryUrl: pickedUrl })]);
  });

  it('should not answer a replacement with the refusal that was already in view', async () => {
    const scripted = await mountBackedUp({ ...githubRemote, refusedReplacement: refused(1) });

    await regionCommands?.connectRemote('git', pickedUrl, picked);
    /* A projection posted before the worker took the new pick still carries the old refusal. */
    scripted.show({ ...githubRemote, phase: 'connected', refusedReplacement: { ...refused(1) } });
    await new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, 0);
    });
    expect(scripted.frames()).toStrictEqual([expect.objectContaining({ repositoryUrl: pickedUrl })]);

    scripted.show({ ...githubRemote, phase: 'connected', refusedReplacement: refused(2) });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('kept') });
    });
    expect(githubProjectBinding.get(projectId)?.repositoryId).toBe(99);
  });

  it('should keep a Tau Cloud backup unbound and drop the refused repository credential', async () => {
    githubProjectBinding.remove(projectId);
    const tauRemote = { kind: 'tau', url: 'http://localhost:4000/v1/git/alpha.git' } as const;
    const scripted = await mountBackedUp(tauRemote);

    await regionCommands?.connectRemote('git', pickedUrl, picked);
    scripted.unmountRegion();
    scripted.show({ phase: 'connecting' });
    scripted.show({ ...tauRemote, phase: 'connected', refusedReplacement: refused(1) });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toStrictEqual({ apiBaseUrl });
    });
    expect(githubProjectBinding.get(projectId)).toBeUndefined();
  });

  it('should keep the GitHub binding when Tau Cloud refuses to replace it', async () => {
    const scripted = await mountBackedUp(githubRemote);

    await regionCommands?.connectRemote('tau');
    expect(githubProjectBinding.get(projectId)?.repositoryId).toBe(99);
    scripted.unmountRegion();
    scripted.show({ phase: 'connecting' });
    scripted.show({
      ...githubRemote,
      phase: 'connected',
      refusedReplacement: {
        kind: 'tau',
        error: 'Syncing files to the cloud is a paid plan feature.',
        reason: 'notEntitled',
        attempt: 1,
      },
    });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('kept') });
    });
    expect(githubProjectBinding.get(projectId)).toMatchObject({ repositoryId: 99, repositoryUrl });
  });

  it('should hand the kept repository its credential back when the probe is cancelled', async () => {
    const scripted = await mountBackedUp(githubRemote);

    await regionCommands?.connectRemote('git', pickedUrl, picked);
    scripted.show({ phase: 'connecting' });
    scripted.show({ ...githubRemote, phase: 'connected' });

    await vi.waitFor(() => {
      expect(scripted.frames().at(-1)).toMatchObject({ repositoryUrl, authorization: basic('kept') });
    });
    expect(githubProjectBinding.get(projectId)?.repositoryId).toBe(99);
  });
});
