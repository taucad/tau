import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CadAgentConfig, ToolSelection } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ChatMode } from '@taucad/chat/constants';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { useCookie } from '#hooks/use-cookie.js';
import { useFeatureState } from '#flags/use-feature.js';
import { usePersonRecord } from '#preferences/use-person-record.js';
import { personFieldFromProfile } from '@taucad/preferences';
import { useChatSnapshot } from '#hooks/use-chat-snapshot.js';
import { useContextPayload } from '#hooks/use-context-payload.js';
import { chatTestingEnabledDefault, cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { isBrowserAgentHostProviderKind, probeBrowserAgentHostCapability } from '#services/agent-host-client.js';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { getProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import { useOptionalFileManager } from '#hooks/use-file-manager.js';
import { useProject } from '#hooks/use-project.js';
import {
  readRootedBridgeCapabilities,
  waitForRootedBridgeOpener,
} from '#providers/chat-workspace-authority-provider.js';
import type { StorageDurabilityClass } from '@taucad/agent-host';
import {
  hostDirectoryOutage,
  hostPlacementsIncomplete,
  listAgentHostPlacements,
  onLoopbackAgentHostsChanged,
} from '#lib/agent-host-placement.js';
import { loopbackHostIdPrefix } from '@taucad/chat-ui/utils/chat-execution';
import type { AgentHostPlacementTarget } from '#lib/agent-host-placement.js';
import { unknownIconId } from '@taucad/ui-kit/icons/svg-icon';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/** How old a complete listing gets before a surface that shows it lists again; main's own listing age. */
const placementListingAgeMilliseconds = 60_000;

/**
 * Whether this project can host the agent log, as three distinct states.
 *
 * `pending` is not `unsupported`. Collapsing the two is what broke the
 * operator's primary flow: the seeded first turn dispatches at chat load,
 * before the asynchronous capability probe resolves, and a hook that reported
 * "unavailable" while still probing silently downgraded that turn to the API
 * coordinator. With the API placement retired there is nothing to downgrade
 * to, so the distinction is load-bearing: a dispatch **waits** for `pending`
 * to settle and refuses with the recorded reason on `unavailable`.
 *
 * @public
 */
export type BrowserAgentHostProjectAvailability =
  | Readonly<{ status: 'pending' }>
  | Readonly<{ status: 'available'; durability: StorageDurabilityClass; caveat?: string }>
  | Readonly<{ status: 'unavailable'; reason: string }>;

const pendingAvailability: BrowserAgentHostProjectAvailability = { status: 'pending' };

/** `ResolvedModel.provider` falls back to this sentinel until the catalog loads. */
const isModelResolved = (providerKind: string): boolean => providerKind !== unknownIconId;

/* eslint-disable @typescript-eslint/naming-convention -- the keys are the host's own capability-probe codes. */
/** Capability-probe codes rendered as the reason the user reads. */
const capabilityReasons = {
  WORKER_UNAVAILABLE: 'This browser can’t run the Tau agent.',
  WEB_LOCKS_UNAVAILABLE: 'This browser can’t run the Tau agent.',
  BROADCAST_CHANNEL_UNAVAILABLE: 'This browser can’t run the Tau agent.',
  STORAGE_NOT_WRITABLE:
    'The Tau agent can’t save its work in this project’s storage. Check that Tau can write to this project’s folder.',
  SYNC_ACCESS_HANDLE_UNAVAILABLE: 'This browser can’t run the Tau agent.',
} as const;
/* eslint-enable @typescript-eslint/naming-convention -- back to Tau-authored names. */

/** Upper bound on waiting for a capability probe before a dispatch refuses. Milliseconds. */
const availabilityWaitTimeout = 20_000;

const resolvedAvailability = new Map<string, BrowserAgentHostProjectAvailability>();
type AvailabilityWaiter = (availability: BrowserAgentHostProjectAvailability) => void;
const availabilityWaiters = new Map<string, Set<AvailabilityWaiter>>();

/**
 * One availability book, keyed by *placement*: a project's browser host and a
 * daemon it could also run on answer different questions and settle at
 * different times, so they cannot share a slot.
 */
const availabilityKey = (projectId: WorkingCopyId | undefined, hostId?: AgentHostId): string =>
  `${projectId ?? ''}:${hostId ?? 'browser'}`;

/**
 * Whether the pairing directory is what describes this placement. Only a paired
 * device is: this computer, the page's own origin and a loopback daemon handed
 * over by URL are discovered without it, so its outage — a signed-out `401`
 * included — says nothing about them.
 */
const isPairedHost = (hostId: string | undefined): boolean =>
  hostId !== undefined &&
  hostId !== 'browser' &&
  hostId !== 'desktop' &&
  hostId !== 'origin' &&
  !hostId.startsWith(loopbackHostIdPrefix);

const publishAvailability = (key: string, availability: BrowserAgentHostProjectAvailability): void => {
  resolvedAvailability.set(key, availability);
  const waiters = availabilityWaiters.get(key);
  availabilityWaiters.delete(key);
  for (const waiter of waiters ?? []) {
    waiter(availability);
  }
};

/**
 * The settled availability for one project, waiting out an in-flight probe.
 * Every dispatch resolves through here so no turn is ever placed — or refused —
 * on a probe that has not answered yet.
 *
 * Keyed by project alone, because that is what the probe measures: the
 * filesystem backend's durability class. Whether a *model* has a gateway wire
 * is a synchronous property of the resolved catalog row, and mixing it into
 * this key made the key change under the dispatch — the row reads `unknown`
 * until the catalog loads, so a turn waited on an answer for a key nothing
 * would ever publish.
 *
 * @public
 */
export const awaitAgentHostAvailability = async (
  input: { readonly projectId: WorkingCopyId | undefined; readonly hostId?: AgentHostId | undefined },
  timeout = availabilityWaitTimeout,
): Promise<BrowserAgentHostProjectAvailability> => {
  const key = availabilityKey(input.projectId, input.hostId);
  const settled = resolvedAvailability.get(key);
  if (settled) {
    return settled;
  }
  // A dead directory cannot describe a paired device at all, so refuse with
  // what it said rather than after the timeout.
  const outage = isPairedHost(input.hostId) ? hostDirectoryOutage() : undefined;
  if (outage !== undefined) {
    return { status: 'unavailable', reason: outage };
  }
  return new Promise<BrowserAgentHostProjectAvailability>((resolve) => {
    const waiters = availabilityWaiters.get(key) ?? new Set<AvailabilityWaiter>();
    availabilityWaiters.set(key, waiters);
    const settle = (availability: BrowserAgentHostProjectAvailability): void => {
      globalThis.clearTimeout(probeWaitExpiry);
      waiters.delete(settle);
      resolve(availability);
    };
    const probeWaitExpiry = globalThis.setTimeout(() => {
      waiters.delete(settle);
      resolve({
        status: 'unavailable',
        reason:
          input.hostId === undefined
            ? 'Tau couldn’t get this project ready to run turns in your browser in time.'
            : 'That computer didn’t answer in time.',
      });
    }, timeout);
    waiters.add(settle);
  });
};

/**
 * The settled browser-host availability for one project.
 *
 * @param projectId - The active project, or `undefined` outside a project route.
 * @param timeout - Upper bound before the wait resolves as unavailable.
 * @returns The settled availability.
 * @public
 */
export const awaitBrowserAgentHostAvailability = async (
  projectId: WorkingCopyId | undefined,
  timeout = availabilityWaitTimeout,
): Promise<BrowserAgentHostProjectAvailability> => awaitAgentHostAvailability({ projectId }, timeout);

/** Test-only reset of the module-level probe publication. @internal */
export const resetBrowserAgentHostAvailability = (): void => {
  resolvedAvailability.clear();
  availabilityWaiters.clear();
};

/**
 * Resolve agent-host availability for the active project and model.
 *
 * Mount this wherever a turn can dispatch, not only where the agent selector
 * renders: it owns the probe whose answer `awaitBrowserAgentHostAvailability`
 * hands to every dispatch.
 */
export const useBrowserAgentHostProjectAvailability = (providerKind: string): BrowserAgentHostProjectAvailability => {
  const { routeKey } = useProject({ enableNoContext: true }) ?? {};
  // Optional: chat surfaces outside a project route render without a
  // FileManagerProvider; there is no filesystem to probe there yet.
  const fileManager = useOptionalFileManager();
  const fileManagerRef = fileManager?.fileManagerRef;
  const syncProjectRoots = fileManager?.workspace.syncProjectRoots;
  const key = availabilityKey(routeKey);
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly availability: BrowserAgentHostProjectAvailability;
  }>();

  useEffect(() => {
    if (routeKey === undefined || fileManagerRef === undefined || syncProjectRoots === undefined) {
      // Prerequisites are still mounting — genuinely pending, never a refusal.
      return;
    }
    let active = true;
    const settle = (availability: BrowserAgentHostProjectAvailability): void => {
      publishAvailability(key, availability);
      // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- effect cleanup can run while the capability probe awaits
      if (active) {
        setResolved({ key, availability });
      }
    };
    const resolve = async (): Promise<void> => {
      try {
        const storage = await getProjectFileSystemConfig(routeKey);
        await syncProjectRoots();
        const { openFileSystemBridge, rootDirectory } = await waitForRootedBridgeOpener(fileManagerRef);
        if (!storage) {
          throw new Error('The active project filesystem is unavailable.');
        }
        /* A capability probe of the checkout's own provider (G6). */
        const capabilities = await readRootedBridgeCapabilities(() =>
          openFileSystemBridge(rootDirectory, 'working-copy'),
        );
        if (!capabilities.writable || !capabilities.durability) {
          throw new Error('The active project filesystem is not writable or did not declare durability.');
        }
        const report = await probeBrowserAgentHostCapability({ durability: capabilities.durability });
        settle(
          report.supported
            ? {
                status: 'available',
                durability: capabilities.durability,
                ...(capabilities.durability === 'ephemeral'
                  ? { caveat: 'Non-recoverable after this browser session ends' }
                  : {}),
              }
            : { status: 'unavailable', reason: capabilityReasons[report.reason] },
        );
      } catch (error) {
        settle({
          status: 'unavailable',
          reason:
            error instanceof Error ? error.message : 'Tau can’t save this chat’s turns in this project’s storage.',
        });
      }
    };
    void resolve();
    return () => {
      active = false;
    };
  }, [fileManagerRef, key, routeKey, syncProjectRoots]);

  const project = resolved?.key === key ? resolved.availability : pendingAvailability;
  // A model whose catalog row has not loaded yet reads as an unknown provider.
  // That is pending too — refusing it would refuse every turn dispatched
  // before `GET /v1/models` answers, the seeded first turn among them.
  if (project.status !== 'available') {
    return project;
  }
  if (!isModelResolved(providerKind)) {
    return pendingAvailability;
  }
  return isBrowserAgentHostProviderKind(providerKind)
    ? project
    : {
        status: 'unavailable',
        reason: `Tau cannot run the ${providerKind} provider wire in your browser. Pick a different model.`,
      };
};

/**
 * Discover every daemon this page could place a turn on, and publish each one's
 * availability into the same book a dispatch waits on.
 *
 * Ladder discovery, not a dial: rung 1 answers a same-origin descriptor and
 * rung 2 answers the pairing list, both cheap. The socket itself is opened at
 * dispatch, where a refusal is a typed `AgentHostPlacementError` on the chat
 * banner rather than a row that quietly greys out.
 *
 * A listing that is incomplete or holds a refused agent is listed again on the
 * next look — window focus, or `refresh` from a surface that shows it — since
 * the person fixes a refusal outside Tau and only a fresh listing carries the
 * fix to a window already open. `refresh` also lists again a complete listing
 * older than a minute, because a CLI updated outside Tau offers new models. On
 * the desktop, main says when its agents changed, and this lists again then.
 * The host bounds what a re-listing costs.
 *
 * @returns The discovered targets, whether discovery is still running, and `refresh`.
 * @public
 */
export const useAgentHostPlacements = (): {
  readonly targets: readonly AgentHostPlacementTarget[];
  readonly loading: boolean;
  /** List again if the current listing is incomplete, holds a refused agent, or is older than a minute. */
  readonly refresh: () => void;
} => {
  const { routeKey } = useProject({ enableNoContext: true }) ?? {};
  const [state, setState] = useState<{
    readonly targets: readonly AgentHostPlacementTarget[];
    readonly loading: boolean;
  }>({ targets: [], loading: true });
  const rediscoverIfStaleRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let active = true;
    let listed: readonly AgentHostPlacementTarget[] = [];
    let latestListing = 0;
    let listedAt = Infinity;
    const discover = async (): Promise<void> => {
      latestListing += 1;
      const listing = latestListing;
      const targets = await listAgentHostPlacements().catch(() => []);
      if (listing !== latestListing) {
        /* A newer listing started since, and it reads what changed. */
        return;
      }
      listed = targets;
      listedAt = Date.now();
      for (const target of targets) {
        publishAvailability(
          availabilityKey(routeKey, target.hostId),
          target.online
            ? { status: 'available', durability: 'exclusive-append' }
            : { status: 'unavailable', reason: `${target.label} is offline.` },
        );
      }
      // Waiters registered before the directory answered — the seeded first
      // turn among them — are settled here; later dispatches read the outage
      // directly. `availabilityKey` names the browser probe's slot `:browser`,
      // and that one is another probe's to publish.
      const outage = hostDirectoryOutage();
      if (outage !== undefined) {
        for (const key of [...availabilityWaiters.keys()].filter((waiting) =>
          isPairedHost(waiting.slice(waiting.indexOf(':') + 1)),
        )) {
          publishAvailability(key, { status: 'unavailable', reason: outage });
        }
      }
      if (active) {
        setState({ targets, loading: false });
      }
    };
    void discover();
    /* A listing that lost a source is missing rows, not reporting their
     * absence, and a refused agent may since have been fixed — so the next
     * time the window is looked at, ask again. */
    const rediscoverIfStale = (): void => {
      if (
        hostPlacementsIncomplete() ||
        listed.some((target) => target.externalAgents?.some((agent) => agent.refusal !== undefined))
      ) {
        void discover();
      }
    };
    rediscoverIfStaleRef.current = () => {
      if (Date.now() - listedAt >= placementListingAgeMilliseconds) {
        void discover();
      } else {
        rediscoverIfStale();
      }
    };
    globalThis.addEventListener('focus', rediscoverIfStale);
    /* A daemon handed to this page (X54) is a new row: list again. */
    const stopListening = onLoopbackAgentHostsChanged(() => {
      void discover();
    });
    const stopHearingAgents = desktopBridge()?.onExternalAgentsChanged?.(() => {
      void discover();
    });
    return () => {
      active = false;
      stopHearingAgents?.();
      rediscoverIfStaleRef.current = () => undefined;
      globalThis.removeEventListener('focus', rediscoverIfStale);
      stopListening();
    };
  }, [routeKey]);

  const refresh = useCallback(() => {
    rediscoverIfStaleRef.current();
  }, []);

  return useMemo(() => ({ ...state, refresh }), [state, refresh]);
};

/**
 * What Tau's own agent is told about the person this turn: the setup answers' `person` field, only while the
 * onboarding surface is on, the "Use my setup answers" switch is on (it is by default) and the answers say something.
 * An external agent's turn never carries one.
 *
 * @param executionKind - Who runs the turn.
 * @returns The field, or `undefined`.
 */
const usePersonField = (executionKind: CadAgentConfig['execution']['kind']): CadAgentConfig['person'] => {
  /* Only a known `on` shares the person: a turn sent before PostHog answers carries no personal field. */
  const isOnboardingEnabled = useFeatureState('onboarding') === 'on';
  const [isPersonShared] = useCookie(cookieName.chatCtxPerson, true);
  const { profile } = usePersonRecord();
  if (!isOnboardingEnabled || !isPersonShared || executionKind !== 'tau') {
    return undefined;
  }
  return personFieldFromProfile(profile) satisfies CadAgentConfig['person'];
};

/**
 * Assemble the per-request CAD agent config from the producer hooks that own
 * each individual field.
 *
 * This is the **single source of truth** for "what does the CAD agent need to
 * run this turn" on the UI side. The focused chat's `ChatTurnHost` mounts it
 * once; UI submit sites use the chat client without re-reading these producer
 * hooks. Adding a new field on the CAD agent is a single edit here, plus
 * the matching addition on `cadAgentConfigSchema`.
 *
 * Returns the **input** shape (`z.input<typeof cadAgentConfigSchema>`):
 * `snapshot` and `contextPayload` are truly optional both on the wire and in
 * the parsed type — assembling them as `undefined` propagates straight through
 * the API without a sentinel collapse.
 *
 * @public
 */
export const useCadAgentConfig = (): CadAgentConfig => {
  const {
    execution: { execution },
    kernel: { preference, kernelId, unavailableKernel },
    model: { model },
  } = useChatComposer();
  // Mounted for its effect, never to rewrite the execution. Capability gates a
  // dispatch (`awaitBrowserAgentHostAvailability`); it must therefore be probed
  // wherever a turn can dispatch, not only where the agent selector happens to
  // render — the seeded first turn fires with no selector on screen.
  useBrowserAgentHostProjectAvailability(model.provider.id);
  const mode = useChatSelector((state) => state.draftMode as ChatMode);
  const toolChoice = useChatSelector((state) => state.draftToolChoice as ToolSelection);
  const [testingEnabled] = useCookie(cookieName.chatTestingEnabled, chatTestingEnabledDefault);
  const snapshot = useChatSnapshot(preference);
  const contextPayload = useContextPayload();
  const person = usePersonField(execution.kind);

  return {
    profile: 'cad',
    execution,
    /* A picked kernel this host cannot run falls back to the one the composer shows (the fallback notice). */
    kernel: preference !== 'auto' && unavailableKernel !== undefined ? kernelId : preference,
    mode,
    toolChoice,
    testingEnabled,
    snapshot,
    contextPayload,
    ...(person === undefined ? {} : { person }),
  };
};
