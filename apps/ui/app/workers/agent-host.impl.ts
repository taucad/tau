import { recordChannelDiagnostic } from '#db/channel-diagnostics.js';
/**
 * The resident worker's project host (W6 RH-S8): one per project the tab has open, built from the ports the page
 * provides. Every stream of the project is served by one launcher (`createAgentLauncher`), whose chats are led among
 * the origin's tabs by M2 inside the browser chat store; nothing here elects, forwards or tails.
 */

import { ResourceQueue } from '@taucad/filesystem';
import type { FileSystemProvider, IndexAdmits } from '@taucad/filesystem';
import type { FileSystemBridgeProxy } from '@taucad/fs-bridge';
import { toRpcError } from '@taucad/chat/rpc';
import type { ViewFieldsSet } from '@taucad/chat/rpc';
import { geoSpecDefaultRunBudget } from '@taucad/chat/constants';
import {
  createChatToolRegistry,
  createGatewayWebResearchClient,
  createProviderRpcFileSystem,
  createRuntimeWorkbenchClient,
} from '@taucad/agent-tools/registry';
import { composeView } from '@taucad/filesystem/composed-view';
import type { ComposedView } from '@taucad/filesystem/composed-view';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import { materializeCaptureCamera } from '@taucad/agent-tools/capture';
import {
  createRuntimeAgentClients,
  createRuntimeParameterAgentClient,
  withEntryAdoption,
} from '@taucad/agent-tools/runtime';
import { catalogKernelOfRuntimeKernel } from '@taucad/types/constants';
import { kernelPackageFiles } from '#utils/kernel-package-files.js';
import type { RuntimeAgentClient, RuntimeAgentImageJob } from '@taucad/agent-tools/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { AnyRuntimeDefinition } from '@taucad/runtime/worker';
import { createParameterSetActor } from '@taucad/parameters/set-machine';
import type { ParameterSetActor } from '@taucad/parameters/set-machine';
import { Actor, waitFor } from 'xstate';
import { fromFsLike } from '@taucad/runtime/filesystem';
import { connectComputeStoreChannel } from '@taucad/runtime/host';
import type { FsLike } from '@taucad/runtime/filesystem';
import type { FileStat } from '@taucad/types';
import { randomUuid } from '@taucad/utils/id';
import { assertRootedPath } from '@taucad/utils/path';
import { createDeploymentModeResolver } from '@taucad/utils/deployment-mode';
import type { DeploymentModeResolver } from '@taucad/utils/deployment-mode';
import { createGatewayModelTransport, followChat } from '@taucad/agent-host';
import type { ChatLedger, StorageDurabilityClass, ToolRegistry } from '@taucad/agent-host';
import { connectTurnPlacementChannel } from '@taucad/agent-host/channel-client';
import type { TurnPlacementChannel, TurnPlacementToolPort } from '@taucad/agent-host/channel-client';
import { createAgentLauncher, serveAgentChannel } from '@taucad/agent-host/launcher';
import type { AgentLauncher, AgentLauncherOptions } from '@taucad/agent-host/launcher';
import { createBrowserChatStore, createRootedLogObserver } from '@taucad/agent-host/browser';
import type { BrowserChatStoreOptions } from '@taucad/agent-host/browser';
import { chatScopeIdSchema, agentWorkerIdSchema } from '@taucad/agent-host/wire';
import type { ChatId, GatewayHostLabels, StoredRunId } from '@taucad/agent-host/wire';
import { createDefaultKernelOptions } from '#constants/kernel-worker.constants.js';
import { createSkillResolver } from '#lib/skill-resolver.js';
import type { SkillResolver } from '#lib/skill-resolver.js';
import { uiRuntimeConfigSchema } from '#runtime/ui-runtime.schema.js';
import type { HeadlessImageJob, HeadlessImageService } from '#services/headless-image.service.js';
import type { AppRuntimeClient } from '#types/runtime-client.alias.js';
import { agentHostWorkerBuild } from '#workers/agent-host.contract.js';
import type { AgentHostProjectProvide, AgentHostProjectRebridge } from '#workers/agent-host.contract.js';
import { closeProvidedPorts, createDisposers } from '#workers/agent-host-projects.js';
import { createResidentPlacement } from '@taucad/agent-host-ui/workers/agent-host-placement';
import { createPortRevisionsClient } from '@taucad/agent-host-ui/workers/agent-host-revisions';
import {
  guardLargeObjectFiles,
  guardLargeObjectKernel,
  pendingPathsUnsupportedCode,
} from '@taucad/agent-host-ui/lib/large-object-guard';
import { createGeoSpecWorkerRpcClient } from '#workers/geospec-runner.client.js';
import { createIdleRuntimeClient } from '#workers/idle-runtime-client.js';
import { createWorkerEvidence } from '@taucad/agent-host-ui/workers/agent-host-evidence';
import { projectIdSchema, workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { HostEvidence, RatingAnswer, RunRating } from '@taucad/agent-observability/host-evidence';
import { readBuildRelease, unknownBuildRelease } from '#lib/build-identity.js';
import { forwardOperations } from '#telemetry/worker-forwarding.js';
import type { ForwardEntry, WorkerTelemetry } from '#telemetry/worker-forwarding.js';
import type { ForwardedClaimRefusal } from '#lib/chat-read-reporting.js';
import type { IdleRuntimeClient } from '#workers/idle-runtime-client.js';
import { systemSkillsOverlay } from '@taucad/agent-host-ui/workers/system-skills-overlay';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { AgentPageId, ProjectHostId } from '#workers/agent-host-ids.js';
import type { WorkbenchViewId } from '@taucad/workbench';
import type { StoredProjectId } from '@taucad/project-core/stored-project-id';

type ProjectFileSystemBridge = Pick<
  FileSystemBridgeProxy,
  | 'readMachineSettings'
  | 'readFile'
  | 'writeFile'
  | 'writeFileChecked'
  | 'deleteFileChecked'
  | 'appendFile'
  | 'appendFileFenced'
  | 'readdir'
  | 'stat'
  | 'lstat'
  | 'mkdir'
  | 'unlink'
  | 'rmdir'
  | 'rename'
  | 'exists'
  | 'watchReady'
  | 'watchChangeSets'
  | 'hello'
  | 'dispose'
  | 'pendingPaths'
  | 'statTree'
  | 'facts'
>;

/** What the worker as a whole gives each project host. */
export type ResidentWorkerContext = Readonly<{
  /** This tab's id among the origin's tabs (RH-R5). */
  tabId: AgentPageId;
  requestRebridge?: (projectId: WorkingCopyId, hostId: ProjectHostId) => void;
  /** Runtime telemetry: one finished entry back to the page reporter (FR-14), fire-and-forget. */
  forwardTelemetry?: ForwardEntry;
  /** `arrange_workbench` set these leaves in a view: the page, which holds the device's storage, records them (BD7). */
  viewFieldsSet?: (set: Readonly<{ projectId: WorkingCopyId; viewId: WorkbenchViewId; fields: ViewFieldsSet }>) => void;
  visibility: NonNullable<BrowserChatStoreOptions['visibility']>;
  /** A composer took focus, a fact that precedes a send (C7); absent in tests that have no page. */
  composerFocus?: Readonly<{ subscribe: (listener: () => void) => () => void }>;
  /** M1's timers; the worker leaves the defaults, and the browser tier shortens idle eviction (RH-A15). */
  delays?: AgentLauncherOptions['delays'];
}>;

/** One project host incarnation (RH-R4): its launcher serves every stream of the project. */
export type BrowserProjectHost = Readonly<{
  hostId: ProjectHostId;
  needsRebridge: () => boolean;
  /** Read this host's current leadership actor without taking a lock. */
  stoppability: (chatId: ChatId) => ReturnType<AgentLauncher['stoppability']>;
  /** The page showed a live run's model text at `at`; reported with the run's summaries, when they are allowed (T10). */
  presented: (chatId: ChatId, runId: StoredRunId, at: number) => void;
  /**
   * The account rated a run; reported at once, only on the feedback plane, when ratings are allowed (T12). Answers
   * `held` once settled; a host with no evidence (no signed-in account) has nothing to report it under (D11).
   */
  rated: (rating: RunRating) => Promise<RatingAnswer>;
  /** Serve one stream; closing it only detaches (D17). */
  connect: (port: MessagePort) => void;
  /** Swap in fresh bridges, as after a file-manager restart; the launcher and its runs stay (RV1-F1). */
  rebridge: (ports: AgentHostProjectRebridge) => Promise<void>;
  /** Serve no stream, and settle once every run this host admitted has ended, or `signal` ends (T3). */
  drain: (signal: AbortSignal) => Promise<void>;
  /** Stop the launcher and every child, then dispose the bridges this host was given. */
  close: () => Promise<void>;
}>;

/**
 * T3: every run in `runIds` has ended; a paused run has too, since its pause survives a restart (RA-S7). A placed run
 * ends at its settlement row, which M1 appends after the terminal one (W8 TS-S6).
 */
const runsEnded =
  (runIds: ReadonlySet<string>) =>
  (ledger: ChatLedger): boolean =>
    [...runIds].every((runId) => {
      const entry = ledger.runs[runId];
      if (entry === undefined || entry.lifecycle === 'admitted' || entry.lifecycle === 'running') {
        return false;
      }
      return entry.lifecycle === 'paused' || entry.settlements.some((row) => row.attempt === entry.attempt);
    });

/**
 * The API's deployment answer, asked at each run's admission (D1): it, not the build, chooses whether a run carries the
 * billing layer. One resolver per worker, so every project host shares its per-origin cache; `localStorage` when this
 * scope has one, else memory.
 */
const deployment = createDeploymentModeResolver({ storage: () => globalThis.localStorage });

/**
 * Keep the deployment answer for `url` fresh while a project host is open (C7): refreshed ahead of its expiry, and on
 * the facts that precede a send (the page shown again, a composer taking focus), since a timer does not fire across
 * sleep or in a throttled tab. An admission then reads the answer fresh, or awaits only the request already in flight.
 *
 * @param resolver - The worker's deployment resolver.
 * @param url - The host's API origin.
 * @param facts - The page facts the worker relays.
 * @returns Stops the refreshing.
 */
export const keepDeploymentFresh = (
  resolver: Pick<DeploymentModeResolver, 'keepFresh' | 'refresh'>,
  url: string,
  facts: Pick<ResidentWorkerContext, 'visibility' | 'composerFocus'>,
): (() => void) => {
  const stopTimer = resolver.keepFresh(url);
  const stopVisible = facts.visibility.subscribe((visible) => {
    if (visible) {
      resolver.refresh(url);
    }
  });
  const stopFocus = facts.composerFocus?.subscribe(() => {
    resolver.refresh(url);
  });
  return () => {
    stopTimer();
    stopVisible();
    stopFocus?.();
  };
};

/** How often the worker's agent channel sends `lk`, so the page's liveness bound can tell slow from dead (T9 E3). */
const keepaliveInterval = 1000;

/** OPFS sync access handles exist in workers and never on the main thread. */
const supportsOpfsSyncAccess = async (): Promise<boolean> => {
  const probeName = `.tau-agent-host-sync-probe-${randomUuid()}`;
  let root: FileSystemDirectoryHandle;
  try {
    root = await navigator.storage.getDirectory();
  } catch {
    return false;
  }
  try {
    const fileHandle = (await root.getFileHandle(probeName, {
      create: true,
    })) as FileSystemFileHandle & {
      createSyncAccessHandle?: () => Promise<{ close: () => void }>;
    };
    try {
      if (typeof fileHandle.createSyncAccessHandle !== 'function') {
        return false;
      }
      const syncHandle = await fileHandle.createSyncAccessHandle();
      syncHandle.close();
      return true;
    } finally {
      await root.removeEntry(probeName);
    }
  } catch {
    return false;
  }
};

/**
 * The bridge reports the durability class of the context that *owns* the
 * provider, but this worker is the process that writes `events.jsonl`. Only
 * OPFS is context-dependent — a main-thread OPFS provider honestly probes
 * `stream-append` while this worker can hold an exclusive sync handle — so it
 * is the one class re-probed here. Every other backend is taken as reported:
 * a webaccess project must never be re-routed onto OPFS (charter PH22(b)).
 */
const resolveWorkerDurability = async (
  backend: string,
  reported: StorageDurabilityClass,
): Promise<StorageDurabilityClass> =>
  backend === 'opfs' && (await supportsOpfsSyncAccess()) ? 'exclusive-append' : reported;

/**
 * How long a bridge may take to answer its hello (D14): a provide or rebridge runs in its project's order, so one that
 * never answers would hold every later call for that project. Milliseconds.
 */
const bridgeReadyBound = 15_000;

/** How long a parameter actor may take to finish its last write when the host closes (D15). Milliseconds. */
const parameterCloseBound = 10_000;
/**
 * How long a rebridge's replaced revisions client may wait on its requests before it is closed and they reject
 * `PROJECT_HOST_CLOSED`: a bridge call's own default bound. Milliseconds.
 */
const revisionsRetireBound = 30_000;
/**
 * Milliseconds the agent's runtime may sit with no tool call or open document
 * before its worker is terminated; the next tool call starts a fresh one. A
 * turn's tool calls land well inside it, so only the gaps between turns pay a
 * restart.
 */
const agentRuntimeIdleTimeout = 120_000;

/**
 * The agent's runtime client for one project host. A machines-enabled host keeps its runtime resident, since a machine
 * connection is a stateful session. Otherwise the runtime, a second full copy of the editor's kernels, lives only while
 * agent tools use it (B-07), except that it starts when a composer takes focus or a turn is admitted, and a started one
 * stays while the tab, and so the project's chat, is visible (WP-12 step 7, HP-15).
 *
 * @param options - Whether the runtime is resident, its factory, and the worker's page facts.
 * @returns The client, the resident runtime when there is one, a warm-up for an admitted turn, and the stop that ends
 *   them.
 */
const agentRuntimeClientFor = (options: {
  readonly isResident: boolean;
  readonly create: () => AppRuntimeClient;
  readonly worker: Pick<ResidentWorkerContext, 'visibility' | 'composerFocus'>;
}): Readonly<{
  client: IdleRuntimeClient | AppRuntimeClient;
  /** The resident runtime, whose machines the tools reach; none for an idle one. */
  resident?: AppRuntimeClient;
  warm: () => void;
  stop: () => void;
}> => {
  const { create, worker } = options;
  if (options.isResident) {
    const client = create();
    return {
      client,
      resident: client,
      warm: () => undefined,
      stop: () => {
        client.terminate();
      },
    };
  }
  const client = createIdleRuntimeClient({
    create,
    idleTimeout: agentRuntimeIdleTimeout,
    visible: worker.visibility.visible(),
  });
  const stopVisible = worker.visibility.subscribe((visible) => {
    client.setVisible(visible);
  });
  const stopFocus = worker.composerFocus?.subscribe(() => {
    client.warm();
  });
  return {
    client,
    warm: () => {
      client.warm();
    },
    stop: () => {
      stopVisible();
      stopFocus?.();
      client.terminate();
    },
  };
};

const createProjectFileSystemProxy = async (port: MessagePort): Promise<ProjectFileSystemBridge> => {
  const { createTransferredFileSystemBridgeProxy } = await loadCode(async () => {
    const { createTransferredFileSystemBridgeProxy } = await import('@taucad/fs-bridge');
    return { createTransferredFileSystemBridgeProxy };
  });
  const proxy = createTransferredFileSystemBridgeProxy(port);
  let readyExpiry: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      proxy.ready,
      new Promise<never>((_resolve, reject) => {
        const unanswered = Object.assign(new Error('The project filesystem bridge did not answer.'), {
          code: 'PEER_UNRESPONSIVE',
        });
        readyExpiry = setTimeout(reject, bridgeReadyBound, unanswered);
      }),
    ]);
  } catch (error) {
    /* Its port goes with it: a caller that fails here never holds the proxy. */
    proxy.dispose();
    throw error;
  } finally {
    clearTimeout(readyExpiry);
  }
  return proxy;
};

/** Both bridges of a provide or rebridge; the project root must be writable and declare its durability. */
const openProjectBridges = async (ports: Pick<AgentHostProjectProvide, 'fileSystemPort' | 'projectRootPort'>) => {
  const [fileSystemOpened, projectRootOpened] = await Promise.allSettled([
    createProjectFileSystemProxy(ports.fileSystemPort),
    createProjectFileSystemProxy(ports.projectRootPort),
  ]);
  /* One bridge that failed to open closes the other, which would otherwise outlive the failed provide. */
  if (fileSystemOpened.status === 'rejected' || projectRootOpened.status === 'rejected') {
    for (const settled of [fileSystemOpened, projectRootOpened]) {
      if (settled.status === 'fulfilled') {
        settled.value.dispose();
      }
    }
    const reason: unknown = [fileSystemOpened, projectRootOpened].find(
      (settled): settled is PromiseRejectedResult => settled.status === 'rejected',
    )?.reason;
    throw reason instanceof Error ? reason : new Error(String(reason));
  }
  const fileSystem = fileSystemOpened.value;
  const projectRoot = projectRootOpened.value;
  const root = projectRoot.hello.payload;
  const durability = root.state === 'ready' && root.capabilities.writable ? root.capabilities.durability : undefined;
  if (!durability) {
    fileSystem.dispose();
    projectRoot.dispose();
    throw Object.assign(new Error('The project filesystem bridge is not writable or did not declare durability.'), {
      code: 'STORAGE_NOT_WRITABLE',
    });
  }
  return { fileSystem, projectRoot, durability };
};

const disposeBridge = (bridge: ProjectFileSystemBridge): void => {
  bridge.dispose();
};

/**
 * One object whose far end `swap` replaces in place (RV1-F1): holders keep `view`, and each call reaches the current
 * target, read at call time. A call keeps the target it started on, so `retire` finishes a replaced target only once
 * its calls under way settle, or once `retireWithin` has passed when given, and `close` finishes every target now.
 *
 * @param initial - The first target.
 * @param finish - Releases a target: a bridge proxy's `dispose`, a revisions client's `close`.
 * @param options - `retireWithin`: milliseconds a retired target's calls may take before it is finished anyway, for a
 * target whose calls carry no bound of their own; its `finish` must then reject them.
 * @returns The view holders keep, and the slot's swap, retire and close.
 * @internal
 */
// oxlint-disable-next-line typescript/no-restricted-types -- a Proxy target is any object; these are bridge proxies.
export const swappable = <Target extends object>(
  initial: Target,
  finish: (target: Target) => void,
  options?: Readonly<{ retireWithin?: number }>,
): Readonly<{ view: Target; swap: (next: Target) => Target; retire: (target: Target) => void; close: () => void }> => {
  let current = initial;
  /* Calls each target has under way, and the replaced targets still waiting for theirs to settle, each with the
   * expiry that finishes it anyway when `retireWithin` is given. */
  const pending = new Map<Target, number>();
  const retiring = new Map<Target, ReturnType<typeof setTimeout> | undefined>();
  const finishRetired = (target: Target): void => {
    if (!retiring.has(target)) {
      return;
    }
    clearTimeout(retiring.get(target));
    retiring.delete(target);
    finish(target);
  };
  const settled = (target: Target): void => {
    const left = (pending.get(target) ?? 1) - 1;
    if (left > 0) {
      pending.set(target, left);
      return;
    }
    pending.delete(target);
    finishRetired(target);
  };
  /* The caller's own promise, so it settles as the target's call did, after the target is counted settled. */
  const underway = async (target: Target, call: Promise<unknown>): Promise<unknown> => {
    try {
      return await call;
    } finally {
      settled(target);
    }
  };
  const view = new Proxy(initial, {
    get: (_target, key) => {
      const value: unknown = Reflect.get(current, key);
      return typeof value === 'function'
        ? (...args: unknown[]): unknown => {
            const target = current;
            const result: unknown = Reflect.apply(
              Reflect.get(target, key) as (...parameters: unknown[]) => unknown,
              target,
              args,
            );
            if (result instanceof Promise) {
              pending.set(target, (pending.get(target) ?? 0) + 1);
              return underway(target, result);
            }
            return result;
          }
        : value;
    },
  });
  return {
    view,
    swap: (next) => {
      const previous = current;
      current = next;
      return previous;
    },
    /* A call already under way finishes on the target it started on: a replaced target is finished once its calls
     * settle, not under them (a turn's first read raced a recovery rebridge and was cut off `CHANNEL_CLOSED`). */
    retire: (target) => {
      if (!pending.has(target)) {
        finish(target);
        return;
      }
      /* A peer that never answers would hold the target, its port and its callers forever: past the bound the
       * target's own `finish` rejects the calls still waiting (#2748 review). */
      const retireWithin = options?.retireWithin;
      retiring.set(
        target,
        retireWithin === undefined
          ? undefined
          : setTimeout(() => {
              finishRetired(target);
            }, retireWithin),
      );
    },
    close: () => {
      const retired = [...retiring.keys()];
      for (const retireExpiry of retiring.values()) {
        clearTimeout(retireExpiry);
      }
      retiring.clear();
      for (const target of [current, ...retired]) {
        finish(target);
      }
    },
  };
};

/**
 * Whether a mask admits one row of a subtree listing: the file itself and every
 * directory above it, as an index walk asks before each descent.
 *
 * @param path - The row's path, relative to the listed directory.
 * @param admits - The view's mask.
 * @returns True when nothing on the path is hidden.
 */
const admittedRow = (path: string, admits: IndexAdmits): boolean => {
  const segments = path.split('/');
  for (let depth = 1; depth < segments.length; depth += 1) {
    if (!admits(segments.slice(0, depth).join('/'), 'dir')) {
      return false;
    }
  }
  return admits(path, 'file');
};

/**
 * Run one index query, refusing it with `ENOTSUP` where the bridge's far end
 * serves no index (a bare provider's connection answers `Unknown method`):
 * the agent's search then walks the tree, as it does on any host without one.
 *
 * @param method - The bridge call.
 * @param call - The call itself.
 * @returns Its answer.
 */
const withoutIndexAs = async <Result>(method: string, call: () => Promise<Result>): Promise<Result> => {
  try {
    return await call();
  } catch (error) {
    if (error instanceof Error && error.message === `Unknown method: ${method}`) {
      throw Object.assign(new Error('This workspace bridge serves no index queries.', { cause: error }), {
        code: 'ENOTSUP',
      });
    }
    throw error;
  }
};

/**
 * The workspace bridge as a `FileSystemProvider`: the one rooted provider this
 * worker hands to the GeoSpec bridge port and to the shared tool filesystem.
 *
 * @param proxy - The worker's end of the workspace filesystem bridge.
 * @returns The provider every tool call and the GeoSpec bridge read through.
 * @internal
 */
export const createRelayedFileSystemProvider = (
  proxy: ProjectFileSystemBridge,
): FileSystemProvider & Required<Pick<ComposedView, 'pendingPaths' | 'statTree' | 'facts'>> => {
  const { payload } = proxy.hello;
  if (payload.state !== 'ready') {
    throw Object.assign(new Error(`Workspace filesystem bridge is ${payload.state}.`), {
      code: 'FILESYSTEM_BRIDGE_UNAVAILABLE',
    });
  }

  function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  function readFile(path: string, encoding: 'utf8'): Promise<string>;
  async function readFile(path: string, encoding?: 'utf8'): Promise<string | Uint8Array<ArrayBuffer>> {
    return encoding === 'utf8' ? proxy.readFile(path, encoding) : proxy.readFile(path);
  }

  return {
    id: 'agent-host-workspace-relay',
    capabilities: payload.capabilities,
    readFile,
    writeFile: proxy.writeFile.bind(proxy),
    /* The agent's conditional write compares and writes in one step only where
     * the provider can; without this the browser leg fell back to a separate
     * read and write, and a person's edit between them was overwritten (W0.18).
     * A bridge served over a bare provider has no such method and its server
     * answers `Unknown method`, which ran nothing: that is
     * `CHECKED_WRITE_UNSUPPORTED`, the refusal the tool falls back on.
     * ponytail: matched on the rpc server's message, which carries no code; the
     * bridge hello advertising checked writes would remove the match. */
    writeFileChecked: async (input) => {
      try {
        return await proxy.writeFileChecked(input);
      } catch (error) {
        if (error instanceof Error && error.message === 'Unknown method: writeFileChecked') {
          throw Object.assign(new Error('This workspace bridge cannot compare and write in one step.'), {
            code: 'CHECKED_WRITE_UNSUPPORTED',
            applicationState: 'known-not-applied',
          });
        }
        throw error;
      }
    },
    appendFile: proxy.appendFile.bind(proxy),
    readdir: proxy.readdir.bind(proxy),
    stat: proxy.stat.bind(proxy),
    mkdir: proxy.mkdir.bind(proxy),
    unlink: proxy.unlink.bind(proxy),
    rmdir: async (path) => proxy.rmdir(path),
    rename: proxy.rename.bind(proxy),
    exists: proxy.exists.bind(proxy),
    lstat: proxy.lstat.bind(proxy),
    /*
     * The root's Project Index in one call (charter D13), so the agent's grep
     * and glob never walk the bridge one directory at a time. The view above
     * passes its mask as `admits`, a predicate that cannot cross the wire, so
     * it is applied to the rows here: a hidden directory's files are dropped
     * by the same answer that would have stopped a descent.
     */
    statTree: async (path, options) => {
      const rows = await withoutIndexAs('statTree', async () =>
        proxy.statTree(path, options?.signal === undefined ? undefined : { signal: options.signal }),
      );
      const { admits } = options ?? {};
      /* A row a tree write has yet to land is not on disk: the agent could not read it (I7). */
      const landed = rows.filter((row) => row.arriving !== true);
      return admits === undefined ? landed : landed.filter((row) => admittedRow(row.path, admits));
    },
    /* The caller's listed head metadata stays here: the authority's index holds its own. */
    facts: async (paths, options) =>
      withoutIndexAs('facts', async () =>
        proxy.facts(paths, {
          ...(options?.lineCount === undefined ? {} : { lineCount: options.lineCount }),
          ...(options?.byteCap === undefined ? {} : { byteCap: options.byteCap }),
          ...(options?.digests === undefined ? {} : { digests: options.digests }),
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        }),
      ),
    /* A host that predates the call cannot say, which is not "none": its callers check another way (reads refuse with PENDING). */
    pendingPaths: async (paths) => {
      try {
        return await proxy.pendingPaths(paths);
      } catch (error) {
        if (error instanceof Error && error.message === 'Unknown method: pendingPaths') {
          throw Object.assign(
            new Error('This workspace bridge cannot say which files are pending.', { cause: error }),
            {
              code: pendingPathsUnsupportedCode,
            },
          );
        }
        throw error;
      }
    },
    dispose: () => undefined,
  };
};

const requireStoragePathSegment = (value: string, label: string): string => {
  if (!value || value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
    throw Object.assign(new Error(`${label} must be one storage path segment.`), { code: 'STORAGE_PATH_INVALID' });
  }
  return value;
};

/**
 * The runtime's filesystem, adapted from the view the executor reads.
 *
 * The kernel runs project code the agent wrote, so its source is the agent's
 * composed view and not the bridge proxy (W14) — these members are all it needs,
 * and a view has no `hello` or `watchReady` to give it.
 */
type RuntimeFsSource = Pick<
  ComposedView,
  'readFile' | 'writeFile' | 'mkdir' | 'readdir' | 'unlink' | 'rmdir' | 'rename' | 'stat' | 'lstat'
>;

const createRuntimeFsLike = (proxy: RuntimeFsSource): FsLike => {
  const nativeStat = (stat: FileStat) => ({
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    isDirectory: () => stat.type === 'dir',
  });
  return {
    promises: {
      readFile: proxy.readFile.bind(proxy),
      writeFile: proxy.writeFile.bind(proxy),
      mkdir: proxy.mkdir.bind(proxy),
      readdir: proxy.readdir.bind(proxy),
      unlink: proxy.unlink.bind(proxy),
      rmdir: proxy.rmdir.bind(proxy),
      rename: proxy.rename.bind(proxy),
      stat: async (path) => nativeStat(await proxy.stat(path)),
      lstat: async (path) => nativeStat(await proxy.lstat(path)),
    },
  };
};

type GlbWebpExportOptions = Extract<HeadlessImageJob, { sourceFormat: 'glb'; format: 'webp' }>['exportOptions'];

/**
 * An agent image job's options with plain-array cameras, as the image service takes them. Each camera keeps its own
 * projection, so an isometric angle in a batch renders in perspective exactly as the single-view path does.
 *
 * @param exportOptions - A capture's or a card picture's options.
 * @returns The same options with fresh camera vectors.
 * @internal
 */
export const materializeImageOptions = (
  exportOptions: Extract<RuntimeAgentImageJob, { sourceFormat: 'glb' }>['exportOptions'],
): GlbWebpExportOptions =>
  exportOptions.mode === 'single'
    ? { ...exportOptions, camera: materializeCaptureCamera(exportOptions.camera) }
    : {
        ...exportOptions,
        views: exportOptions.views.map((view) => ({ ...view, camera: materializeCaptureCamera(view.camera) })),
      };

const createRuntimeRpcClients = (options: {
  readonly runtimeClient: RuntimeAgentClient;
  readonly imageService: HeadlessImageService;
}) => {
  const { runtimeClient: runtime } = options;
  return createRuntimeAgentClients({
    runtime,
    exportImage: async (job) => {
      if (job.sourceFormat === 'svg') {
        return options.imageService.export(job);
      }
      if (job.sourceFormat === 'field') {
        /* A field's picture (WP-12): the field edges take the capture options with the route and the clock. */
        const { route, time, ...captureOptions } = job.exportOptions;
        return options.imageService.export({
          ...job,
          exportOptions: {
            ...materializeImageOptions(captureOptions),
            route,
            ...(time === undefined ? {} : { time }),
          },
        });
      }
      /* A capture, and a delivery card's picture, go to the image service as an explicit capture: queued, cached and failed alike. */
      return options.imageService.export({
        ...job,
        kind: 'capture',
        exportOptions: materializeImageOptions(job.exportOptions),
      });
    },
    /* The image worker starts with the export or send_files call, not inside its render budget. */
    warmImageRuntime: true,
    mapRuntimeError: (error) => toRpcError(error),
  });
};

/**
 * The project's OPFS `.tau/chats` directory, when its log takes the exclusive sync handle (RH-S7's OPFS leg). The agent
 * host is handed this directory, not the project's, so it writes only chat records outside the write seam (STO-25 E1a).
 */
const opfsChatsDirectory = async (providerBasePath: string): Promise<FileSystemDirectoryHandle> => {
  try {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle(requireStoragePathSegment(providerBasePath, 'providerBasePath'), {
      create: false,
    });
    const state = await project.getDirectoryHandle('.tau', { create: true });
    return await state.getDirectoryHandle('chats', { create: true });
  } catch (error) {
    throw Object.assign(new Error('Project event storage is not writable.'), {
      code: 'STORAGE_NOT_WRITABLE',
      cause: error,
    });
  }
};

/* `ParameterSetActor` hides the runtime's `stop`; the actor `createActor` made has it. */
const stopParameterActor = (actor: ParameterSetActor): void => {
  if (actor instanceof Actor) {
    actor.stop();
  }
};

/**
 * Close every parameter actor, reporting one whose last write is still uncertain or did not settle within the bound
 * (D15). Either is stopped, not left running after its host; a stopped actor was closed and reported already, so a
 * retried close passes it (W6.r2 M1).
 *
 * @param actors - The host's parameter actors, by target file.
 * @returns What each close that failed threw.
 * @internal
 */
export const closeParameterActors = async (actors: ReadonlyMap<string, ParameterSetActor>): Promise<unknown[]> => {
  const results = await Promise.allSettled(
    [...actors.entries()].map(async ([targetFile, actor]) => {
      if (actor.getSnapshot().status === 'stopped') {
        return;
      }
      actor.send({ type: 'close' });
      const state = await waitFor(
        actor,
        (snapshot) => snapshot.status === 'done' || snapshot.matches({ open: 'uncertain' }),
        { timeout: parameterCloseBound },
      ).catch((error: unknown) => {
        stopParameterActor(actor);
        throw error;
      });
      if (state.status !== 'done') {
        stopParameterActor(actor);
        throw new Error(`Parameter write for ${targetFile} remains uncertain.`);
      }
    }),
  );
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
};

/**
 * A rating's answer from a host composed with no evidence (chat reconnect D11): `held` when the page knew nobody is
 * signed in, so there is nothing to report it under; `pending` when it could not read the session, so the page
 * delivers it again to a host composed once the session is read.
 *
 * @param provide - The provide message's session facts.
 * @returns The answer.
 * @public
 */
export const ratingAnswerWithoutEvidence = (provide: Readonly<{ sessionUnread?: true | undefined }>): RatingAnswer =>
  provide.sessionUnread === true ? 'pending' : 'held';

/**
 * Open one project host from the ports and defaults the page provided (RH-S8, RH-S12). A failure part way closes
 * what it opened so far, newest first, and every port the provide transferred (W6.r1 round 3).
 *
 * @param provide - The project's bridges, storage, authority and defaults.
 * @param worker - The tab's identity and visibility.
 * @returns The host; its launcher is built before this resolves.
 */
export const openBrowserProjectHost = async (
  provide: AgentHostProjectProvide,
  worker: ResidentWorkerContext,
): Promise<BrowserProjectHost> => {
  const opened = createDisposers((closeError) => {
    console.error('[agent-host worker] a failed project host could not close a resource', closeError);
  });
  try {
    return await composeProjectHost(provide, worker, opened.push);
  } catch (error) {
    await opened.disposeAll();
    closeProvidedPorts(provide);
    throw error;
  }
};

/**
 * The build the host's evidence reports: the page's release label from the provide message, since a worker reads
 * neither the define nor `window.ENV` and its own read is always the unknown label. The unknown label is no build, so
 * it is reported as none and the observation shows `unknown` (I7), never `0000000`.
 *
 * @param release - The page's label, absent from an older page.
 * @returns The build label, or `undefined`.
 */
export const hostBuildOf = (release: string | undefined): string | undefined => {
  const label = release ?? readBuildRelease();
  return label === unknownBuildRelease ? undefined : label;
};

/**
 * The project this worker's gateway receipts and print requests name: the open copy's project, which the project
 * storage carries beside the route's key (W7), never the route's key itself (route-key cloud identity S8). A working
 * copy's route key (`wc_…`) is a device-local key that `GET /v1/projects` never lists and no `tau.json` holds.
 *
 * @param provide - The project storage the page provided.
 * @returns The project id, or `undefined` when the storage names none: receipts then name no project, and no print
 *   context is passed, so nothing guesses one.
 */
export const agentProjectOf = (
  provide: Readonly<{ projectStorage: Readonly<{ projectId: StoredProjectId }> }>,
): ProjectId | undefined => projectIdSchema.safeParse(provide.projectStorage.projectId).data;

/**
 * The host labels every gateway call from this worker carries (LW17): the browser host, and the same build its evidence
 * reports, so a run's generations and its host facts read one release. The transport adds each call's model; the run's
 * kernel comes from each run's turn snapshot, which the session adds.
 *
 * @param release - The page's label, absent from an older page.
 * @returns The labels for the gateway transport.
 */
export const browserHostLabels = (release: string | undefined): GatewayHostLabels => {
  const build = hostBuildOf(release);
  return build === undefined ? { kind: 'browser' } : { kind: 'browser', build };
};

const composeProjectHost = async (
  provide: AgentHostProjectProvide,
  worker: ResidentWorkerContext,
  opened: (dispose: () => unknown) => void,
): Promise<BrowserProjectHost> => {
  if (!provide.authority.projectId || !provide.authority.workspaceId) {
    throw Object.assign(new Error('Project and workspace authority are required.'), { code: 'AUTHORITY_INVALID' });
  }
  const runtimeConfig = uiRuntimeConfigSchema.parse(provide.runtimeConfig);
  if ((provide.computeMode === 'durable') !== Boolean(provide.computeStorePort)) {
    throw Object.assign(new Error('Durable compute mode and its private store port must be supplied together.'), {
      code: 'COMPUTE_AUTHORITY_INVALID',
    });
  }
  const computeConnection = provide.computeStorePort ? connectComputeStoreChannel(provide.computeStorePort) : undefined;
  opened(() => computeConnection?.dispose());
  const compute = computeConnection
    ? ({ mode: 'durable', store: computeConnection.store } as const)
    : provide.computeMode === 'off'
      ? ({ mode: 'off' } as const)
      : ({ mode: 'memory' } as const);
  const bridges = await openProjectBridges(provide);
  /* Every holder below keeps these views, so a rebridge reaches all of them (RV1-F1). */
  const fileSystemSlot = swappable(bridges.fileSystem, disposeBridge);
  const projectRootSlot = swappable(bridges.projectRoot, disposeBridge);
  const fileSystem = fileSystemSlot.view;
  const projectRoot = projectRootSlot.view;
  opened(() => {
    fileSystemSlot.close();
    projectRootSlot.close();
  });
  const storageBackend = provide.projectStorage.backend;
  const durability = await resolveWorkerDurability(storageBackend, bridges.durability);
  const fileSystemMutations = new ResourceQueue();
  const skillResolver = createSkillResolver({
    readFile: async (path) => {
      const content = await fileSystem.readFile(assertRootedPath(path));
      return new Uint8Array(content);
    },
    listDirectory: async (path) => {
      const root = assertRootedPath(path);
      const names = await fileSystem.readdir(root);
      return Promise.all(
        names.map(async (name) => {
          const value = await fileSystem.stat(assertRootedPath(root ? `${root}/${name}` : name));
          return { name, isFolder: value.type === 'dir' };
        }),
      );
    },
  });
  /* One function composes every view on every host (charter D1): the bundles,
   * the registry mask and provenance are all inside it, so this worker only
   * adapts the RPC shape over it. The *executors* of project code — the kernel
   * runtime below and the GeoSpec runner's port — read the `'agent'` consumer
   * too, because the code they run is code the agent wrote (CI1, W14), but
   * without the system skills overlay: a kernel never resolves `.agents/skills`,
   * and only the agent's tools serve the bundles (I1). This is the executor view
   * every host composes (`executorViewFor` in packages/host/src/host-daemon.ts and
   * apps/libs/desktop-services-host/src/services-host.impl.ts). */
  const workspaceProvider = createRelayedFileSystemProvider(fileSystem);
  const workbenchRootProvider = createRelayedFileSystemProvider(projectRoot);
  const workbenchRootView = composeView(
    { filesystem: workbenchRootProvider },
    { consumer: 'user', policy: tauPathPolicy },
  );
  const executorView = composeView({ filesystem: workspaceProvider }, { consumer: 'agent', policy: tauPathPolicy });
  /* One runtime client per project host, shared by every turn and chat of the project (RH-A6). */
  // Agent tools select offered IDs at runtime; this host deliberately constructs the public dynamic client.
  /* Runtime telemetry (FR-14): only when the page handed a context, i.e. only where the page would record. */
  const telemetry: WorkerTelemetry | undefined =
    provide.telemetry === undefined || worker.forwardTelemetry === undefined
      ? undefined
      : { context: provide.telemetry, forward: worker.forwardTelemetry };
  const createAgentRuntime = (): AppRuntimeClient => {
    const created = createRuntimeClient<AnyRuntimeDefinition>(
      createDefaultKernelOptions({
        fileSystem: fromFsLike(createRuntimeFsLike(executorView)),
        runtimeConfig,
        compute,
      }),
    );
    /* The idle client re-creates the runtime, so each new client is attached here; it dies with its client. */
    if (telemetry !== undefined) {
      forwardOperations(created, 'agent', telemetry);
    }
    return created;
  };
  const {
    client: runtimeClient,
    resident: residentRuntime,
    warm: warmRuntime,
    stop: stopRuntime,
  } = agentRuntimeClientFor({
    isResident: provide.machinesEnabled === true,
    create: createAgentRuntime,
    worker,
  });
  opened(stopRuntime);
  // Lazy: the headless-image graph eagerly resolves the resvg wasm URL at
  // module load, which only the full app build serves.
  const headlessImageModule = await loadCode(async () => import('#services/headless-image.service.js'));
  const imageService = new headlessImageModule.HeadlessImageService();
  opened(() => {
    imageService.dispose();
  });
  const { createFileSystemBridgePort } = await loadCode(async () => {
    const { createFileSystemBridgePort } = await import('@taucad/fs-bridge');
    return { createFileSystemBridgePort };
  });
  const revisionsSlot =
    provide.revisionsPort === undefined
      ? undefined
      : swappable(
          createPortRevisionsClient(provide.revisionsPort),
          (client) => {
            client.close();
          },
          /* A revision request has no timeout of its own, unlike a bridge call: a peer gone quiet is bounded here. */
          { retireWithin: revisionsRetireBound },
        );
  const revisions = revisionsSlot?.view;
  opened(() => revisionsSlot?.close());
  const geoSpecClient = createGeoSpecWorkerRpcClient({
    openFileSystemBridge: () => createFileSystemBridgePort(executorView),
    runtimeConfig,
    // No outer RPC budget bounds a browser-placed test_model call; this host budget is the bound.
    runnerTimeout: geoSpecDefaultRunBudget,
    ...(telemetry === undefined ? {} : { telemetry }),
    ...(revisions === undefined
      ? {}
      : {
          candidateSync: {
            fetch: async () => revisions.fetchGeoSpecCandidates(),
            publish: async (candidate: Uint8Array<ArrayBuffer>) => revisions.publishGeoSpecCandidate(candidate),
          },
        }),
  });
  opened(async () => geoSpecClient.close());
  const runtimeRpc = createRuntimeRpcClients({ runtimeClient, imageService });
  /* RH-S12: the one parameter-actor factory, over this project's root bridge. */
  const parameterActors = new Map<string, ParameterSetActor>();
  const parameterActorFor = async (targetFile: string): Promise<ParameterSetActor> => {
    const existing = parameterActors.get(targetFile);
    if (existing) {
      return existing;
    }
    const actor = createParameterSetActor({
      target: {
        authority: `browser:${provide.authority.workspaceId}:${provide.authority.projectId}`,
        root: provide.authority.projectId,
        entry: targetFile,
      },
      files: projectRoot,
      resolve: async ({ entry }, signal, resolution) => {
        const result = await runtimeClient.describe({
          source: { path: entry },
          ...(resolution === undefined ? {} : { resolution }),
          signal,
        });
        if (!result.success) {
          throw Object.assign(
            new Error(result.issues.map(({ message }) => message).join('; ') || 'Parameter resolution failed.'),
            { code: result.issues[0]?.code ?? 'PARAMETER_RESOLUTION_FAILED' },
          );
        }
        return result.parameters;
      },
    });
    parameterActors.set(targetFile, actor);
    return actor;
  };
  const parameters = createRuntimeParameterAgentClient({
    mapRuntimeError: (error) => toRpcError(error),
    parameterActorFor,
  });
  const webResearch = createGatewayWebResearchClient({ baseUrl: provide.gatewayBaseUrl });
  const agentProject = agentProjectOf(provide);
  /* The registry over one filesystem: the project's own, or an attempt's checkout its placement granted (W8 G09). */
  const toolRegistryOver = (
    provider: FileSystemProvider & Pick<ComposedView, 'pendingPaths'>,
    preferences: Pick<ProjectFileSystemBridge, 'readMachineSettings'>,
  ): ToolRegistry => {
    const view = composeView(
      { filesystem: provider },
      { consumer: 'agent', policy: tauPathPolicy, overlays: [systemSkillsOverlay()] },
    );
    const record = composeView({ filesystem: provider }, { consumer: 'user', policy: tauPathPolicy });
    return createChatToolRegistry({
      /* A file still downloading is never read as its pointer or written over (open first, model waits). */
      fileSystemFor: (signal) =>
        guardLargeObjectFiles(createProviderRpcFileSystem({ provider: view, mutations: fileSystemMutations, signal })),
      recordFileSystemFor: (signal) =>
        createProviderRpcFileSystem({ provider: record, mutations: fileSystemMutations, signal }),
      workbenchFileSystemFor: (signal) =>
        createProviderRpcFileSystem({ provider: workbenchRootView, mutations: fileSystemMutations, signal }),
      workbench: createRuntimeWorkbenchClient(async () => runtimeClient, {
        markViewFieldsSet: (viewId, fields) => {
          worker.viewFieldsSet?.({ projectId: provide.projectId, viewId, fields });
        },
      }),
      skillResolver,
      /* The kernel reads the model's files itself, so it runs once the large objects its closure reads have landed (T6). */
      ...guardLargeObjectKernel(
        /* An entry-less project adopts its first model as main and gains its kernel's package files (blueprint D3). */
        withEntryAdoption(
          { ...runtimeRpc, geospec: geoSpecClient },
          {
            fileSystem: createProviderRpcFileSystem({ provider: record, mutations: fileSystemMutations }),
            async packageFiles({ targetFile, projectName, signal }) {
              const { kernelId } = await runtimeClient.describe({ source: { path: targetFile }, signal });
              const kernel = kernelId === undefined ? undefined : catalogKernelOfRuntimeKernel(kernelId);
              return kernel === undefined ? {} : kernelPackageFiles(kernel, projectName);
            },
          },
        ),
        () => revisions?.largeObjects(),
      ),
      parameters,
      ...(residentRuntime === undefined ? {} : { machines: residentRuntime.machines }),
      machineSettings: preferences,
      /* The established project ID every print request from this project's agent names (blueprint D5): the `tau.json`
       * id, never the route's key. An attempt reads its artifact from the checkout its placement granted. */
      ...(agentProject === undefined
        ? {}
        : {
            print: {
              projectId: agentProject,
              readArtifact: async ({ path, signal }: Readonly<{ path: string; signal: AbortSignal }>) => {
                signal.throwIfAborted();
                const bytes = await record.readFile(assertRootedPath(path));
                signal.throwIfAborted();
                return bytes;
              },
            },
          }),
      revisions,
      /* The registry lists `test_model` whatever the chat's testing switch says. The declared tool list is part of
       * the cached prefix, so the switch masks the call (the admission's tool choice) and never the listing.
       * ponytail: `provide.testingEnabled` is now unread; drop it from the worker contract when that next changes. */
      testingEnabled: true,
      // X43: under the locked profile the page's own install_packages makes no registry request.
      acquisition: runtimeConfig.acquisition,
      /* R1: web research runs on Tau's API under the page's session cookie, so the search key never reaches the tab. */
      web: webResearch,
    });
  };
  const toolRegistry = toolRegistryOver(workspaceProvider, fileSystem);
  /* ponytail: an attempt's file tools read its checkout; the kernel, GeoSpec and parameter clients stay on the project
   * root until W8's candidate checkouts need them re-rooted. */
  const placedTools = (tools: TurnPlacementToolPort): ToolRegistry => {
    /* A tool port that never answers (D14) fails each invoke; an attempt that invokes nothing leaves no unhandled
     * rejection. */
    const opened = (async (): Promise<Readonly<{ registry: ToolRegistry } | { failure: unknown }>> => {
      try {
        const proxy = await createProjectFileSystemProxy(tools.port);
        return { registry: toolRegistryOver(createRelayedFileSystemProvider(proxy), proxy) };
      } catch (error) {
        return { failure: error };
      }
    })();
    return {
      list: () => toolRegistry.list(),
      invoke: async (invocation) => {
        const placed = await opened;
        if ('failure' in placed) {
          throw placed.failure;
        }
        return placed.registry.invoke(invocation);
      },
    };
  };
  /* W8 TS-S5: the placement session the page brokered into the file-manager worker for this project. */
  const placementConnection = (port: MessagePort): TurnPlacementChannel =>
    connectTurnPlacementChannel({
      port,
      scopeId: chatScopeIdSchema.parse(provide.authority.projectId),
      toolsFor: placedTools,
    });
  const diagnose = (event: Parameters<typeof recordChannelDiagnostic>[0]['event']): void => {
    recordChannelDiagnostic({
      event,
      tabId: worker.tabId,
      hostId: provide.hostId,
      projectId: provide.projectId,
      visible: worker.visibility.visible(),
    });
  };
  diagnose('host.opened');
  const placement = createResidentPlacement(
    placementConnection(provide.placementPort),
    () => {
      worker.requestRebridge?.(provide.projectId, provide.hostId);
    },
    (event) => {
      recordChannelDiagnostic({
        ...event,
        tabId: worker.tabId,
        hostId: provide.hostId,
        projectId: provide.projectId,
        visible: worker.visibility.visible(),
      });
    },
  );
  const turnPlacement = placement.port;
  opened(() => {
    placement.close();
  });
  let cachedSkillFingerprint = '';
  let cachedSkills: Awaited<ReturnType<SkillResolver['getPromptSkillListing']>> = [];
  const opfs =
    storageBackend === 'opfs' && durability === 'exclusive-append'
      ? await opfsChatsDirectory(provide.projectStorage.providerBasePath)
      : undefined;
  const gatewayOptions = {
    baseUrl: provide.gatewayBaseUrl,
    /* The project every receipt from this worker attributes to: the id `GET /v1/projects` lists. */
    projectId: agentProject,
    model: provide.model,
    /* A prompt or tool text change under another release is a `definitions` prefix break, not a mode change. */
    release: hostBuildOf(provide.release),
    hostLabels: browserHostLabels(provide.release),
  };
  /* T3: set as a release drains. A new start is refused HOST_CLOSED; another tab that forwarded it keeps it for this
   * host's release or a successor (M2, C11). */
  let draining = false;
  /* T10: agent-observability summaries, composed once the launcher whose rows it reads exists. */
  let evidence: HostEvidence | undefined;
  const launcher: AgentLauncher = createAgentLauncher({
    admitting: () => {
      /* A turn being admitted warms the runtime its first tool call uses (WP-12 step 7), and the GeoSpec runner, whose
       * start (its own worker, runtime client and engine) otherwise sits inside the turn's first `test_model` and has
       * run past its bound there (GS-1). The registry lists `test_model` whatever the chat's testing switch says, so
       * every admitted turn may call it; a runner no test uses is released after its idle window. */
      if (!draining) {
        warmRuntime();
        geoSpecClient.warm();
      }
      return !draining;
    },
    onChatQuiescent: (chatId, quiescent) => {
      evidence?.onChatQuiescent(chatId, quiescent);
    },
    /* HA4 (HA0's `claim.refused`): kept as local lifecycle evidence, and reported by the page's chat-read sink. */
    onClaimRefused: (chatId, code) => {
      recordChannelDiagnostic({
        event: 'claim.refused',
        tabId: worker.tabId,
        hostId: provide.hostId,
        projectId: provide.projectId,
        visible: worker.visibility.visible(),
        code,
      });
      const refusal: ForwardedClaimRefusal = { kind: 'claim.refused', chatId, code };
      worker.forwardTelemetry?.(refusal as unknown as Parameters<ForwardEntry>[0]);
    },
    chats: createBrowserChatStore({
      scopeId: chatScopeIdSchema.parse(provide.authority.projectId),
      /* Per incarnation: a released host drains beside its successor in this worker, and M2 never hears its own
       * sender, so each needs its own to hear the other's heartbeats (T3). */
      tabId: agentWorkerIdSchema.parse(`${worker.tabId}/${provide.hostId}`),
      build: agentHostWorkerBuild,
      log:
        opfs === undefined
          ? {
              kind: 'provider',
              fileSystem: {
                exists: async (path) => projectRoot.exists(path),
                readFile: async (path) => projectRoot.readFile(path),
                writeFile: async (path, bytes) => projectRoot.writeFile(path, bytes),
                appendFile: async (path, bytes) => projectRoot.appendFile(path, bytes),
                // The authority fences each append by the length the log last read (D23), so a writer this
                // tab's Web Lock cannot see is refused instead of interleaved.
                appendFileFenced: async (path, bytes, fence) => projectRoot.appendFileFenced(path, bytes, fence),
                unlink: async (path) => projectRoot.unlink(path),
                // The durable rooted bridge owns canonical metadata; log allocation only needs size.
                stat: async (path) => projectRoot.stat(path),
                // The chat's `events/` directory: the other devices' segments the model's history merges in (XD1).
                readdir: async (path) => projectRoot.readdir(path),
              },
              durability,
            }
          : { kind: 'opfs', chats: opfs },
      /* A peer's append storm on this log arrives once per committed changeset (D6, D23). */
      observeLog: createRootedLogObserver(projectRoot),
      visibility: worker.visibility,
    }),
    modelTransport: createGatewayModelTransport({
      ...gatewayOptions,
      billing: {
        /* The page's API origin answers whether a run is funded; an unknown answer refuses the run (I1). */
        deployment: async () => deployment.mode(provide.gatewayBaseUrl),
        /* A funded run checks an attempt's account against the page's (W11 GI-Q6). */
        principal: () => provide.principal,
      },
    }),
    /* The page's session cookie funds a browser turn; there is no pairing to lose. The page names its account. */
    credential: () => ({ mode: 'session', principal: provide.principal }),
    systemPrompt: provide.systemPrompt,
    systemPromptBlocks: provide.systemPromptBlocks,
    model: provide.model,
    toolRegistry,
    ...(worker.delays === undefined ? {} : { delays: worker.delays }),
    turnPlacement,
    clientContext: async () => {
      const discovered = await skillResolver.getPromptSkillListing();
      const fingerprint = JSON.stringify(
        discovered.map((skill) => [skill.name, skill.description, skill.fingerprint ?? '']),
      );
      if (fingerprint !== cachedSkillFingerprint) {
        cachedSkillFingerprint = fingerprint;
        cachedSkills = discovered;
      }
      return {
        skills: cachedSkills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.fingerprint ? { fingerprint: skill.fingerprint } : {}),
        })),
      };
    },
  });
  /* Only for a signed-in account; the server's answer, never this flag, decides whether anything is sent. */
  if (provide.principal !== undefined) {
    /* The route's key names the working copy whose queues these are, and the API knows its project id: the row's own,
     * which the project storage carries beside the route's key (W7), read as one pair (I15). */
    const { workingCopyId: routeId, projectId } = workingCopyKeysSchema.parse({
      workingCopyId: provide.authority.projectId,
      projectId: provide.projectStorage.projectId,
    });
    evidence = createWorkerEvidence({
      apiBaseUrl: provide.gatewayBaseUrl.replace(/\/+$/u, ''),
      principal: provide.principal,
      projectId,
      workingCopyId: routeId,
      hostBuild: hostBuildOf(provide.release),
      readEvents: async (input) => launcher.readEvents(input),
    });
    opened(() => evidence?.close());
  }
  const stopDeploymentRefresh = keepDeploymentFresh(deployment, provide.gatewayBaseUrl, worker);
  opened(stopDeploymentRefresh);
  const channels = new Set<ReturnType<typeof serveAgentChannel>>();

  return {
    hostId: provide.hostId,
    needsRebridge: placement.needsRecovery,
    stoppability: (chatId) => launcher.stoppability(chatId),
    presented: (chatId, runId, at) => {
      evidence?.onPresented(chatId, runId, at);
    },
    rated: async (rating) => (evidence === undefined ? ratingAnswerWithoutEvidence(provide) : evidence.rate(rating)),
    connect: (port) => {
      const channel = serveAgentChannel(port, launcher, {
        build: agentHostWorkerBuild,
        keepaliveInterval,
        sessionKey: `agent-host:${provide.hostId}`,
      });
      channels.add(channel);
      channel.onClose(() => {
        channels.delete(channel);
      });
    },
    rebridge: async (ports) => {
      let next: Awaited<ReturnType<typeof openProjectBridges>>;
      try {
        if (revisionsSlot !== undefined && ports.revisionsPort === undefined) {
          throw Object.assign(new Error('The replacement revision reader is not available.'), {
            code: 'REVISIONS_UNAVAILABLE',
          });
        }
        next = await openProjectBridges(ports);
      } catch (error) {
        /* A failed rebridge keeps the bridges the host has, and closes every port it was sent (W6.r1 round 4). */
        closeProvidedPorts(ports);
        // Opening the new placement may already have fenced the prior session at the root.
        if (ports.placementPort !== undefined) {
          placement.invalidate();
        }
        throw error;
      }
      const replaced = [
        [fileSystemSlot, fileSystemSlot.swap(next.fileSystem)],
        [projectRootSlot, projectRootSlot.swap(next.projectRoot)],
      ] as const;
      if (ports.revisionsPort !== undefined && revisionsSlot !== undefined) {
        revisionsSlot.retire(revisionsSlot.swap(createPortRevisionsClient(ports.revisionsPort)));
      } else {
        ports.revisionsPort?.close();
      }
      if (ports.placementPort !== undefined) {
        placement.replace(placementConnection(ports.placementPort));
      }
      if (ports.computeStorePort !== undefined && computeConnection !== undefined) {
        computeConnection.rebind(ports.computeStorePort);
      } else {
        ports.computeStorePort?.close();
      }
      /* A parameter actor watches the root it opened on; each reopens on the new one when next asked for. */
      for (const actor of parameterActors.values()) {
        actor.send({ type: 'close' });
      }
      parameterActors.clear();
      for (const [slot, proxy] of replaced) {
        slot.retire(proxy);
      }
    },
    drain: async (signal) => {
      /* Nothing new is admitted here: no stream is served, the registry routes no connect to a released host, and the
       * launcher refuses a new start, from any tab. */
      diagnose('host.released');
      draining = true;
      for (const channel of channels) {
        channel.dispose('project host released');
      }
      channels.clear();
      /* Every run the launcher admitted, whichever tab sent it, re-read until a pass adds none: one admitted while the
       * last pass followed is followed too (W6.r1 round 4). */
      const ended = new Promise<undefined>((resolve) => {
        signal.addEventListener('abort', () => {
          resolve(undefined);
        });
      });
      let followed = '';
      while (!signal.aborted) {
        /* Only answered admissions: a refused or failed one is gone before its answer settles (W6.r1 round 5). */
        // oxlint-disable-next-line no-await-in-loop -- each pass reads the runs the one before it could not see.
        const runs = await Promise.race([launcher.admittedRuns(), ended]);
        if (runs === undefined) {
          return;
        }
        const pass = JSON.stringify([...runs].map(([chatId, runIds]) => [chatId, [...runIds]]));
        if (pass === followed) {
          return;
        }
        followed = pass;
        // oxlint-disable-next-line no-await-in-loop -- each pass follows what the one before it could not see.
        await Promise.all(
          [...runs].map(async ([chatId, runIds]) => {
            // oxlint-disable-next-line no-empty-pattern -- only the follow's end matters.
            for await (const {} of followChat(launcher.read, chatId, {
              signal,
              until: runsEnded(runIds),
            })) {
              /* Each batch moves the ledger; `until` ends the follow once the runs have ended. */
            }
          }),
        );
      }
    },
    close: async () => {
      diagnose('host.closed');
      stopDeploymentRefresh();
      evidence?.close();
      for (const channel of channels) {
        channel.dispose('project host closed');
      }
      channels.clear();
      const failures: unknown[] = [];
      await launcher.close().catch((error: unknown) => {
        failures.push(error);
      });
      failures.push(...(await closeParameterActors(parameterActors)));
      await geoSpecClient.close().catch((error: unknown) => {
        failures.push(error);
      });
      imageService.dispose();
      revisionsSlot?.close();
      placement.close();
      /* Its visibility and composer-focus subscriptions too, not only the runtime. */
      stopRuntime();
      computeConnection?.dispose();
      fileSystemSlot.close();
      projectRootSlot.close();
      if (failures.length > 0) {
        throw new AggregateError(failures, 'The project host could not release every resource.');
      }
    },
  };
};
