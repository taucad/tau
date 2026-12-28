/**
 * The session's host connector as actor logic (app state orchestration charter D4, D8, I5; plan § 4 A7a; inventory
 * rows S2, S32).
 *
 * Every live project publishes one read connector to the chat store, even without a focused chat. Today the session
 * binding (`routes/w.$workspace.$project/project-live-sessions.tsx`) publishes it from an effect whose inputs come
 * from four React hooks mirrored into a ref. This module is the same connector with no React, for the session child
 * `hostConnector` that A7b invokes:
 *
 * - it is published while the file manager has a worker and is `ready`, withdrawn when either stops holding, and
 *   published again when the worker changes (the effect's `client` and `viewsReady` dependencies);
 * - each chat's placement on this device (its stored execution, else the default) decides which host a connect
 *   reaches: the host that takes its commands and `attach` and streams its live overlay. A chat whose files this
 *   device holds is read from the file, not through here (HA-I1); only a remote placement's read still is. A
 *   connect routed `inPage` reaches this build's own host whatever the records say (HA-I5). Connecting never issues
 *   Start or acquires an SDK session;
 * - the filesystem bridge, the revision session port and the compute store port are read from the file-manager
 *   actor when a chat attaches (row S2);
 * - the default execution, model resolution, the default kernel, the testing cookie and compute reuse are read from
 *   `choices` when a chat attaches, as the ref is read today (row S32);
 * - the browser agent host's project lease is taken by the first browser attach and released when the actor stops.
 *
 * The chat store, the `choices` read and the root synchronisation are ports. The chat store is the app runtime's (A2);
 * `choices` is the runtime child A6a built; root synchronisation is the session file manager's own, which the session's
 * `fileManager` child builds beside it and hands the session in the invoke input (A7b), never through its context
 * (D4). Ports live in this closure. The session loads this module lazily (D5): the entry graph never reaches it.
 *
 * @module
 */
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { readStored } from '@taucad/ids';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { createActor, createCallbackLogic, setup } from 'xstate';
import { Topic } from '@taucad/events';
import type { ActorOptions, ActorRefFrom, AnyActorLogic, CallbackActorLogic } from 'xstate';
import { createDaemonAgentHostTransport } from '@taucad/chat-ui/services/daemon-agent-host-client';
import { isKernelId, isKernelPreference } from '@taucad/types/constants';
import type { KernelId } from '@taucad/types/constants';
import { isKernelAvailable } from '#constants/available-kernel-configurations.js';
import { ENV } from '#environment.config.js';
import { daemonPlacementOf, onAgentHostSocketClose } from '#lib/agent-host-placement.js';
import type { AgentHostSocketClose } from '#lib/agent-host-placement.js';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { dialExecutionHost, agentHostClientConfig } from '#chat-clients/_internal/turn-body.js';
import { getProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import { createUiRuntimeConfig } from '#runtime/ui-runtime.config.js';
import { readRootedBridgeCapabilities } from '#providers/chat-workspace-authority-provider.js';
import {
  createAgentHostClient,
  createBrowserAgentHostClient,
  noteBrowserRunPresented,
  noteBrowserRunRated,
  onBrowserAgentHostOpened,
  readBrowserRunStoppability,
  retainBrowserAgentHostProject,
} from '#services/agent-host-client.js';
import type { ChatSessionStore, HostRoute } from '#services/chat-session-store.js';
import type { ChatRatings, RatingAnswer, RatingDelivery } from '#services/chat-rating.js';
import { resolveCatalogModel } from '#hooks/use-models.js';
import type { fileManagerMachine } from '#machines/file-manager.machine.js';
import type { ProjectChoices } from '#runtime/choices.js';
import { hostChatIdOf } from '#services/agent-chat-id.js';
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';

/** The checkout a page's own agent host works in: the live one. */
const liveCheckout = checkoutIdSchema.parse('live');

/**
 * The chat-store calls the connector makes. A2 makes the store a runtime child; tests pass a fake. A store without
 * `ratings` has no rating to deliver.
 */
export type HostConnectorChatStore = Pick<ChatSessionStore, 'publishProjectHostConnector' | 'getChatHostSettings'> &
  Readonly<{ ratings?: Pick<ChatRatings, 'publishDelivery'> }>;

/** The ports the connector reads. A7b supplies the real ones. */
export type HostConnectorPorts = Readonly<{
  chatSessions: HostConnectorChatStore;
  /** The current choices, read when a chat attaches: `choices` as the app runtime last reported it. */
  choices: () => ProjectChoices;
  /** Where a failure in a teardown goes, so the session is not faulted by a cleanup (D23). */
  reportFault: (error: unknown) => void;
  /** The app runtime's clock, which bounds each host's rating answer (I15); the default clock outside one. */
  clock?: ActorOptions<AnyActorLogic>['clock'];
}>;

/** One session's connector. */
export type HostConnectorInput = Readonly<{
  routeKey: WorkingCopyId;
  fileManagerRef: ActorRefFrom<typeof fileManagerMachine>;
  /** Synchronise this tab's project roots with the worker before a browser host attaches (the facade's own call). */
  syncProjectRoots: () => Promise<void>;
}>;

/** `hostConnector` takes no events. */
export type HostConnectorEvent = Readonly<{ type: 'never' }>;

export type HostConnectorLogic = CallbackActorLogic<HostConnectorEvent, HostConnectorInput>;

/** The callback a `hostConnector` child runs, for a composition that loads this module lazily (D5). */
export type HostConnectorCallback = (params: Readonly<{ input: HostConnectorInput }>) => () => void;

/**
 * How long a host may take to answer a rating before it counts as `pending` and is delivered again later. Well above
 * the reporter's 30 s drain bound: a rating waits behind a running drain and then a grant read before it is held.
 */
const ratingAnswerTimeoutMilliseconds = 90_000;

/** The rating answer bound as an `after` on the session's clock (charter I15), not a page timer: final once it passes. */
const ratingAnswerBoundMachine = setup({}).createMachine({
  id: 'ratingAnswerBound',
  initial: 'waiting',
  states: {
    waiting: { after: { [ratingAnswerTimeoutMilliseconds]: { target: 'unanswered' } } },
    unanswered: { type: 'final' },
  },
});

/**
 * The concrete kernel a live session runs: a stored manual preference wins; a row without one keeps its concrete
 * kernel, which behaves as Auto with that owner would, since this connector carries no snapshot facts to route on
 * (blueprint D2).
 */
const liveSessionKernel = ({
  stored,
  fallback,
}: Readonly<{
  stored: Readonly<{ activeKernel?: string; kernelPreference?: string }> | undefined;
  fallback: KernelId;
}>): KernelId => {
  const preference = stored?.kernelPreference;
  if (isKernelPreference(preference) && preference !== 'auto' && isKernelAvailable(preference)) {
    return preference;
  }
  const legacy = stored?.activeKernel;
  return legacy !== undefined && isKernelId(legacy) && isKernelAvailable(legacy) ? legacy : fallback;
};

/**
 * The `hostConnector` callback over its ports.
 *
 * @param ports - The chat store, the `choices` read and the fault report.
 * @returns The callback a `hostConnector` child runs until it stops.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One connector: its publication and its lease share the closure.
export const hostConnectorCallback =
  (ports: HostConnectorPorts): HostConnectorCallback =>
  ({ input }) => {
    const { routeKey, fileManagerRef, syncProjectRoots } = input;
    const { chatSessions } = ports;
    let browserHostRelease: (() => void) | undefined;

    const publish = (): (() => void) => {
      let connectorActive = true;
      /* This connector's copy's chat (audit row 22): another copy of the project may hold the same chat id. */
      const connect = async (chatId: ChatId, route?: HostRoute) => {
        const stored = await chatSessions.getChatHostSettings({ routeKey, chatId }, route);
        const choices = ports.choices();
        const execution = stored?.activeExecution ?? choices.defaultExecution;
        const daemonHostId = daemonPlacementOf(execution);
        if (daemonHostId !== undefined) {
          /* The daemon socket's own close codes, which the read loop maps to R6 (HA3). */
          const closes = new Topic<AgentHostSocketClose>({ name: 'hostConnector.daemonSocketCloses' });
          const dial = async () => {
            const channel = await dialExecutionHost(execution, routeKey);
            onAgentHostSocketClose(channel, (info) => {
              closes.emit(info);
            });
            return channel;
          };
          return {
            ...createAgentHostClient(createDaemonAgentHostTransport(dial)),
            placement: { hostId: daemonHostId },
            onClose: (handler: (info: AgentHostSocketClose) => void) => closes.subscribe(handler),
          };
        }
        if (execution.kind !== 'tau') {
          throw new Error(`Chat ${chatId} has no readable host placement.`);
        }
        const kernel = liveSessionKernel({ stored, fallback: choices.defaultKernel });
        const config = await getProjectFileSystemConfig(routeKey);
        if (config === undefined) {
          throw new Error(`Project ${routeKey} has no filesystem configuration.`);
        }
        const projectStorage =
          config.backend === 'memory'
            ? {
                projectId: config.projectId,
                backend: config.backend,
                storageRootKey: config.storageRootKey,
                providerBasePath: config.providerBasePath,
              }
            : config.backend === 'webaccess'
              ? {
                  projectId: config.projectId,
                  backend: config.backend,
                  workspaceId: config.workspaceId,
                  providerBasePath: config.providerBasePath,
                }
              : { projectId: config.projectId, backend: config.backend, providerBasePath: config.providerBasePath };
        await syncProjectRoots();
        const openProjectRootBridge = () => {
          const { openFileSystemBridge, rootDirectory } = fileManagerRef.getSnapshot().context;
          if (openFileSystemBridge === undefined) {
            throw new Error('The project filesystem bridge is unavailable.');
          }
          return openFileSystemBridge(rootDirectory, 'working-copy');
        };
        const capabilities = await readRootedBridgeCapabilities(openProjectRootBridge);
        if (!capabilities.writable || !capabilities.durability) {
          throw new Error('The project filesystem cannot hold a readable host log.');
        }
        const openRevisionSession = (kind: 'placement' | 'reader') => () =>
          fileManagerRef.getSnapshot().context.openRevisionSessionPort?.(kind, routeKey);
        if (!connectorActive) {
          throw new Error(`Project ${routeKey}'s host connector closed before chat ${chatId} attached.`);
        }
        /* Resolved against the catalog as it is now, as `resolveModel` reads the query cache at call time. */
        const { modelCatalog } = ports.choices();
        const resolvedModel = resolveCatalogModel(
          execution.model,
          modelCatalog.status === 'loaded' ? modelCatalog.models : undefined,
        );
        const options = {
          openFileSystemBridge: openProjectRootBridge,
          openProjectRootBridge,
          openRevisionsPort: openRevisionSession('reader'),
          openPlacementPort: openRevisionSession('placement'),
          computeMode: choices.computeReuseMode,
          openComputeStorePort: () => {
            const opener = fileManagerRef.getSnapshot().context.openComputeStorePort;
            if (opener === undefined) {
              throw new Error('The project compute authority is unavailable.');
            }
            return opener(routeKey);
          },
          projectStorage,
          durability: capabilities.durability,
          authority: { projectId: routeKey, workspaceId: liveCheckout },
          gatewayBaseUrl: ENV.TAU_API_URL,
          ...agentHostClientConfig({
            agent: {
              profile: 'cad',
              execution,
              kernel,
              mode: 'agent',
              toolChoice: 'auto',
              testingEnabled: choices.testingEnabled,
            },
            chatId,
            resolvedModel,
          }),
          runtimeConfig: createUiRuntimeConfig(ENV),
        } as const;
        const hostClient = createBrowserAgentHostClient(options);
        browserHostRelease ??= retainBrowserAgentHostProject(options);
        return { ...hostClient, placement: { hostId: daemonHostId } };
      };
      const unpublish = chatSessions.publishProjectHostConnector(routeKey, connect, {
        /* Where `connect` would dial now, read as `connect` reads it, so a command can ride the chat's attachment when
         * that attachment is on the same host (WP-12 step 6); `undefined` when `connect` would refuse. */
        placement: async (chatId) => {
          const stored = await chatSessions.getChatHostSettings({ routeKey, chatId });
          const execution = stored?.activeExecution ?? ports.choices().defaultExecution;
          const daemonHostId = daemonPlacementOf(execution);
          return daemonHostId === undefined && execution.kind !== 'tau' ? undefined : { hostId: daemonHostId };
        },
        stoppability: async (chatId) => {
          const stored = await chatSessions.getChatHostSettings({ routeKey, chatId });
          const execution = stored?.activeExecution ?? ports.choices().defaultExecution;
          const daemonHostId = daemonPlacementOf(execution);
          if (daemonHostId !== undefined) {
            try {
              const channel = await dialExecutionHost(execution, routeKey);
              channel.close();
              return 'stoppable';
            } catch {
              return 'background-window';
            }
          }
          /* A chat stored under an id the agent host refuses has no run a host could hold. */
          const hostChatId = hostChatIdOf(chatId);
          return hostChatId === undefined ? 'background-window' : readBrowserRunStoppability(routeKey, hostChatId);
        },
        /* Only a browser host hears what this page showed (T10); a run on a daemon is not timed. */
        presented: async (chatId, runId, at) => {
          try {
            const stored = await chatSessions.getChatHostSettings({ routeKey, chatId });
            const hostChatId = hostChatIdOf(chatId);
            const storedRunId = readStored(storedRunIdSchema, runId);
            if (
              hostChatId !== undefined &&
              storedRunId !== undefined &&
              daemonPlacementOf(stored?.activeExecution ?? ports.choices().defaultExecution) === undefined
            ) {
              await noteBrowserRunPresented({ projectId: routeKey, chatId: hostChatId, runId: storedRunId, at });
            }
          } catch {
            /* A lost time is only a missing presentation fact. */
          }
        },
      });
      /*
       * Every rating goes to the browser host and, in the desktop app, to the desktop host (LW8), each answering whether
       * it settled it (chat reconnect D11). Each reports one only for a run it observed in its own rows: the chat's
       * current execution may have changed since the rated run ended, and a paired daemon's run is never reported. A
       * host that fails or does not answer is `pending`, so the rating is delivered again when the host next opens.
       */
      const rated: RatingDelivery = async (rating) => {
        /* Bounded: a host that never answers would hold every later rating of the project; its late answer is ignored. */
        const answer = async (deliver: () => Promise<RatingAnswer>): Promise<RatingAnswer> => {
          const bound = createActor(ratingAnswerBoundMachine, ports.clock === undefined ? {} : { clock: ports.clock });
          const unanswered = new Promise<RatingAnswer>((resolve) => {
            bound.subscribe({
              complete: () => {
                resolve('pending');
              },
            });
          });
          bound.start();
          try {
            return await Promise.race([deliver(), unanswered]);
          } catch {
            return 'pending';
          } finally {
            bound.stop();
          }
        };
        const desktop = desktopBridge();
        return Promise.all([
          answer(async () => noteBrowserRunRated({ projectId: routeKey, ...rating })),
          ...(desktop === undefined
            ? []
            : [
                answer(async () => {
                  /* The desktop host is addressed by the copy's route key; the rating's report names the project id
                   * the copy's row holds (project identity W8). */
                  const config = await getProjectFileSystemConfig(routeKey);
                  if (config === undefined) {
                    return 'pending';
                  }
                  return desktop.agentHost.rated({ projectId: config.projectId, routeKey, ...rating });
                }),
              ]),
        ]);
      };
      const ratings = chatSessions.ratings?.publishDelivery(routeKey, rated);
      /* A rating made while no host of the project was open is delivered when one opens. */
      const stopHostOpened =
        ratings === undefined
          ? undefined
          : onBrowserAgentHostOpened((opened) => {
              if (opened.projectId === routeKey) {
                void ratings.redeliver();
              }
            });
      return () => {
        connectorActive = false;
        stopHostOpened?.();
        ratings?.withdraw();
        unpublish();
      };
    };

    /* Published for one worker while the file manager is ready; the binding's effect keys on the client and readiness. */
    let publishedFor: Worker | undefined;
    let withdraw: (() => void) | undefined;
    const follow = (): void => {
      const snapshot = fileManagerRef.getSnapshot();
      const { worker } = snapshot.context;
      const wanted = worker !== undefined && snapshot.matches('ready') ? worker : undefined;
      if (wanted === publishedFor) {
        return;
      }
      const previous = withdraw;
      withdraw = undefined;
      publishedFor = wanted;
      previous?.();
      if (wanted !== undefined) {
        withdraw = publish();
      }
    };

    follow();
    const subscription = fileManagerRef.subscribe({ next: follow, error: () => undefined });

    /* Every step runs even when one throws; a failure is reported, so a teardown never faults the session (D23). */
    return () => {
      for (const step of [
        () => {
          subscription.unsubscribe();
        },
        withdraw,
        browserHostRelease,
      ]) {
        try {
          step?.();
        } catch (error) {
          ports.reportFault(error);
        }
      }
      withdraw = undefined;
      browserHostRelease = undefined;
    };
  };

/**
 * Build the `hostConnector` logic over its ports.
 *
 * @param ports - The chat store, the `choices` read and the fault report.
 * @returns Callback logic that keeps one project's read connector published while its file manager is ready.
 * @public
 */
export const createHostConnectorLogic = (ports: HostConnectorPorts): HostConnectorLogic =>
  createCallbackLogic<HostConnectorEvent, HostConnectorInput>(({ input }) => hostConnectorCallback(ports)({ input }));
