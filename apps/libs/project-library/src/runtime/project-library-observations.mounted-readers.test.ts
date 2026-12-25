/**
 * Chat-metadata watches for mounted readers only (project-library fast-path blueprint FW6): a project's own watch is
 * open while something reads its chats, not for every listed project, so the library page's bridge connections fall
 * from one per listed project to one per mounted reader. A reader's list still follows a change another tab makes,
 * and a list read again after its reader left is read from disk, not from the cache the closed watch stopped
 * guarding.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { mock } from 'vitest-mock-extended';
import type { ObservationWatch } from '@taucad/fs-client/observation-service';
import type { WatchEvent } from '@taucad/filesystem';
import { createMetadataObservation, createMetadataReadOwner } from '#runtime/project-library-observations.js';
import type { LibraryObservationHost } from '#runtime/project-library-observations.js';
import type { ProjectListing } from '#runtime/project-library-storage.js';
import type { ProjectLibraryFileManager } from '#types/project-library-io.types.js';
import {
  libraryProfileHomeId,
  libraryProfileWorkspaceId,
  operatorLibraryProfile,
} from '#runtime/project-library.fixture.js';
import { exampleId } from '@taucad/ids/testing';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

const projectA = exampleId(workingCopyIdSchema, 'proj_a');
const projectB = exampleId(workingCopyIdSchema, 'proj_b');

/**
 * The operator profile's 386 directories (84 in Home, 302 in the folder) as 386 listed projects. The profile routes
 * its three duplicated ids to one copy each, which only lowers the count a real listing of it shows.
 */
const profileProjectIds = [
  ...Array.from({ length: operatorLibraryProfile.home }, (_, index) => libraryProfileHomeId(index)),
  ...Array.from({ length: operatorLibraryProfile.workspace }, (_, index) => libraryProfileWorkspaceId(index)),
];

/**
 * A listing of migrated copies, each keyed by its project id, unless `keys` names a copy's own (minted) key: a reader,
 * a route and a watch name the copy by that key (W7).
 */
const listingOf = (projectIds: readonly string[], keys: ReadonlyMap<string, string> = new Map()): ProjectListing =>
  mock<ProjectListing>({
    /* Only the ids matter to the watch; these tests name projects by stand-ins, not parsed project ids. */
    projects: projectIds.map((projectId) => ({
      projectId,
      library: { workingCopyId: keys.get(projectId) ?? projectId, projectId, lastActivityAt: 0 },
    })) as unknown as ProjectListing['projects'],
    conflicts: [],
    recoveries: [],
    workspaceBindingRepairs: [],
  });

const turns = async (count = 30): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each turn lets the observation's reads run.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

/** One project's chat-metadata watch as the record facade opens it: one bridge connection while it is open. */
type RecordWatch = Readonly<{
  path: string;
  emit: (event: WatchEvent) => void;
  close: () => void;
  isOpen: () => boolean;
}>;

/** The chat-metadata observation over a query client, its per-project watches and Home's workspace watch. */
const startObservation = async (
  queryClient: QueryClient,
  options: Readonly<{ registrations?: ReadonlyMap<string, Promise<void>> }> = {},
) => {
  let home: ((event: WatchEvent) => void) | undefined;
  const watches: RecordWatch[] = [];
  const fileManager = mock<ProjectLibraryFileManager>({
    workerChangeChannel: {
      watchReady: (_request, onEvent) => {
        home = onEvent;
        return {
          ready: Promise.resolve(),
          closed: new Promise<never>(() => {
            /* Home's watch stays open. */
          }),
          dispose: () => undefined,
        };
      },
    },
    watchRecordFile: (path: string, listener: (event: WatchEvent) => void): ObservationWatch => {
      const closed = Promise.withResolvers<void>();
      let open = true;
      watches.push({
        path,
        emit: (event) => {
          if (open) {
            listener(event);
          }
        },
        close: () => {
          open = false;
          closed.resolve();
        },
        isOpen: () => open,
      });
      return {
        ready: options.registrations?.get(path) ?? Promise.resolve(),
        closed: closed.promise,
        dispose: () => {
          open = false;
        },
      };
    },
  });
  const readOwner = createMetadataReadOwner({});
  const records = { chatStore: {}, readOwner };
  const health = vi.fn<LibraryObservationHost['publishMetadataHealth']>();
  const host: LibraryObservationHost = {
    queryClient,
    fileManager: () => fileManager,
    records: () => records,
    subscribeBinding: () => () => undefined,
    subscribeInvalidate: () => () => undefined,
    passSettled: async () => undefined,
    publishMetadataHealth: health,
    clearMetadataHealth: () => undefined,
  };
  const actor = createActor(createMetadataObservation(host));
  actor.start();
  stops.push(() => {
    actor.stop();
  });
  await turns();

  /** Mount one reader of a project's chat records, as the chat list does; `reads` counts its reads. */
  const mountReader = (projectId: string, reader: Readonly<{ staleTime?: number; gate?: Promise<void> }> = {}) => {
    const reads = { count: 0 };
    const observer = new QueryObserver(queryClient, {
      queryKey: ['chats', projectId, 'records', 'source', { includeDeleted: false }],
      queryFn: async () =>
        readOwner.read(async () => {
          reads.count += 1;
          await reader.gate;
          return [];
        }, projectId),
      ...(reader.staleTime === undefined ? {} : { staleTime: reader.staleTime }),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    stops.push(unsubscribe);
    return { reads, unmount: unsubscribe };
  };

  return {
    watches,
    health,
    mountReader,
    open: (): string[] => watches.filter((watch) => watch.isOpen()).map((watch) => watch.path),
    emitHome: (event: WatchEvent) => {
      home?.(event);
    },
    readOwner,
    stop: () => {
      actor.stop();
    },
    refresh: (resourceId: WorkingCopyId) => {
      actor.send({ type: 'refreshObservations', resourceId });
    },
  };
};

const chatsOf = (projectId: string): string => `/projects/${projectId}/.tau/chats`;

describe('chat-metadata watches for mounted readers', () => {
  it('should open a watch per mounted reader, not per listed project, on the 386-project profile', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(profileProjectIds));
    const observation = await startObservation(queryClient);

    expect(observation.open()).toEqual([]);

    const [first, second] = profileProjectIds;
    if (first === undefined || second === undefined) {
      throw new Error('The profile lists at least two projects.');
    }
    observation.mountReader(first);
    const secondReader = observation.mountReader(second);
    await turns();

    expect(observation.open().toSorted()).toEqual([chatsOf(first), chatsOf(second)].toSorted());

    secondReader.unmount();
    await turns();

    expect(observation.open()).toEqual([chatsOf(first)]);
  });

  /* W7: a reader, its route and its watch name a copy by its row's key, which a minted row's project id does not spell. */
  it("should hold a minted copy's watch for its reader and hear Home's change under its key", async () => {
    const queryClient = new QueryClient();
    const mintedKeys = new Map([
      ['proj_x', 'wc_x'],
      ['proj_y', 'wc_y'],
    ]);
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y'], mintedKeys));
    const observation = await startObservation(queryClient);
    queryClient.setQueryData(['chats', 'wc_y'], []);
    observation.mountReader('wc_x');
    await turns();

    expect(observation.open()).toEqual([chatsOf('wc_x')]);

    /* A listing of the same copies changes no membership: the reader keeps its watch. */
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y'], mintedKeys));
    observation.emitHome({ type: 'change', path: 'projects/wc_y/.tau/chats/chat_1/chat.json' });
    await turns();

    expect(observation.open()).toEqual([chatsOf('wc_x')]);
    expect(queryClient.getQueryState(['chats', 'wc_y'])?.isInvalidated).toBe(true);
  });

  it("should refresh a mounted reader's list when another tab changes a chat record", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y']));
    const observation = await startObservation(queryClient);
    const reader = observation.mountReader('proj_x');
    await turns();
    const before = reader.reads.count;

    const watch = observation.watches.find((candidate) => candidate.path === chatsOf('proj_x') && candidate.isOpen());
    watch?.emit({ type: 'change', path: '.tau/chats/chat_1/chat.json' });
    await turns();

    expect(watch).toBeDefined();
    expect(reader.reads.count).toBe(before + 1);
  });

  it('should read a list again when its reader mounts after a change no watch heard', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x']));
    const observation = await startObservation(queryClient);
    /* A cache that never goes stale on its own: only an invalidation makes a remount read. */
    const first = observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();
    expect(first.reads.count).toBe(1);

    first.unmount();
    await turns();
    expect(observation.open()).toEqual([]);
    /* Another tab writes now; nothing is watching `proj_x`. */

    const second = observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();

    expect(second.reads.count).toBe(1);
  });

  it("should invalidate only the changed project's chat queries when Home hears a change no reader watches", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf([projectA, projectB]));
    const observation = await startObservation(queryClient);
    queryClient.setQueryData(['chats', projectA], []);
    queryClient.setQueryData(['chats', projectB], []);
    await turns();

    observation.emitHome({ type: 'change', path: `projects/${projectA}/.tau/chats/chat_1/chat.json` });
    await turns();

    expect(queryClient.getQueryState(['chats', projectA])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['chats', projectB])?.isInvalidated).toBe(false);
  });

  it("should recover one reader's closed watch on retry while a sibling's stays open", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf([projectA, projectB]));
    const observation = await startObservation(queryClient);
    observation.mountReader(projectA);
    observation.mountReader(projectB);
    await turns();
    const openWatch = (projectId: string) =>
      observation.watches.find((watch) => watch.path === chatsOf(projectId) && watch.isOpen());
    const siblingWatch = openWatch(projectA);
    const closing = openWatch(projectB);

    closing?.close();
    await turns();
    expect(observation.health).toHaveBeenLastCalledWith(projectB, expect.any(String));
    expect(observation.open()).toEqual([chatsOf(projectA)]);

    observation.refresh(projectB);
    await turns();

    expect(observation.open().toSorted()).toEqual([chatsOf(projectA), chatsOf(projectB)]);
    expect(openWatch(projectB)).not.toBe(closing);
    expect(openWatch(projectA)).toBe(siblingWatch);
    expect(observation.health).toHaveBeenLastCalledWith(projectB, undefined);
  });

  it('should keep a watch for a reader that mounts while a metadata read is still running', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y', 'proj_z']));
    const observation = await startObservation(queryClient);
    /* A reader whose read is slow holds the metadata read open: it settles reads before it invalidates. */
    const gate = Promise.withResolvers<void>();
    observation.mountReader('proj_y', { gate: gate.promise });
    await turns();
    observation.emitHome({ type: 'change', path: 'projects/proj_z/.tau/chats/chat_1/chat.json' });
    await turns();

    const reader = observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();
    expect(observation.open()).toContain(chatsOf('proj_x'));

    for (const watch of observation.watches.filter((candidate) => candidate.path === chatsOf('proj_x'))) {
      watch.emit({ type: 'change', path: '.tau/chats/chat_9/chat.json' });
    }
    await turns();
    gate.resolve();
    await turns();

    expect(reader.reads.count).toBe(2);
    expect(observation.open()).toContain(chatsOf('proj_x'));
  });

  it("should keep a watch for a reader that mounts while the metadata read waits on another project's watch", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y']));
    const slow = Promise.withResolvers<void>();
    const observation = await startObservation(queryClient, {
      registrations: new Map([[chatsOf('proj_y'), slow.promise]]),
    });
    observation.mountReader('proj_y');
    await turns();

    const reader = observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();
    expect(observation.open()).toContain(chatsOf('proj_x'));

    observation.watches
      .find((watch) => watch.path === chatsOf('proj_x') && watch.isOpen())
      ?.emit({ type: 'change', path: '.tau/chats/chat_9/chat.json' });
    await turns();
    slow.resolve();
    await turns();

    expect(reader.reads.count).toBe(2);
    expect(observation.open().toSorted()).toEqual([chatsOf('proj_x'), chatsOf('proj_y')]);
  });

  it('should neither hold reads nor cancel the all-chats read when a reader mounts or leaves', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x']));
    const observation = await startObservation(queryClient);
    const hold = vi.spyOn(observation.readOwner, 'hold');
    const cancel = vi.spyOn(queryClient, 'cancelQueries');

    const reader = observation.mountReader('proj_x');
    await turns();
    reader.unmount();
    await turns();

    expect(hold).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalledWith({ queryKey: ['all-chats'] });
  });

  it("should close a reader's watch when the listing drops its project, and hold one again when it returns", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y']));
    const observation = await startObservation(queryClient);
    const reader = observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();
    expect(observation.open()).toEqual([chatsOf('proj_x')]);

    queryClient.setQueryData(['projects'], listingOf(['proj_y']));
    await turns();
    expect(observation.open()).toEqual([]);

    /* A sibling's slow read holds the next metadata read, so the returning project's list is not read again
     * meanwhile: its watch follows the listing itself. */
    const gate = Promise.withResolvers<void>();
    observation.mountReader('proj_y', { gate: gate.promise });
    await turns();
    observation.emitHome({ type: 'change', path: 'projects/proj_y/.tau/chats/chat_1/chat.json' });
    await turns();
    queryClient.setQueryData(['projects'], listingOf(['proj_x', 'proj_y']));
    await turns();
    expect(observation.open().filter((path) => path === chatsOf('proj_x'))).toHaveLength(1);

    gate.resolve();
    await turns();
    expect(observation.open().filter((path) => path === chatsOf('proj_x'))).toHaveLength(1);
    const before = reader.reads.count;
    observation.watches
      .find((watch) => watch.path === chatsOf('proj_x') && watch.isOpen())
      ?.emit({ type: 'change', path: '.tau/chats/chat_9/chat.json' });
    await turns();

    expect(reader.reads.count).toBe(before + 1);
  });

  it('should hold no watch for a mounted reader of a project the listing does not hold', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_y']));
    const observation = await startObservation(queryClient);
    expect(observation.open()).toEqual([]);

    observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();

    expect(observation.open()).toEqual([]);
  });

  it("should release every reader's watch when the observation stops", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['projects'], listingOf(['proj_x']));
    const observation = await startObservation(queryClient);
    observation.mountReader('proj_x', { staleTime: Number.POSITIVE_INFINITY });
    await turns();
    expect(observation.open()).toEqual([chatsOf('proj_x')]);

    observation.stop();
    await turns();

    expect(observation.open()).toEqual([]);
  });
});
