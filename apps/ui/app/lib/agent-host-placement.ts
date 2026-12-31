import { z } from 'zod';
import { Topic } from '@taucad/events';
import { packageVersion } from '@taucad/runtime/metadata';
import { agentChannelPort, createAgentChannelClient } from '@taucad/agent-host/channel-client';
import type { AgentChannelEndpoint } from '@taucad/agent-host/channel-client';
import type { CadAgentExecution } from '@taucad/chat';
import { agentHostIdSchema, desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import { externalAgentDescriptorSchema } from '@taucad/agent-host/wire';
import type { AgentChannelClient } from '@taucad/agent-host';
import type { ExternalAgentDescriptor } from '@taucad/agent-host/wire';
import { createRemoteHostSession, listRemoteHosts, RemoteHostApiError } from '#lib/remote-host-client.js';
import {
  desktopBridge,
  isDesktopTarget,
  nodeHomeRoot,
  onDesktopHostHandOff,
} from '@taucad/files-ui/filesystem/desktop-bridge';
import type { DesktopBridge, DesktopHostHandOff } from '@taucad/files-ui/filesystem/desktop-bridge';
import { getProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import { isServedPage } from '@taucad/files-ui/filesystem/node-host';
import { getComputeReuseMode } from '@taucad/ui-core/lib/compute-reuse-preference';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { loopbackHostIdPrefix } from '@taucad/chat-ui/utils/chat-execution';
import type { AgentModelLists } from '@taucad/chat-ui/utils/new-chat-execution';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { StoredProjectId } from '@taucad/project-core/stored-project-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';

/**
 * The transport ladder for a daemon-placed Tau turn (`agent-host-transports-and-offline.md`, F4).
 *
 * Three rungs are reachable from a page, and only three:
 * - **1 — same origin.** The daemon served this page, so its `/agent` socket is
 *   same-origin and the browser replays the `HttpOnly` cookie the daemon set on
 *   its HTML. Nothing is sent by hand, and no secret ever reaches script.
 * - **2 — relayed.** A paired device, reached through the API's session route.
 *   The browser leg is admitted by the API session cookie; the API relays
 *   frames on to the daemon.
 * - **5 — loopback, by URL.** `ws://127.0.0.1:<port>/agent` from a page on
 *   another origin: Tau Desktop (`app://tau`) or a website the daemon lists.
 *   Admission is a hand-off (ruling X54): `tau open --desktop` (or
 *   `--ui-origin`) gives the page the daemon's origin and a single-use code,
 *   the page redeems the code at the daemon for a session bound to its own
 *   origin, and offers that session as a WebSocket subprotocol. The token never
 *   reaches the page and a URL never carries the session. A loopback daemon
 *   with no redeemed session is still refused, naming how to hand it over.
 *
 * Rungs 3 and 4 (a local CA and a public name) need operator infrastructure and
 * are not client-side placements at all.
 *
 * `in-process` is launcher 2 — the Electron services utility's own launcher,
 * reached over a brokered `MessagePort`. It is not a rung because there is no
 * transport to climb: no origin, no socket, no admission secret.
 */
export type AgentHostPlacementRung = 'in-process' | 1 | 2 | 5;

/**
 * The implicit local Tau-agent placement of this page: Tau Desktop's launcher on the desktop build, the daemon that
 * served this page on a page `tau serve` served, and this page's own worker (`undefined`) anywhere else.
 *
 * A served page is a window on the daemon's folder (served-folder ruling Q1), and that project is on the daemon's
 * disk, so its turns never run in the page's worker (topology research N2): the daemon is to a served page what the
 * in-process launcher is to Tau Desktop.
 *
 * @returns The local host id, or `undefined` for this page's worker.
 * @public
 */
export const localAgentHostId = (): AgentHostId | undefined =>
  isDesktopTarget ? desktopAgentHostId : isServedPage() ? originAgentHostId : undefined;

/**
 * The daemon one execution is placed on, or `undefined` for this page's own
 * worker.
 *
 * The chat owns intent; the device owns placement. A Tau execution with no
 * host, or one that names `desktop` on a build without that launcher, takes
 * this build's local placement: Tau Desktop's in-process launcher there, this
 * page's worker on the web. A chat record never carries a device-relative host
 * (`portableExecutionOf`), so a host here is a paired device, or a daemon this
 * device chose for the chat (`withChatPlacement`, `chatPlacementOf`).
 *
 * An external agent is *always* daemon-placed (`acpAgentExecutionSchema`
 * requires a `hostId`) and keeps the host it names; see
 * {@link unplaceableExecutionReason} for the build that cannot reach it.
 *
 * @param execution - The turn's execution.
 * @returns The host id, or `undefined` for the browser worker.
 * @public
 */
export const daemonPlacementOf = (execution: CadAgentExecution): AgentHostId | undefined => {
  if (execution.kind !== 'tau') {
    return execution.hostId;
  }
  const { hostId } = execution;
  return hostId === undefined || (hostId === desktopAgentHostId && !isDesktopTarget) ? localAgentHostId() : hostId;
};

/** Descriptors by agent id, as of the last discovery pass. */
const discoveredAgents = new Map<string, ExternalAgentDescriptor>();

/** Paired hosts that are cloud hosts, as of the last discovery pass. */
const cloudHostIds = new Set<string>();

/**
 * The model ids each agent lists on each host, as of the last discovery pass: a new function per pass, so it serves as
 * a `useSyncExternalStore` snapshot. `undefined` for an agent no pass has listed.
 */
let listedAgentModels: AgentModelLists = () => undefined;
const listedAgentModelsTopic = new Topic<void>({ name: 'AgentHostPlacement.modelsListed' });

/**
 * What each external agent lists now, for healing a model a new chat inherits (R10).
 *
 * @returns The lookup as of the last discovery pass.
 * @public
 */
export const agentModelListsSnapshot = (): AgentModelLists => listedAgentModels;

/**
 * Call `listener` after each discovery pass, which replaces {@link agentModelListsSnapshot}.
 *
 * @param listener - Called after each pass.
 * @returns The unsubscribe.
 * @public
 */
export const onAgentModelsListed = (listener: () => void): (() => void) => {
  return listedAgentModelsTopic.subscribe(listener);
};

/**
 * The telemetry placement one execution runs on: this page's worker, the
 * desktop launcher, a cloud host, or any other daemon.
 *
 * @param execution - The turn's execution.
 * @returns A bounded `agent_placement` label.
 * @public
 */
export const agentPlacementOf = (execution: CadAgentExecution): 'browser' | 'desktop' | 'daemon' | 'cloud' => {
  const hostId = daemonPlacementOf(execution);
  if (hostId === undefined) {
    return 'browser';
  }
  if (hostId === desktopAgentHostId) {
    return 'desktop';
  }
  return cloudHostIds.has(hostId) ? 'cloud' : 'daemon';
};

/**
 * The product name one external agent goes by (V14).
 *
 * The descriptor's `displayName` is the single source — the per-file name maps
 * that used to spell "Claude Code" and "Codex" in the selector *and* the
 * approval banner are gone — so a surface that has no placement in hand reads
 * it here rather than keeping a third copy.
 *
 * @param agentId - Registry id the execution names.
 * @returns The product name, falling back to the id for an agent no host has described yet.
 * @public
 */
export const externalAgentDisplayName = (agentId: string): string =>
  discoveredAgents.get(agentId)?.displayName ?? agentId;

/**
 * The rung one host id is placed on.
 *
 * @param hostId - The execution's host id.
 * @returns `in-process` for this computer, 1 for this page's origin, 5 for a loopback daemon by URL, else 2.
 * @public
 */
export const placementRungOf = (hostId: AgentHostId): AgentHostPlacementRung => {
  if (hostId === desktopAgentHostId) {
    return 'in-process';
  }
  if (hostId === originAgentHostId) {
    return 1;
  }
  return hostId.startsWith(loopbackHostIdPrefix) ? 5 : 2;
};

/** Every way a placement can fail, as a code the banner can key copy off. @public */
export type AgentHostPlacementErrorCode =
  | 'ORIGIN_NOT_HOSTED'
  | 'HOST_NOT_PAIRED'
  | 'HOST_OFFLINE'
  | 'HOST_NO_AGENT_ROUTE'
  | 'HOST_SESSION_REFUSED'
  | 'HOST_UNREACHABLE'
  | 'RUNG5_NO_ADMISSION'
  /** Launcher 2: main never posted a port, which is how it refuses an ungranted root. */
  | 'DESKTOP_ROOT_NOT_GRANTED'
  /** The desktop build has no browser agent worker to construct; nothing to grant or retry. */
  | 'BROWSER_HOST_UNAVAILABLE'
  /** An external agent pinned to a host this device cannot reach; see {@link unplaceableExecutionReason}. */
  | 'HOST_NOT_ON_THIS_DEVICE'
  /** The daemon that served this page works in a folder that is not this project's; see {@link assertOriginServesProject}. */
  | 'ORIGIN_SERVES_ANOTHER_FOLDER';

/** A placement that could not be established, carrying which rung gave up. @public */
export class AgentHostPlacementError extends Error {
  public readonly code: AgentHostPlacementErrorCode;

  public readonly rung: AgentHostPlacementRung;

  public constructor(code: AgentHostPlacementErrorCode, rung: AgentHostPlacementRung, message: string) {
    super(message);
    this.name = 'AgentHostPlacementError';
    this.code = code;
    this.rung = rung;
  }
}

/**
 * What a daemon says about itself at `GET /.well-known/tau-host` (ruling 3).
 *
 * Served only while the agent capability is on, so a 404 — or a body that fails
 * this parse — means "this origin is not an agent host", never "try again".
 *
 * @public
 */
export const tauHostDescriptorSchema = z.strictObject({
  v: z.literal(1),
  agent: z.literal(true),
  label: z.string().min(1),
  workspaceRoot: z.string().min(1),
  /** External ACP agents this daemon knows about (W4-ACP); absent = Tau runs only. */
  externalAgents: z.array(externalAgentDescriptorSchema).max(16).optional(),
});

/** @public */
export type TauHostDescriptor = z.infer<typeof tauHostDescriptorSchema>;

/** One daemon the page may place a turn on. @public */
export type AgentHostPlacementTarget = {
  readonly hostId: AgentHostId;
  readonly rung: AgentHostPlacementRung;
  readonly label: string;
  /**
   * Absolute directory the host owns. Empty for `desktop`, whose root is a
   * property of the *project* and is therefore resolved at dial time rather
   * than at discovery — see {@link desktopWorkspaceRoot}.
   */
  readonly workspaceRoot: string;
  readonly online: boolean;
  /**
   * External ACP agents this host knows about (W4-ACP). Each becomes its own
   * row in the selector — a refused one as a row that says why it cannot run —
   * and absent or empty means Tau's own runs only.
   */
  readonly externalAgents?: readonly ExternalAgentDescriptor[] | undefined;
  /**
   * Set when this host is a cloud host (launcher 3) and names the project it was
   * provisioned for. A cloud host is a paired device in every other respect —
   * same rung, same offer, same agent channel — so this is presentation, not
   * mechanism: it is how the selector knows to call the row "Cloud" instead
   * of naming a machine the user has never seen.
   */
  readonly cloudProjectId?: StoredProjectId | undefined;
};

/**
 * What this browser can and cannot do, for the cloud placement's auto-offer.
 *
 * @public
 */
export type CloudPlacementProbe = {
  /** An iOS-class device: memory and background limits the browser host cannot work around. */
  readonly iosClass: boolean;
  /** Missing a capability the browser agent host needs to run at all. */
  readonly downlevel: boolean;
};

/**
 * Read this browser's platform constraints.
 *
 * Safari *desktop* deliberately reports neither: PH8 is explicit that the cloud
 * placement exists for detached runs, iOS-class limits and downlevel fallback,
 * and that Safari runs the browser-local host interactively like every other
 * browser. `maxTouchPoints` is what separates the two on Apple, since iPadOS
 * Safari reports itself as a Macintosh.
 *
 * @param navigatorLike - Override, for tests.
 * @returns The probe result.
 * @public
 */
export const probeCloudPlacement = (
  navigatorLike: {
    readonly userAgent?: string;
    readonly maxTouchPoints?: number;
    readonly platform?: string;
  } = (globalThis as { navigator?: Navigator }).navigator ?? {},
): CloudPlacementProbe => {
  const agent = navigatorLike.userAgent ?? '';
  const touchPoints = navigatorLike.maxTouchPoints ?? 0;
  const apple = /iPhone|iPad|iPod/u.test(agent) || (/Macintosh/u.test(agent) && touchPoints > 1);
  return {
    iosClass: apple && touchPoints > 0,
    /* The browser host is a dedicated module worker writing an append-only log:
     * without workers or a storage backend there is nothing to fall back to but
     * a host somewhere else. */
    downlevel: typeof Worker === 'undefined' || typeof WebAssembly === 'undefined',
  };
};

/**
 * Whether a cloud host should be offered *automatically* for this browser.
 *
 * The row itself is always selectable — provisioning is the owner's choice to
 * make — and this decides only whether Tau reaches for it without being asked.
 * It is `false` on Safari desktop by construction (see {@link probeCloudPlacement}).
 *
 * ponytail: the hook has no caller yet. Its consumer is the placement default
 * for a project whose browser host reports `unavailable`, which lives in
 * `use-cad-agent-config.ts` — a file outside this lane's budget.
 *
 * @param probe - Override, for tests.
 * @returns Whether to offer the cloud placement without being asked.
 * @public
 */
export const shouldAutoOfferCloudPlacement = (probe: CloudPlacementProbe = probeCloudPlacement()): boolean =>
  probe.iosClass || probe.downlevel;

/** How long a socket may take to reach `open` before the rung is called dead. Milliseconds. */
const socketOpenTimeout = 8000;
/** How long the loopback probe waits before concluding the request never landed. Milliseconds. */
const loopbackProbeTimeout = 3000;

/**
 * The daemon's `agent` route on one origin. A dial from the page that daemon served names the project's absolute root
 * and id, as Tau Desktop's dial names them to its launcher, and the daemon refuses a root it does not serve before
 * any frame (topology research N8; `agentUpgradeProjectParameters` in `@taucad/host`).
 */
const originAgentSocketUrl = (
  origin: string,
  project?: Readonly<{ workspaceRoot: string; projectId: string }>,
): string => {
  const url = new URL('/agent', origin);
  if (project !== undefined) {
    url.searchParams.set('root', project.workspaceRoot);
    url.searchParams.set('project', project.projectId);
  }
  return url.href.replace(/^http/u, 'ws');
};

/**
 * This page's origin, or `undefined` when there isn't one.
 *
 * `location` is declared non-nullish by the DOM lib but is genuinely absent in
 * a Node test and reads the literal string `'null'` on an opaque origin —
 * neither of which can host a same-origin upgrade.
 */
const pageOrigin = (): string | undefined => {
  const origin = (globalThis as { location?: Location }).location?.origin;
  return origin === undefined || origin === 'null' ? undefined : origin;
};

/**
 * Read one origin's daemon descriptor.
 *
 * @param origin - The origin to ask.
 * @param options - Optional `fetch` and cancellation.
 * @returns The descriptor, or `undefined` when that origin serves no agent or does not answer this page.
 */
const fetchTauHostDescriptor = async (
  origin: string,
  options: { readonly fetch?: typeof globalThis.fetch | undefined; readonly signal?: AbortSignal | undefined } = {},
): Promise<TauHostDescriptor | undefined> => {
  const request = options.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await request(new URL('/.well-known/tau-host', origin).href, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    // A page served by anything other than a daemon simply has no descriptor.
    return undefined;
  }
  if (!response.ok) {
    return undefined;
  }
  const parsed = tauHostDescriptorSchema.safeParse(await response.json().catch(() => undefined));
  return parsed.success ? parsed.data : undefined;
};

/**
 * Ask this origin whether it is a daemon.
 *
 * @param options - Optional `fetch` and origin overrides, for tests.
 * @returns The descriptor, or `undefined` when this origin serves no agent.
 * @public
 */
export const discoverOriginAgentHost = async (
  options: {
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly origin?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<TauHostDescriptor | undefined> => {
  // Dotted access: Vite substitutes `import.meta.env.X` textually (see `#lib/build-target`).
  if (import.meta.env.TAU_ORIGIN_AGENT_HOST === 'absent') {
    return undefined;
  }
  const origin = options.origin ?? pageOrigin();
  if (origin === undefined) {
    return undefined;
  }
  return fetchTauHostDescriptor(origin, options);
};

/** One loopback daemon this page redeemed a hand-off code at: its origin and the session bound to this page. */
type LoopbackAdmission = { readonly origin: string; readonly session: string };

/** Loopback daemons this page holds a session for, by host id. */
const loopbackAdmissions = new Map<AgentHostId, LoopbackAdmission>();
/** Test-only: forget what this page's origin answered. @internal */
export const resetOriginAgentHostAnswer = (): void => {
  originHostsAgent = undefined;
  originLastFound = undefined;
};

const loopbackChanges = new Topic<void>({ name: 'agentHostPlacement.loopbackChanges' });
/* The origin's discovery answered differently from its last answer. */
const originChanges = new Topic<void>({ name: 'agentHostPlacement.originChanges' });
/* Per tab: a reload keeps the daemon, a new tab is handed one of its own. */
const loopbackStorageKey = 'tau:loopback-agent-hosts';
let loopbackRestored = false;

/* The same loopback shapes the desktop shell admits from a `tau://host/…` link, and the daemon binds. */
const loopbackOriginPattern = /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})$/u;

const isLoopbackOrigin = (origin: string): boolean => {
  const port = loopbackOriginPattern.exec(origin)?.[1];
  return port !== undefined && Number(port) <= 65_535;
};

/* A loopback daemon's host id: its origin after the prefix. A loopback origin is a short URL, so it always parses. */
const loopbackHostIdOf = (origin: string): AgentHostId => agentHostIdSchema.parse(`${loopbackHostIdPrefix}${origin}`);

const restoreLoopbackAdmissions = (): void => {
  if (loopbackRestored) {
    return;
  }
  loopbackRestored = true;
  try {
    const stored = JSON.parse(globalThis.sessionStorage.getItem(loopbackStorageKey) ?? '[]') as unknown;
    for (const entry of Array.isArray(stored) ? stored : []) {
      const { origin, session } = (entry ?? {}) as { readonly origin?: unknown; readonly session?: unknown };
      if (typeof origin === 'string' && typeof session === 'string' && isLoopbackOrigin(origin)) {
        loopbackAdmissions.set(loopbackHostIdOf(origin), { origin, session });
      }
    }
  } catch {
    // Storage blocked or garbled: the page simply holds no session until it is handed one again.
  }
};

const admitLoopbackHost = (admission: LoopbackAdmission): AgentHostId => {
  restoreLoopbackAdmissions();
  const hostId = loopbackHostIdOf(admission.origin);
  loopbackAdmissions.set(hostId, admission);
  try {
    globalThis.sessionStorage.setItem(loopbackStorageKey, JSON.stringify([...loopbackAdmissions.values()]));
  } catch {
    // Kept for this page's lifetime only.
  }
  loopbackChanges.emit();
  return hostId;
};

/**
 * Listen for a loopback daemon this page was handed, so a listing can be re-run.
 *
 * @param listener - Called after each redemption.
 * @returns Unsubscribe.
 * @public
 */
export const onLoopbackAgentHostsChanged = (listener: () => void): (() => void) =>
  loopbackChanges.subscribe(() => {
    listener();
  });

/**
 * Listen for anything that changes which device-relative placements this tab reaches (XD2): a loopback daemon handed
 * to it, or the origin's discovery answering differently from before (a daemon found after a failed ask, or gone). A
 * placement held because its reach was unknown or out is checked again on each.
 *
 * @param listener - Called after each change.
 * @returns Unsubscribe.
 * @public
 */
export const onPlacementReachabilityChanged = (listener: () => void): (() => void) => {
  const stopLoopback = loopbackChanges.subscribe(() => {
    listener();
  });
  const stopOrigin = originChanges.subscribe(() => {
    listener();
  });
  return () => {
    stopLoopback();
    stopOrigin();
  };
};

/** Test-only reset of the loopback admissions. @internal */
export const resetLoopbackAgentHosts = (): void => {
  loopbackAdmissions.clear();
  loopbackRestored = false;
  try {
    globalThis.sessionStorage.removeItem(loopbackStorageKey);
  } catch {
    // Nothing stored.
  }
};

/**
 * Whether this page's origin can never be a daemon: the web build is served by
 * the static web host (`TAU_ORIGIN_AGENT_HOST`), and no daemon serves Tau
 * Desktop's window. Any other page asks its origin (`discoverOriginAgentHost`).
 */
const originNeverHostsAgent = (): boolean => import.meta.env.TAU_ORIGIN_AGENT_HOST === 'absent' || isDesktopTarget;

/**
 * Whether a host id names a host this tab can reach, as far as it can tell without asking the network: Tau Desktop's
 * launcher on the desktop build, the daemon that served this page on a page a daemon may have served, a loopback
 * daemon this tab holds a session for, and any portable (paired) host. {@link isPlacementOnThisDevice} also asks the
 * origin.
 *
 * @param hostId - The host id.
 * @returns Whether this tab may reach it.
 * @public
 */
export const isDeviceRelativeHostReachable = (hostId: AgentHostId): boolean => {
  if (hostId === desktopAgentHostId) {
    return isDesktopTarget;
  }
  if (hostId === originAgentHostId) {
    return !originNeverHostsAgent();
  }
  if (hostId.startsWith(loopbackHostIdPrefix)) {
    restoreLoopbackAdmissions();
    return loopbackAdmissions.has(hostId);
  }
  return true;
};

/**
 * Whether an execution names a `loopback:` daemon this tab was never handed. The daemon is admitted per tab
 * (`sessionStorage`), but the execution that names it is remembered per device (the `chat-execution` cookie, the Home
 * composer record), so another tab's hand-off reaches every tab that reads it. A new chat started on such an execution
 * would hold a placement it cannot reach, so it starts on this tab's own Tau instead (XD2).
 *
 * @param execution - The execution a new chat would start on.
 * @returns Whether its host is a loopback daemon this tab holds no session for.
 * @public
 */
export const namesUnhandedLoopbackHost = (execution: CadAgentExecution): boolean =>
  execution.kind === 'tau' &&
  execution.hostId?.startsWith(loopbackHostIdPrefix) === true &&
  !isDeviceRelativeHostReachable(execution.hostId);

/**
 * Whether this page's origin is a daemon, as last asked. A daemon is a daemon for the page's life; "no daemon" may be
 * a request that failed (the page cannot tell them apart), so it is asked again after {@link originAnswerReuse}.
 */
type OriginAsk = {
  /** The origin's descriptor, or `undefined` when it serves no agent; rejects as the discovery did. */
  descriptor: Promise<TauHostDescriptor | undefined>;
  /** Whether it serves an agent; a failed ask reads as no. */
  answer: Promise<boolean>;
  readonly askedAt: number;
  /** The answer once it is in: read without waiting by {@link isPlacementOnThisDeviceNow}. */
  settled?: boolean;
  /** The answer before this ask and when it was asked, read while this one is in flight. */
  readonly last?: Readonly<{ found: boolean; askedAt: number }>;
};
let originHostsAgent: OriginAsk | undefined;
/** The origin daemon's descriptor as it last answered one: what a later ask that fails or finds none answers. */
let originLastFound: TauHostDescriptor | undefined;

/**
 * Whether the recorded ask answers without asking again: a found daemon stays found for the page's life, an ask in
 * flight is shared, and a "no daemon" answer stands for {@link originAnswerReuse}.
 *
 * @param asked - The recorded ask.
 * @returns Whether to reuse it.
 */
const reusable = (asked: OriginAsk | undefined): asked is OriginAsk =>
  asked !== undefined &&
  (asked.settled === undefined || asked.settled || Date.now() - asked.askedAt < originAnswerReuse);

/**
 * The origin's descriptor for a listing (round 27): asked again at each listing, as before XD2, so a daemon's label,
 * workspace and external agents are as it answers now; an ask in flight is shared, and a fresh "no daemon" answer
 * stands for its reuse interval. Only "found" is kept for the page's life: an ask that fails or finds none after a
 * daemon answered lists that daemon as it last answered ({@link askOrigin}).
 *
 * @param discover - How to ask; {@link discoverOriginAgentHost} unless a test stands in.
 * @returns The descriptor, or `undefined` when the origin serves no agent.
 */
const originForListing = async (discover?: typeof discoverOriginAgentHost): Promise<TauHostDescriptor | undefined> => {
  const asked = originHostsAgent;
  return reusable(asked) && asked.settled !== true ? asked.descriptor : askOrigin(discover).descriptor;
};

/**
 * Ask this page's origin whether it is a daemon, and record the answer: the one recorder of the origin's reach, which
 * the listing, a chat's load and the composer's notice all read. A held placement is checked again when an answer
 * differs from the last one.
 *
 * @param discover - How to ask; {@link discoverOriginAgentHost} unless a test stands in.
 * @returns The ask, recorded before it is awaited, so concurrent readers share it.
 */
const askOrigin = (discover: typeof discoverOriginAgentHost = discoverOriginAgentHost): OriginAsk => {
  const before = originHostsAgent;
  const last = before?.settled === undefined ? before?.last : { found: before.settled, askedAt: before.askedAt };
  const previous = last?.found;
  const asking: OriginAsk = {
    descriptor: Promise.resolve(undefined),
    answer: Promise.resolve(false),
    askedAt: Date.now(),
    ...(last === undefined ? {} : { last }),
  };
  const settle = (found: boolean): void => {
    asking.settled = found;
    if (found !== previous) {
      originChanges.emit();
    }
  };
  /* A daemon found once stays found: an ask that fails or finds none answers its last descriptor (round 27). */
  asking.descriptor = (async (): Promise<TauHostDescriptor | undefined> => {
    try {
      const found = await discover();
      if (found !== undefined) {
        originLastFound = found;
      }
      const answered = found ?? originLastFound;
      settle(answered !== undefined);
      return answered;
    } catch (error) {
      if (originLastFound !== undefined) {
        settle(true);
        return originLastFound;
      }
      settle(false);
      throw error;
    }
  })();
  asking.answer = (async (): Promise<boolean> => {
    try {
      return (await asking.descriptor) !== undefined;
    } catch {
      return false;
    }
  })();
  originHostsAgent = asking;
  return asking;
};
/** How long a "no daemon" answer about this page's origin stands before it is asked again, in milliseconds. */
const originAnswerReuse = 30_000;

/**
 * The guards both reach answers share: a host that is not device-relative is not this device's placement, one this tab
 * cannot reach is out, and a loopback daemon this tab holds a session for is in. `undefined` leaves the answer to the
 * origin's discovery.
 *
 * @param hostId - The placement's host id.
 * @returns The answer, or `undefined` for `origin` on a page a daemon may have served.
 */
const placementReachWithoutOrigin = (hostId: AgentHostId): boolean | undefined => {
  if (hostId !== originAgentHostId && !hostId.startsWith(loopbackHostIdPrefix)) {
    return false;
  }
  if (!isDeviceRelativeHostReachable(hostId)) {
    return false;
  }
  return hostId === originAgentHostId ? undefined : true;
};

/**
 * {@link isPlacementOnThisDevice} as far as this tab knows without asking: the origin's last answer, kept while it is
 * asked again, and `undefined` only before its discovery has ever answered, so a caller applies the placement and lets
 * admission wait for it instead of waiting here (XD2).
 *
 * @param hostId - The placement's host id.
 * @returns Whether this tab reaches it, or `undefined` when only the network can say.
 * @public
 */
export const isPlacementOnThisDeviceNow = (hostId: AgentHostId): boolean | undefined => {
  const known = placementReachWithoutOrigin(hostId);
  if (known !== undefined) {
    return known;
  }
  /*
   * A found daemon is found for the page's life, even while it is asked again. A "no daemon" declines only while it is
   * fresh: past the reuse interval it reads as unknown, so a placement is kept and the origin asked again, never
   * declined on an old answer.
   */
  const asked = originHostsAgent;
  const answer = asked?.settled === undefined ? asked?.last : { found: asked.settled, askedAt: asked.askedAt };
  if (answer === undefined) {
    return undefined;
  }
  return answer.found || Date.now() - answer.askedAt < originAnswerReuse ? answer.found : undefined;
};

/**
 * Whether a device-relative placement names a host this tab can reach, here and now (XD2): `origin` on a page a
 * daemon serves, a `loopback:` daemon this tab holds a session for. This device's placement for a chat is applied
 * only where this answers `true`; anywhere else the chat runs locally and the composer says why, and a legacy chat
 * record's placement is adopted only where it does.
 *
 * @param hostId - The placement.
 * @returns Whether this tab can reach it.
 * @public
 */
export const isPlacementOnThisDevice = async (hostId: AgentHostId): Promise<boolean> => {
  const known = placementReachWithoutOrigin(hostId);
  if (known !== undefined) {
    return known;
  }
  const asked = originHostsAgent;
  /* Decided without waiting, so callers that find a stale answer at once share the one new ask (single flight). */
  return reusable(asked) ? asked.answer : askOrigin().answer;
};

/**
 * Why this tab runs a chat locally rather than on this device's placement for it (XD2), naming the choice that
 * reaches it.
 *
 * @param hostId - The held placement.
 * @returns The reason.
 * @public
 */
export const heldPlacementReason = (hostId: AgentHostId): string =>
  hostId.startsWith(loopbackHostIdPrefix)
    ? 'This chat runs in `tau serve`, which this tab hasn’t been handed, so Tau runs here. Run `tau open --desktop` to hand it over.'
    : 'This chat runs on the computer that served its page, which this page can’t reach, so Tau runs here. Open the chat from that computer to run it there.';

/**
 * Why one execution cannot be placed on this device, or `undefined` when it can.
 *
 * A Tau execution always can: every device-relative host it carries means
 * local placement here. An external agent cannot when this device already
 * knows nothing will ever publish its host here, so the chat keeps its pin and
 * the turn is refused at once instead of after the availability wait, never
 * moved to Tau (`bricked-acp-chat-browser-recovery.md`):
 * - pinned to Tau Desktop, on the web: its CLI is a process on that computer;
 * - pinned to the daemon that served its page (`origin`), on a page no daemon
 *   serves;
 * - pinned to a loopback daemon this tab holds no session for. The tab can
 *   still be handed one, so this answer changes with
 *   {@link onLoopbackAgentHostsChanged}.
 *
 * Each reason names where the agent runs and the choice that continues here.
 *
 * @param execution - The turn's execution.
 * @returns The refusal's user-facing reason, or `undefined` when the execution is placeable.
 * @public
 */
export const unplaceableExecutionReason = (execution: CadAgentExecution): string | undefined => {
  if (execution.kind !== 'acp') {
    return undefined;
  }
  const name = externalAgentDisplayName(execution.agentId);
  const { hostId } = execution;
  if (isDeviceRelativeHostReachable(hostId)) {
    return undefined;
  }
  if (hostId === desktopAgentHostId) {
    return `${name} runs in Tau Desktop. Open this chat there, or choose Tau to continue here.`;
  }
  return hostId === originAgentHostId
    ? `${name} runs on the computer that served this chat’s page. Open this chat from that computer, or choose Tau to continue here.`
    : `${name} runs in \`tau serve\`, which this tab hasn’t been handed. Run \`tau open --desktop\` to hand it over, or choose Tau to continue here.`;
};

const loopbackTarget = (
  hostId: AgentHostId,
  origin: string,
  descriptor: TauHostDescriptor | undefined,
): AgentHostPlacementTarget => ({
  hostId,
  rung: 5,
  label: descriptor?.label ?? new URL(origin).host,
  workspaceRoot: descriptor?.workspaceRoot ?? '',
  online: descriptor !== undefined,
  ...(descriptor?.externalAgents ? { externalAgents: descriptor.externalAgents } : {}),
});

/**
 * Redeem a daemon hand-off (rung 5, ruling X54): exchange the single-use code at the loopback daemon for a session
 * bound to this page's origin, and place the daemon among this page's hosts.
 *
 * @param handOff - The loopback origin and the code `tau open --desktop` (or `--ui-origin`) handed this page.
 * @param options - Optional `fetch`, for tests.
 * @returns The daemon as a placement target.
 * @throws {AgentHostPlacementError} `RUNG5_NO_ADMISSION` for a non-loopback origin or a refused code, and
 *   `HOST_UNREACHABLE` when the daemon does not answer.
 * @public
 */
export const redeemLoopbackHandOff = async (
  handOff: DesktopHostHandOff,
  options: { readonly fetch?: typeof globalThis.fetch | undefined } = {},
): Promise<AgentHostPlacementTarget> => {
  const { origin, code } = handOff;
  if (!isLoopbackOrigin(origin)) {
    throw new AgentHostPlacementError(
      'RUNG5_NO_ADMISSION',
      5,
      `${origin} is not a daemon on this computer, so Tau will not sign in to it.`,
    );
  }
  const request = options.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await request(new URL('/.well-known/tau-host/session', origin).href, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store',
    });
  } catch {
    throw new AgentHostPlacementError(
      'HOST_UNREACHABLE',
      5,
      `The daemon at ${origin} did not answer. Check that \`tau open\` is still running, then run it again.`,
    );
  }
  const body = (response.ok ? await response.json().catch(() => undefined) : undefined) as
    | { readonly v?: unknown; readonly session?: unknown }
    | undefined;
  if (body?.v !== 1 || typeof body.session !== 'string' || body.session === '') {
    throw new AgentHostPlacementError(
      'RUNG5_NO_ADMISSION',
      5,
      response.status === 403
        ? `The daemon at ${origin} does not admit this page. Run \`tau open --desktop\`, or \`tau open --ui-origin=<this site>\`, to hand it over.`
        : `That link to the daemon at ${origin} was already used or has expired. Run \`tau open --desktop\` again.`,
    );
  }
  const hostId = admitLoopbackHost({ origin, session: body.session });
  const descriptor = await fetchTauHostDescriptor(origin, options);
  return loopbackTarget(hostId, origin, descriptor);
};

/**
 * Take every daemon hand-off this page is given (X54): from the desktop shell's `tau://host/…` links, and on the web
 * from a `#tau-host=<origin>&tau-code=<code>` fragment, which is removed from the address at once.
 *
 * @param notify - Told of each redemption's outcome, for a toast.
 * @param options - Location, history and redemption overrides, for tests.
 * @returns Unsubscribe from the desktop shell.
 * @public
 */
export const installLoopbackHandOff = (
  notify: (outcome: { readonly target: AgentHostPlacementTarget } | { readonly error: Error }) => void,
  options: {
    readonly location?: Pick<Location, 'hash' | 'pathname' | 'search'> | undefined;
    readonly history?: Pick<History, 'replaceState' | 'state'> | undefined;
    readonly redeem?: typeof redeemLoopbackHandOff | undefined;
    readonly onDesktopHandOff?: typeof onDesktopHostHandOff | undefined;
  } = {},
): (() => void) => {
  const redeem = (handOff: DesktopHostHandOff): void => {
    // async-iife: bootstrap -- a hand-off arrives from an event, and its outcome goes to `notify`.
    void (async () => {
      try {
        notify({ target: await (options.redeem ?? redeemLoopbackHandOff)(handOff) });
      } catch (error) {
        notify({ error: error instanceof Error ? error : new Error(String(error)) });
      }
    })();
  };
  const location = options.location ?? (globalThis as { location?: Location }).location;
  if (location?.hash.includes('tau-code=')) {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const origin = fragment.get('tau-host') ?? '';
    const code = fragment.get('tau-code') ?? '';
    fragment.delete('tau-host');
    fragment.delete('tau-code');
    const rest = fragment.toString();
    const history = options.history ?? (globalThis as { history?: History }).history;
    /* The code is spent on first use either way; keeping it out of the address keeps it out of bookmarks and shares. */
    history?.replaceState(history.state, '', `${location.pathname}${location.search}${rest === '' ? '' : `#${rest}`}`);
    redeem({ origin, code });
  }
  return (options.onDesktopHandOff ?? onDesktopHostHandOff)(redeem);
};

let directoryOutage: string | undefined;

/**
 * The host directory's own refusal, once `GET /v1/agents` has failed.
 *
 * Discovery still must not throw — rung 1 and launcher 2 are placeable without
 * the directory — but swallowing its message left a *persisted* rung-2
 * selection with no availability at all, so its dispatch waited out the whole
 * probe timeout and then refused naming nothing.
 *
 * @returns The refusal, or `undefined` while the directory is answering.
 * @internal
 */
export const hostDirectoryOutage = (): string | undefined => directoryOutage;

let discoveryIncomplete = false;

/** How many listings have started, and the newest that published its agents: an older one that ends later does not. */
let startedListings = 0;
let publishedListing = 0;

/**
 * Whether the last listing lost a source and is missing rows it should carry.
 *
 * A failed external-agent call used to be indistinguishable from a computer
 * that simply has no Claude Code or Codex installed, and discovery runs once
 * per project — so one transient IPC failure hid them until the project
 * changed. Callers re-run discovery while this is true.
 *
 * @returns Whether the listing is worth retrying.
 * @internal
 */
export const hostPlacementsIncomplete = (): boolean => discoveryIncomplete;

/**
 * Every placement target this page can see, rung 1 first.
 *
 * A paired device only appears once the daemon has advertised the agent
 * capability (ruling 4) — the API mints an agent route for nothing else.
 *
 * @param options - Optional discovery override, for tests.
 * @returns Targets in ladder order; never throws on a discovery failure.
 * @public
 */
export const listAgentHostPlacements = async (
  options: {
    readonly discoverOrigin?: typeof discoverOriginAgentHost | undefined;
    readonly listHosts?: typeof listRemoteHosts | undefined;
    /** Desktop-build override, for tests. */
    readonly desktop?: boolean | undefined;
    /** Desktop-bridge override, for tests. */
    readonly bridge?: typeof desktopBridge | undefined;
    /** Loopback descriptor override, for tests. */
    readonly describeLoopback?: ((origin: string) => Promise<TauHostDescriptor | undefined>) | undefined;
  } = {},
): Promise<readonly AgentHostPlacementTarget[]> => {
  directoryOutage = undefined;
  discoveryIncomplete = false;
  startedListings += 1;
  const listing = startedListings;
  const bridge = (options.bridge ?? desktopBridge)();
  restoreLoopbackAdmissions();
  const [origin, paired, desktopAgents, loopbackTargets] = await Promise.all([
    /* Recorded as it is asked, and shared: a daemon already found, or an ask in flight, answers without asking again. */
    originForListing(options.discoverOrigin),
    (options.listHosts ?? listRemoteHosts)().catch((error: unknown) => {
      directoryOutage = error instanceof Error ? error.message : 'Tau could not reach your paired computers.';
      return [];
    }),
    /* Asked for beside the other two rather than read off the launch bootstrap:
     * main answers when its CLI and model probes settle, and the window no
     * longer waits on them (D17). */
    bridge?.externalAgents().catch((error: unknown) => {
      /* Keep the row, mark the listing incomplete: an empty answer here reads
       * as "nothing is installed", which is the wrong story to tell. */
      discoveryIncomplete = true;
      console.error('[agentHostPlacement] external agent listing failed', error);
      return [];
    }) ?? [],
    /* Each daemon this page was handed (rung 5) answers its own descriptor across origins, or reads as offline. */
    Promise.all(
      [...loopbackAdmissions].map(async ([hostId, admission]) =>
        loopbackTarget(
          hostId,
          admission.origin,
          await (options.describeLoopback ?? (async (next: string) => fetchTauHostDescriptor(next)))(admission.origin),
        ),
      ),
    ),
  ]);
  /* Launcher 2 first: on the desktop build the in-process host is always there
   * — no discovery, no network — so it is the placement a user reaches for. The
   * external agents are the one thing it *cannot* assume: main resolved and
   * CLI-probed them at startup, so they arrive on the bridge exactly as the
   * daemon's arrive on its descriptor. */
  const desktopTarget: readonly AgentHostPlacementTarget[] =
    (options.desktop ?? isDesktopTarget)
      ? [
          {
            hostId: desktopAgentHostId,
            rung: 'in-process',
            label: 'This computer',
            workspaceRoot: '',
            online: true,
            ...(desktopAgents.length > 0 ? { externalAgents: desktopAgents } : {}),
          },
        ]
      : [];
  const originTarget: readonly AgentHostPlacementTarget[] = origin
    ? [
        {
          hostId: originAgentHostId,
          rung: 1,
          label: origin.label,
          workspaceRoot: origin.workspaceRoot,
          online: true,
          ...(origin.externalAgents ? { externalAgents: origin.externalAgents } : {}),
        },
      ]
    : [];
  const pairedTargets: readonly AgentHostPlacementTarget[] = paired.flatMap(
    (device): readonly AgentHostPlacementTarget[] => {
      if (!device.agent || device.revokedAt !== null) {
        return [];
      }
      /* A paired device is placed on by its id. One no agent host id parses is reported and left out of the listing,
       * and every other device is still listed. */
      const hostId = agentHostIdSchema.safeParse(device.id);
      if (!hostId.success) {
        console.warn('[placement] A paired computer names an id this build does not read; it is not listed.');
        return [];
      }
      return [
        {
          hostId: hostId.data,
          rung: 2,
          label: device.label,
          workspaceRoot: device.agent.workspaceRoot,
          online: device.online,
          ...(device.agent.externalAgents ? { externalAgents: device.agent.externalAgents } : {}),
          ...(device.cloudProjectId ? { cloudProjectId: device.cloudProjectId } : {}),
        },
      ];
    },
  );
  const targets = [...desktopTarget, ...originTarget, ...pairedTargets, ...loopbackTargets];
  if (listing < publishedListing) {
    return targets;
  }
  publishedListing = listing;
  discoveredAgents.clear();
  cloudHostIds.clear();
  for (const target of targets) {
    if (target.cloudProjectId !== undefined) {
      cloudHostIds.add(target.hostId);
    }
    for (const agent of target.externalAgents ?? []) {
      discoveredAgents.set(agent.id, agent);
    }
  }
  const listed = new Map(
    targets.flatMap((target) =>
      (target.externalAgents ?? []).map((agent) => [
        `${target.hostId}\n${agent.id}`,
        agent.models.map((model) => model.id),
      ]),
    ),
  );
  listedAgentModels = (hostId, agentId) => listed.get(`${hostId}\n${agentId}`);
  listedAgentModelsTopic.emit(undefined);
  return targets;
};

/**
 * The absolute directory a project occupies on disk: its node root plus its directory, as launcher 2 is granted it.
 *
 * @param config - The project's storage, as the catalog records it.
 * @returns The directory, or `undefined` for a project in browser storage or a picked browser folder, which name no
 *   path, and for a Home row read where no desktop shell supplies Home's root.
 */
const projectDiskRoot = (config: Awaited<ReturnType<typeof getProjectFileSystemConfig>>): string | undefined => {
  if (config?.backend !== 'node') {
    return undefined;
  }
  const root = config.path ?? (desktopBridge() ? nodeHomeRoot() : undefined);
  return root === undefined ? undefined : `${root}/${config.providerBasePath}`;
};

/** A project with no folder on disk: Tau Desktop has nowhere to run its turns. */
const desktopRootRefusal = (): AgentHostPlacementError =>
  new AgentHostPlacementError(
    'DESKTOP_ROOT_NOT_GRANTED',
    'in-process',
    'This project isn’t stored on disk, so Tau Desktop has no folder to work in.',
  );

/**
 * The absolute node directory one project occupies on this machine.
 *
 * Launcher 2 is brokered **per root**, not per project id: main grants a folder
 * and refuses everything else, so this is the value `agentHost.connect` takes.
 * A Home row names no path — its `userData/home` root is ambient — and a picked
 * folder names its own, exactly as the desktop kernel preset resolves it.
 *
 * @param projectId - Project to resolve.
 * @returns The absolute root.
 * @throws When the project is not on disk, so no host path can root a launcher.
 * @public
 */
export const desktopWorkspaceRoot = async (projectId: WorkingCopyId): Promise<string> => {
  const root = projectDiskRoot(await getProjectFileSystemConfig(projectId));
  if (root === undefined) {
    throw desktopRootRefusal();
  }
  return root;
};

/**
 * One absolute host path, as two spellings of the same directory compare equal: trailing separators dropped and, for
 * a Windows path only, separators unified. Case is kept: the daemon is the authority on what its disk folds.
 */
const comparableHostPath = (path: string): string => {
  const unified = /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(path) ? path.replaceAll('\\', '/') : path;
  return unified.replace(/\/+$/u, '') || unified;
};

/**
 * Why a turn for one project may not run on the daemon that served this page, or `undefined` when it may.
 *
 * The daemon works in the folder it serves and nowhere else. A project stored in this browser, or on disk in another
 * folder, is a different set of files: a run placed there writes the served folder while the page shows the project,
 * so the files, the viewer and the parameters never show the work (launch audit PERF-3).
 *
 * A served page lists only the served folder (`isListedOnThisPage`), so the first sentence is for a project this
 * origin's browser storage still holds and a link still names.
 *
 * @param input - The served folder and the project's directory on disk, when it has one.
 * @returns The refusal's user-facing reason.
 * @public
 */
export const servedFolderRefusal = (input: {
  readonly servedRoot: string;
  readonly projectRoot: string | undefined;
}): string | undefined => {
  const { servedRoot, projectRoot } = input;
  if (projectRoot === undefined) {
    return `Tau on this computer works only in ${servedRoot}, and this project is stored in this browser, so a run there would write files this page cannot show. Open this project where it was created to run it.`;
  }
  return comparableHostPath(projectRoot) === comparableHostPath(servedRoot)
    ? undefined
    : `Tau on this computer works only in ${servedRoot}, and this project is in ${projectRoot}. Run tau serve in the project’s folder to work on it here.`;
};

/**
 * Refuse a turn the daemon that served this page would run outside this project (the client half of the served-folder
 * admission check; the daemon's half refuses a root it does not serve).
 *
 * Compares the project's directory on disk with the `workspaceRoot` of the origin's descriptor, as this page last
 * read it. An origin that has not answered a descriptor is left to the availability wait, which refuses it by name.
 *
 * @param projectId - The project the turn belongs to.
 * @param options - Descriptor and storage overrides, for tests.
 * @throws {AgentHostPlacementError} `ORIGIN_SERVES_ANOTHER_FOLDER`, naming the served folder.
 * @public
 */
export const assertOriginServesProject = async (
  projectId: Parameters<typeof getProjectFileSystemConfig>[0],
  options: {
    readonly discoverOrigin?: typeof discoverOriginAgentHost | undefined;
    readonly readConfig?: typeof getProjectFileSystemConfig | undefined;
  } = {},
): Promise<void> => {
  const asked = originHostsAgent;
  const descriptor = await (reusable(asked) ? asked : askOrigin(options.discoverOrigin)).descriptor.catch(
    () => undefined,
  );
  if (descriptor === undefined) {
    return;
  }
  const refusal = servedFolderRefusal({
    servedRoot: descriptor.workspaceRoot,
    projectRoot: projectDiskRoot(await (options.readConfig ?? getProjectFileSystemConfig)(projectId)),
  });
  if (refusal !== undefined) {
    throw new AgentHostPlacementError('ORIGIN_SERVES_ANOTHER_FOLDER', 1, refusal);
  }
};

/**
 * Wait for a socket to reach `open`.
 *
 * SP-5a: Safari never fires `close` on a connection a policy blocked, so `close`
 * alone can never be the failure signal. `error` plus a deadline is what
 * actually observes both the refused and the swallowed cases.
 */
const awaitSocketOpen = async (socket: WebSocket, openTimeout = socketOpenTimeout): Promise<void> => {
  if (socket.readyState === WebSocket.OPEN) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const settle = (outcome?: Error): void => {
      globalThis.clearTimeout(deadline);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onError);
      socket.removeEventListener('close', onError);
      if (outcome) {
        reject(outcome);
      } else {
        resolve();
      }
    };
    const onOpen = (): void => {
      settle();
    };
    const onError = (): void => {
      settle(new Error('Tau couldn’t reach that computer.'));
    };
    const deadline = globalThis.setTimeout(() => {
      settle(new Error('That computer didn’t answer in time.'));
    }, openTimeout);
    socket.addEventListener('open', onOpen, { once: true });
    socket.addEventListener('error', onError, { once: true });
    socket.addEventListener('close', onError, { once: true });
  });
};

type OpenAgentHostChannelOptions = {
  readonly origin?: string | undefined;
  readonly createSocket?: ((url: string, protocols?: readonly string[]) => WebSocket) | undefined;
  readonly createSession?: typeof createRemoteHostSession | undefined;
  readonly listHosts?: typeof listRemoteHosts | undefined;
  readonly runtimeVersion?: string | undefined;
  readonly openTimeout?: number | undefined;
  /**
   * Absolute node root of the project the channel is for: required for a `desktop` placement, and named on the
   * upgrade of an `origin` one, whose daemon refuses a root it does not serve.
   */
  readonly workspaceRoot?: string | undefined;
  /** Canonical manifest project id, beside {@link OpenAgentHostChannelOptions.workspaceRoot}. */
  readonly projectId?: ProjectId | undefined;
  /**
   * The working copy's route key, told to the desktop launcher beside the project id (project identity W8): its queue
   * and its ratings are the copy's, while everything the API or the repository reads names the project id.
   */
  readonly routeKey?: string | undefined;
  /** Bridge override, for tests. */
  readonly bridge?: (() => { readonly agentHost: Pick<DesktopBridge['agentHost'], 'connect'> } | undefined) | undefined;
  /** The Machines setting's reader, for tests; by default the app's `machines` flag. */
  readonly machinesSetting?: (() => Promise<boolean>) | undefined;
};

/**
 * The person's Machines setting (Experimental, off by default), which launcher 2 is told so the agent's machine tools
 * follow it. Loaded on dial so this module stays free of the app's environment; a setting that cannot be read is off.
 *
 * @returns Whether Machines is on.
 */
const readMachinesSetting = async (): Promise<boolean> => {
  try {
    const { isFeatureEnabled } = await loadCode(async () => import('#flags/feature-flags.js'));
    return isFeatureEnabled('machines');
  } catch {
    return false;
  }
};

/**
 * Claim launcher 2's brokered port.
 *
 * Main refuses a root the user never granted by simply **never posting a
 * port**, so the only honest client behaviour is a bounded wait ending in a
 * typed refusal — a bare `await` would hang the composer forever.
 */
const desktopAgentPort = async (options: OpenAgentHostChannelOptions): Promise<MessagePort> => {
  const bridge = (options.bridge ?? desktopBridge)();
  const workspaceRoot = options.workspaceRoot ?? '';
  const projectId = options.projectId ?? '';
  const routeKey = options.routeKey ?? projectId;
  if (!bridge || workspaceRoot === '' || projectId === '') {
    throw new AgentHostPlacementError(
      'DESKTOP_ROOT_NOT_GRANTED',
      'in-process',
      'Tau Desktop runs turns only inside the desktop app, on a project stored on disk.',
    );
  }
  const refusal = async (): Promise<never> => {
    await new Promise((resolve) => {
      globalThis.setTimeout(resolve, options.openTimeout ?? socketOpenTimeout);
    });
    throw new AgentHostPlacementError(
      'DESKTOP_ROOT_NOT_GRANTED',
      'in-process',
      `Tau has no permission to work in ${workspaceRoot}. Reopen the folder from the desktop app and try again.`,
    );
  };
  const machines = (await (options.machinesSetting ?? readMachinesSetting)()) ? 'on' : 'off';
  return Promise.race([
    bridge.agentHost.connect({
      workspaceRoot,
      projectId,
      routeKey,
      computeMode: getComputeReuseMode(),
      machines,
    }),
    refusal(),
  ]);
};

/**
 * Resolve the socket URL for one rung-2 device, or say why it has none.
 *
 * Every failure here is typed: an offline device, a device that never
 * advertised the agent capability, and an API that refused the session are
 * three different things the user can act on differently.
 */
const relayedAgentUrl = async (deviceId: PairedDeviceId, options: OpenAgentHostChannelOptions): Promise<string> => {
  const devices = await (options.listHosts ?? listRemoteHosts)().catch(() => undefined);
  const device = devices?.find((candidate) => candidate.id === deviceId);
  if (devices && !device) {
    throw new AgentHostPlacementError('HOST_NOT_PAIRED', 2, 'This computer is no longer paired with your account.');
  }
  if (device && !device.online) {
    throw new AgentHostPlacementError(
      'HOST_OFFLINE',
      2,
      device.cloudProjectId
        ? 'Couldn’t reach the cloud agent. Try again.'
        : `${device.label} is offline. Start \`tau serve\` on it and try again.`,
    );
  }
  if (device && !device.agent) {
    throw new AgentHostPlacementError(
      'HOST_NO_AGENT_ROUTE',
      2,
      device.cloudProjectId
        ? 'Couldn’t start the cloud agent. Try again.'
        : `${device.label} is online but is not running an agent workspace. Restart it with \`tau serve --agentPort\`.`,
    );
  }
  let session: Awaited<ReturnType<typeof createRemoteHostSession>>;
  try {
    session = await (options.createSession ?? createRemoteHostSession)(
      deviceId,
      options.runtimeVersion ?? packageVersion,
    );
  } catch (error) {
    if (error instanceof RemoteHostApiError && error.code === 'AGENT_NOT_FOUND') {
      /* The API no longer knows the device for this account: revoked or unpaired, as a missing list entry says. */
      throw new AgentHostPlacementError('HOST_NOT_PAIRED', 2, error.message);
    }
    throw new AgentHostPlacementError(
      'HOST_SESSION_REFUSED',
      2,
      error instanceof RemoteHostApiError || error instanceof Error
        ? error.message
        : 'Tau could not open a session on that computer.',
    );
  }
  if (!session.agentUrl) {
    throw new AgentHostPlacementError(
      'HOST_NO_AGENT_ROUTE',
      2,
      'That computer accepted the session but offered no agent route.',
    );
  }
  return session.agentUrl;
};

/**
 * How a daemon's socket closed: its WebSocket code and reason. The channel records every such close as `PEER_GONE`, so
 * this is where a revocation (4003) or a refused grant (1008 by its reason) can still be told apart (HA3).
 *
 * @public
 */
export type AgentHostSocketClose = Readonly<{ code: number; reason: string }>;

/** Each socket-dialled channel's close listeners, by the client {@link openAgentHostChannel} returned. */
const socketCloses = new WeakMap<AgentChannelClient, Topic<AgentHostSocketClose>>();

/**
 * Hear every close of the sockets a daemon channel dials, with the socket's own code and reason.
 *
 * @param client - A client {@link openAgentHostChannel} returned; the desktop placement dials no socket.
 * @param handler - Called once per socket close.
 * @returns An unsubscribe.
 * @public
 */
export const onAgentHostSocketClose = (
  client: AgentChannelClient,
  handler: (info: AgentHostSocketClose) => void,
): (() => void) => socketCloses.get(client)?.subscribe(handler) ?? (() => undefined);

/** The client's liveness bound on a daemon that keeps alive every two seconds (T9 E3, E4). Milliseconds. */
const daemonLivenessTimeout = 10_000;

/**
 * Dial one daemon and hand back its agent channel client.
 *
 * No token is ever assembled here (ruling 2): rung 1 rides the daemon's own
 * `HttpOnly` cookie on a same-origin upgrade, rung 2 rides the API session
 * cookie, and rung 5 offers the session this page redeemed from a single-use
 * hand-off code (X54) as a subprotocol. A URL never carries a secret.
 *
 * The first dial happens here, and its refusal is thrown with the rung that gave
 * up. The client redials through the same ladder when the wire dies (a relayed
 * session is minted afresh each time) and re-sends its unanswered commands by key.
 *
 * @param hostId - `origin` for rung 1, `loopback:<origin>` for rung 5, otherwise a paired device id.
 * @param options - Socket, session and discovery overrides for tests.
 * @returns A channel client whose first connection is open.
 * @throws {AgentHostPlacementError} With the rung that gave up.
 * @public
 */
export const openAgentHostChannel = async (
  hostId: AgentHostId,
  options: OpenAgentHostChannelOptions = {},
): Promise<AgentChannelClient> => {
  const closes = new Topic<AgentHostSocketClose>({ name: 'agentHostPlacement.socketCloses' });
  const dial = async (): Promise<AgentChannelEndpoint> => {
    if (hostId === desktopAgentHostId) {
      /* Wrapped the instant the port arrives: the utility posts its channel
       * hello on claim, and wrapping is what starts the port. */
      return agentChannelPort(await desktopAgentPort(options));
    }
    const rung = placementRungOf(hostId);
    let url: string;
    let protocols: readonly string[] | undefined;
    if (rung === 1) {
      const origin = options.origin ?? pageOrigin();
      if (origin === undefined) {
        throw new AgentHostPlacementError(
          'ORIGIN_NOT_HOSTED',
          1,
          'This page wasn’t opened from a computer running Tau.',
        );
      }
      url = originAgentSocketUrl(
        origin,
        options.workspaceRoot === undefined || options.projectId === undefined
          ? undefined
          : { workspaceRoot: options.workspaceRoot, projectId: options.projectId },
      );
    } else if (rung === 5) {
      restoreLoopbackAdmissions();
      const admission = loopbackAdmissions.get(hostId);
      if (admission === undefined) {
        throw loopbackAdmissionRefusal(hostId.slice(loopbackHostIdPrefix.length));
      }
      url = originAgentSocketUrl(admission.origin);
      protocols = ['tau-agent', `tau-session.${admission.session}`];
    } else {
      /* Every other host is a paired device, named by the id it was listed under: the two kinds share one format. */
      url = await relayedAgentUrl(pairedDeviceIdSchema.parse(hostId), options);
    }
    const socket = (
      options.createSocket ??
      ((next: string, offered?: readonly string[]) => new WebSocket(next, offered ? [...offered] : undefined))
    )(url, protocols);
    socket.addEventListener('close', (event: CloseEvent) => {
      closes.emit({ code: event.code, reason: event.reason });
    });
    /* Wrapped before `open`, deliberately: the daemon posts its channel hello the
     * instant the upgrade completes, and a listener attached later never sees it. */
    const port = agentChannelPort(socket);
    try {
      await awaitSocketOpen(socket, options.openTimeout);
    } catch (error) {
      port.close();
      throw new AgentHostPlacementError(
        rung === 1 ? 'ORIGIN_NOT_HOSTED' : 'HOST_UNREACHABLE',
        rung,
        error instanceof Error ? error.message : 'Tau couldn’t reach that computer.',
      );
    }
    return port;
  };
  const first = await dial();
  let firstUnused = true;
  const client = createAgentChannelClient({
    connect: async () => {
      if (firstUnused) {
        firstUnused = false;
        return first;
      }
      return dial();
    },
    livenessTimeout: daemonLivenessTimeout,
    sessionKey: 'tau-agent',
  });
  socketCloses.set(client, closes);
  return client;
};

/**
 * Open one placement's channel for one project.
 *
 * Two placements are told the project: launcher 2, which is brokered per folder (main grants a root and refuses
 * everything else), and the daemon that served this page, which works in one folder and refuses a dial that names
 * another (N8). Each is given the project's absolute root and id. A project with no root on disk is dialled on the
 * origin by id alone, so a chat it already wrote there stays readable; its turns are refused before the dial
 * ({@link assertOriginServesProject}). Every other placement names its own workspace on the wire.
 *
 * @param hostId - The placement to dial.
 * @param projectId - The route key of the working copy the channel is for; the desktop launcher and the origin are told
 *   the project id its row holds.
 * @param options - Dial overrides, for tests.
 * @returns An open channel client.
 * @public
 */
export const openProjectAgentHostChannel = async (
  hostId: AgentHostId,
  projectId: Parameters<typeof getProjectFileSystemConfig>[0],
  options: Omit<OpenAgentHostChannelOptions, 'workspaceRoot' | 'projectId'> & {
    readonly readConfig?: typeof getProjectFileSystemConfig | undefined;
  } = {},
): Promise<AgentChannelClient> => {
  const { readConfig, ...dial } = options;
  if (hostId === desktopAgentHostId || hostId === originAgentHostId) {
    /* The channel is asked for by the working copy's route key; the dial names the project id its row holds, which a
     * minted key never is (project identity W8). */
    const routeKey = projectId;
    const config = await (readConfig ?? getProjectFileSystemConfig)(routeKey);
    const workspaceRoot = projectDiskRoot(config);
    if (hostId === desktopAgentHostId) {
      if (workspaceRoot === undefined || config === undefined) {
        throw desktopRootRefusal();
      }
      return openAgentHostChannel(hostId, { ...dial, projectId: config.projectId, routeKey, workspaceRoot });
    }
    /* The daemon checks the folder's own project id, which the row read there; a minted copy's route key is the
     * device's name for the copy and never the folder's (project identity W7). */
    return openAgentHostChannel(
      hostId,
      workspaceRoot === undefined || config === undefined
        ? dial
        : { ...dial, projectId: config.projectId, workspaceRoot },
    );
  }
  return openAgentHostChannel(hostId, dial);
};

/**
 * Probe a loopback daemon from a page on another origin (rung 5), before any hand-off.
 *
 * Reachability only, never admission: without a redeemed hand-off code a page has
 * no way to sign in across origins, and Local Network Access blocks the request
 * outright in browsers that ship it — often without the request ever reaching the
 * daemon, so a "connection refused" here proves nothing about whether the daemon
 * is running.
 *
 * @param port - The loopback port to probe.
 * @param options - Socket and permission overrides, for tests.
 * @returns The observation, alongside the refusal reason.
 * @public
 */
export const probeLoopbackAgentHost = async (
  port: number,
  options: {
    readonly createSocket?: ((url: string) => WebSocket) | undefined;
    readonly queryPermission?: (() => Promise<PermissionState | undefined>) | undefined;
    readonly probeTimeout?: number | undefined;
  } = {},
): Promise<{ readonly reachable: boolean; readonly permission?: PermissionState | undefined }> => {
  const queryPermission =
    options.queryPermission ??
    (async (): Promise<PermissionState | undefined> => {
      const permissions = (globalThis as { navigator?: Navigator }).navigator?.permissions as
        | { query?: (descriptor: { name: string }) => Promise<PermissionStatus> }
        | undefined;
      if (typeof permissions?.query !== 'function') {
        return undefined;
      }
      /* Not in every browser's descriptor enum yet; a browser that rejects the
       * name simply reports nothing rather than throwing out of the probe. */
      try {
        const status = await permissions.query({ name: 'local-network-access' });
        return status.state;
      } catch {
        return undefined;
      }
    });
  const permission = await queryPermission();
  const socket = (options.createSocket ?? ((url: string) => new WebSocket(url)))(
    `ws://127.0.0.1:${String(port)}/agent`,
  );
  let reachable = false;
  try {
    await awaitSocketOpen(socket, options.probeTimeout ?? loopbackProbeTimeout);
    reachable = true;
  } catch {
    reachable = false;
  } finally {
    socket.close();
  }
  return { reachable, ...(permission === undefined ? {} : { permission }) };
};

/** The refusal a rung-5 selection gets while this page holds no session for that daemon, naming the hand-off. @public */
export const loopbackAdmissionRefusal = (label = 'That daemon'): AgentHostPlacementError =>
  new AgentHostPlacementError(
    'RUNG5_NO_ADMISSION',
    5,
    `${label} is running on this machine, but this page has not been handed it. Run \`tau open --desktop\` (or \`tau open --ui-origin=<this site>\`) to hand it over, open the daemon's own address, or pair it with your account.`,
  );
