import { machinesDisabledMessage } from '@taucad/types/constants';
import type { MachineQuitDecision, PermissionAnswerFrame } from '@taucad/types/desktop';
import type { StreamingMachine } from '#streaming-machines.js';
/**
 * Services-utility behaviour (work item E7), separated from its entry so it is
 * testable in a plain Node vitest run.
 *
 * Imports **no** `electron` — the "two launchers of one host" invariant, so
 * everything here is equally launchable from the daemon. Main talks to it over
 * `process.parentPort`, which Electron exposes as a process global rather than
 * through the `electron` module, so the invariant survives the transport.
 *
 * It hosts four concerns, one dedicated port each. Renderer filesystem,
 * runtime filesystem, agent tools, and revision preparation all derive rooted
 * clients from one internal authority channel. The machines concern serves
 * the node machine host — the real Bambu, Grbl and Carvera providers beside their simulators — over
 * the same broker, from the per-user machine store every Tau host on this
 * computer shares; it needs no project. The agent host is ruling C3's
 * **launcher 2**: `createProjectHost` from `@taucad/host`, the same composition the
 * daemon runs, bound to main's `MessagePortMain` by the port-agnostic
 * `serveAgentChannel` the daemon's WebSocket route also calls. One `projectHost`
 * actor per root decides which host a connection is served on and when a
 * released host closes (W6 RH-S5).
 *
 * Main sends the gateway and the credential; the model rides each admission
 * from the renderer, and the *workspace root* arrives per connection, because
 * one desktop app opens many projects and each launcher owns exactly one
 * directory. See
 * `docs/research/host-agnostic-transport-substrate-blueprint.md`.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { promises as fsPromises } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { MessageChannel } from 'node:worker_threads';

import { NodeFsChannel, NodeFsProviderClient } from '@taucad/filesystem/backend';
import {
  NodeFsAuthorityHost,
  repositoryLargeObjectStore,
  serveNodeFsProvider,
  toNodeFsPort,
} from '@taucad/filesystem/backend/node';
import { composeView } from '@taucad/filesystem/composed-view';
import { tauPathPolicy } from '@taucad/filesystem/path-registry';
import type { EmitterPort, ImportSourceGrant } from '@taucad/filesystem/backend/node';
import { serveAgentChannel } from '@taucad/agent-host/launcher';
import { readStored } from '@taucad/ids';
import { permissionRequestIdSchema, quitAttemptIdSchema, servicesQuestionIdSchema } from '@taucad/types/desktop-ids';
import { userIdSchema } from '@taucad/project-core/user-id';
import type { UserId } from '@taucad/project-core/user-id';
import { workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { DesktopShell } from '#services-host-shell.js';
import type { HostEvidence } from '@taucad/agent-observability/host-evidence';
import { desktopChatObserver, desktopHostBuild } from '#services-host-evidence.js';
import { createGatewayModelTransport } from '@taucad/agent-host';
import { createDeploymentModeResolver } from '@taucad/utils/deployment-mode';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import type { GatewayHostLabels } from '@taucad/agent-host/wire';
import {
  acpModelProbeTimeout,
  completeMachineBinding,
  createMachineSecretStore,
  createNodeMachineRuntime,
  createProjectHostActor,
  defaultMachineProviders,
  hostReleaseIdSchema,
  keyedResource,
  localMachineFacet,
  machineAgentGrants,
  machineRouteGrants,
  observeAdmissionRefusals,
  openMachineHostIdentity,
  openSecretVault,
  readProjectId,
} from '@taucad/host';
import type {
  AcpAdapter,
  HostMcpEndpoint,
  HostPreparableKernel,
  HostPrepareKernel,
  HostReleaseId,
  MachineHostIdentity,
  MachineSecretStore,
  ProjectHost,
  ProjectHostActor,
  ProjectHostOptions,
  RevisionEngineFailure,
} from '@taucad/host';
import {
  admissionRefusalReporter,
  createNodeHostTelemetry,
  machineOperationReporter,
  preparationReporter,
  reportingPrepareKernel,
} from '@taucad/host/telemetry';
import type { NodeHostTelemetry, ReportingConsent } from '@taucad/host/telemetry';
import { createChannelServer, wrapMessagePortMain } from '@taucad/rpc';
import { createHostAdmissionAuthority, hostActorIdSchema } from '@taucad/runtime/host';
import type { HostAdmissionAuthority } from '@taucad/runtime/host';
import { createNodeMachineHost, MachineHostStartInFlightError } from '@taucad/runtime/host/node';
import type { CreateNodeMachineHostInput, NodeMachineHost } from '@taucad/runtime/host/node';
import { machineCeremonyIdSchema, machineChannelProtocolVersion, withMachineCode } from '@taucad/runtime/machine';
import type { MachineArtifactReference, MachineBindingOutcome } from '@taucad/runtime/machine';
import type { HostToolFileSystem } from '@taucad/host/agent-tools';
import { createRuntimeClient } from '@taucad/runtime/client';
import { gitCommandActivity } from '@taucad/revisions/node';
import type { GitActivityEvent } from '@taucad/revisions/node';
import { packageVersion } from '@taucad/runtime/metadata';
import { electronUtilityMainTransport } from '@taucad/runtime/electron/renderer';
import { serveElectronFileSystemBridgePort } from '@taucad/runtime/electron/utility';
import { systemSkillBundles } from '@taucad/skills/resources';
import { createTerminalConcern } from '@taucad/desktop-terminal';
import type { TerminalConcernOptions } from '@taucad/desktop-terminal';

import { canonicalPath } from '#project-roots.js';
import { createGeometryRunnerClient } from '#geometry-runner-client.js';
import { agentRuntimeIdleMilliseconds, retireIdleClients } from '#idle-runtime-clients.js';
import type { createDesktopRuntime } from '#desktop-runtime.factory.js';
import { createPermissionHost } from '#permission-host.js';
import { createPermissionStore, permissionModeOfRun, recordShellCall } from '#permission-store.js';
import type { PermissionStore } from '#permission-store.js';
import type { ServicesQuestionId } from '@taucad/types/desktop-ids';

/**
 * Context label every dispatch on the channel carries.
 *
 * It is `serveAgentChannel`'s own default, and it is *not* a handshake — a
 * client that names another label is still served (verified by flipping this
 * literal: the T0 round trip stays green). It is pinned here anyway because the
 * contract handed to the agent-host program names it, so the value stays
 * greppable from both halves rather than living only as two defaults.
 */
const agentSessionKey = 'tau-agent';

/**
 * The host labels every gateway call from this utility carries (LW17): the desktop host and its stamped build. The
 * transport adds each call's model, and the session each run's kernel from its turn's snapshot.
 *
 * @returns The labels for the gateway transport.
 */
const desktopHostLabels = (): GatewayHostLabels => {
  const build = desktopHostBuild();
  return build === undefined ? { kind: 'desktop' } : { kind: 'desktop', build };
};

/**
 * How long a connection waits for main's `agentHost` frame. Milliseconds.
 *
 * Main posts this frame after the parallel CLI and model probes settle. The
 * model probe owns the longer budget; leave five seconds for cleanup and IPC
 * instead of expiring a valid discovery before its own deadline.
 */
const agentHostConfigTimeout = acpModelProbeTimeout + 5000;

/**
 * Compose the rejection a refused runtime-port request settles with.
 *
 * Main is the only process that knows why it refused — a utility guard, a root
 * it has not admitted — and this sentence is the whole path that reason takes
 * to the agent's tool error.
 *
 * @param reason - The `message` main sent with its refusal, if it sent one.
 * @returns The sentence to reject the pending request with.
 */
export const refusedRuntimePortMessage = (reason: unknown): string =>
  typeof reason === 'string' && reason.length > 0
    ? `Main refused the desktop runtime-port request: ${reason}`
    : 'Main refused the desktop runtime-port request.';

/** The machine host and the trusted seams only this utility may call. */
type MachineHostServices = Readonly<{
  host: NodeMachineHost;
  admission: HostAdmissionAuthority;
  identity: MachineHostIdentity;
  secrets: MachineSecretStore;
  providers: CreateNodeMachineHostInput['providers'];
}>;

/**
 * The project a renderer's agent frame names (project identity W8): the project id, which everything the API or the
 * repository reads names, and the working copy's route key, which names the copy's queue and its rating address.
 */
type FramedProject = Readonly<{ projectId: ProjectId; routeKey: WorkingCopyId }>;

type RuntimeFileSystemDisposer = {
  drain(): Promise<void>;
  force(): void;
};

type RuntimeFileSystemHandlers = Parameters<typeof serveElectronFileSystemBridgePort>[0];

/**
 * Stop runtime-filesystem admission and observe every dispatched reply before
 * its bridge is closed.
 *
 * The extra event-loop turn is intentional: the common bridge awaits the
 * handler promise and serializes its success or failure in later promise
 * continuations. Settling the drain in that same microtask would let quiesce
 * close the channel before the already-computed reply was posted.
 */
const drainingRuntimeFileSystem = (handlers: RuntimeFileSystemHandlers) => {
  const acceptedOperation = new AsyncLocalStorage<boolean>();
  // eslint-disable-next-line tau-lint/no-handrolled-fanout -- Resolvers of drain waits, each woken once and cleared together when the last reply flushes; not event subscriptions.
  const drained = new Set<() => void>();
  let pendingReplies = 0;
  let accepting = true;
  const markReplyFlushed = (): void => {
    pendingReplies -= 1;
    if (pendingReplies === 0) {
      for (const resolve of drained) {
        resolve();
      }
      drained.clear();
    }
  };
  const tracked = new Proxy(handlers, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') {
        return value;
      }
      const operation = value as (this: RuntimeFileSystemHandlers, ...args: unknown[]) => unknown;
      return async (...args: unknown[]): Promise<unknown> => {
        pendingReplies += 1;
        try {
          if (!accepting && acceptedOperation.getStore() !== true) {
            throw new Error('The runtime filesystem is quiescing and accepts no new operations.');
          }
          return await acceptedOperation.run(true, () => operation.apply(target, args));
        } finally {
          /* The bridge posts its reply from the promise continuation that runs
           * before this check-phase callback. */
          setImmediate(markReplyFlushed);
        }
      };
    },
  });
  return {
    handlers: tracked,
    stopAdmission(): void {
      accepting = false;
    },
    async drain(): Promise<void> {
      if (pendingReplies > 0) {
        await new Promise<void>((resolve) => {
          drained.add(resolve);
        });
      }
    },
  };
};

/**
 * One transferred port. Electron's `MessagePortMain` is both an
 * {@link EmitterPort} and the emitter-shaped port `serveAgentChannel`
 * normalises, so the two concerns take the same object without a cast.
 */
export type UtilityPort = EmitterPort & { start(): void; close(): void };

/** One `process.parentPort` message, structurally typed. */
export type UtilityMessage = {
  readonly data: unknown;
  readonly ports: readonly UtilityPort[];
};

/** Configuration main sends for launcher 2, minus the per-connection root. */
export type AgentHostConfig = {
  readonly gatewayBaseUrl: string;
  readonly systemPrompt: string;
  readonly tauApiUrl: string;
  readonly tauWebSocketUrl: string;
  /**
   * This launch started in safe mode (main decides it before `ready`): every project's revisions refuse Tau Cloud before
   * any request (W9 R5). Read once per project host, never live.
   */
  readonly safeMode?: boolean | undefined;
  /**
   * ACP adapters main resolved and probed (W4-ACP), or absent for Tau's own
   * runs only. Discovery is *main's* because main also advertises the ids to
   * the renderer through the preload bootstrap, and a second resolution here
   * could disagree with the rows the selector already drew.
   */
  readonly externalAgents?: readonly AcpAdapter[] | undefined;
};

/** Options for {@link createServicesHost}. */
export type ServicesHostOptions = {
  /** Host-owned authority metadata directory, outside every authored root. */
  readonly authorityDirectory?: string;
  /**
   * The per-user machine store, `<config>/machines`: printers, their
   * operations and requests, the store's identity and the file vault. Absent,
   * the `machines` concern is refused.
   */
  readonly machinesDirectory?: string;
  /** The app's old machine directory, imported once into the store when it is another directory. */
  readonly legacyMachinesDirectory?: string;
  /** `<userData>/permissions`, the permission store's home (W9). Absent, permission requests are refused. */
  readonly permissionsDirectory?: string;
  /**
   * `<userData>/agent-evidence`, where each project's agent-observability queue lives (T11). Absent, no project host
   * observes its chats.
   */
  readonly evidenceDirectory?: string;
  /** Reply to main with one permission request's answer (W9). */
  readonly permissionsAnswered?: (frame: PermissionAnswerFrame) => void;
  /**
   * Diagnostics sink; defaults to stdout, which main forwards to
   * `userData/logs`. `level` is omitted for the ordinary informational trace
   * and named only where a line is a refusal an operator has to find.
   */
  readonly log?: (event: string, detail?: unknown, level?: 'info' | 'warn') => void;
  /** Injected for tests. */
  readonly serve?: typeof serveNodeFsProvider;
  /** Injected rooted Electron filesystem bridge server for tests. */
  readonly serveRuntimeFileSystem?: typeof serveElectronFileSystemBridgePort;
  /** Ask main to mint a runtime port for this already-admitted project. */
  readonly requestRuntimePort?: (workspaceRoot: string) => Promise<{
    readonly port: UtilityPort;
    release(reason: 'requested' | 'operation-timeout'): void;
  }>;
  /** Ask main for one runner channel into the separately supervised geometry slot. */
  readonly requestGeometryPort?: (workspaceRoot: string) => Promise<UtilityPort>;
  /**
   * Tell main a candidate turn's checkout is (or is no longer) a runtime root.
   *
   * Main answers `requestRuntimePort` only for a registered context
   * (`services-broker.ts`), and a turn checkout is not a project — so without
   * this a candidate turn's kernel and GeoSpec tools would render the project
   * tree while its file tools write the checkout (V19).
   */
  readonly runtimeContext?: (action: 'register' | 'release', checkoutRoot: string, projectRoot: string) => void;
  /**
   * The `git` this app records with (OQ-B8, OQ3).
   *
   * Absent, it comes from `PATH` — which on a Finder launch is
   * `/usr/bin:/bin:/usr/sbin:/sbin` and holds no Homebrew `git-lfs`. Main
   * passes the `git` the bundle ships, whose own exec path carries `git-lfs`;
   * `git lfs` is never a second binary this host has to name.
   */
  readonly gitExecutable?: string | undefined;
  /**
   * Answer main's `quiesce` control frame once every project is settled (W19).
   *
   * Quit used to kill this utility outright: `services-broker.dispose()` calls
   * `utility.kill()` and `ServicesHost.dispose()` is synchronous
   * fire-and-forget, so a launcher's `close()` — which is what records the
   * close revision and waits for `awaitSyncSettled` — never ran to completion.
   * Main now asks first and waits, bounded, for this reply.
   */
  readonly quiesced?: (outcome: ServicesHostQuiesceOutcome) => void;
  /**
   * Build a project's turn placement from its revisions (W8 TS-S4, D13), exactly as `createProjectHost` takes it on the
   * daemon. Absent, turns run where the host's own checkouts put them.
   */
  readonly turnPlacement?: ProjectHostOptions['turnPlacement'];
  /**
   * The agent's `prepare_kernel` (W6 phase 2): main prepares each kernel, in the same preparation the viewer's
   * first-use download runs, and these are the kernels it takes. Absent, the agent has no `prepare_kernel`.
   */
  readonly nativeKernels?: Readonly<{ prepare: HostPrepareKernel; preparable: readonly HostPreparableKernel[] }>;
  /**
   * Runtime telemetry (T19): the API this utility reports to, the app's release and the CLI config directory that
   * holds `tau telemetry on|off`. Reports go under route `desktop`, only under the renderer's consent as main relays it
   * (`telemetryConsent`), so `unknown` and `denied` send nothing. Absent, the machine host's operations and refused
   * admissions and the agent's `prepare_kernel` are not reported.
   */
  readonly runtimeTelemetry?: Readonly<{
    apiOrigin: string;
    release: string;
    configDir: string;
    /** The build's `tauTelemetryHostCloudBuild`. */
    cloudBuild: boolean;
    /** The environment the device preference is read from; `process.env` unless a test names another. */
    env?: Readonly<Record<string, string | undefined>>;
    fetch?: typeof globalThis.fetch;
  }>;
  /** Reply to main once one project launcher has fully stopped. */
  readonly agentHostReleased?: (requestId: HostReleaseId, error?: string) => void;
  /**
   * Reply to main with the open host's answer to one rating it relayed (chat reconnect D11): `held` once that host's
   * feedback reporter settled it, else `pending`. `request` is the broker's correlation token for that one question: a
   * counter main mints and forgets once answered, naming no entity.
   */
  readonly agentHostRatingAnswered?: (request: string, answer: 'held' | 'pending') => void;
  /** Reply to main with one binding ceremony's outcome, or why it failed. */
  readonly machineBindingCompleted?: (
    requestId: ServicesQuestionId,
    result: Readonly<{ outcome: MachineBindingOutcome }> | Readonly<{ error: string; code?: string }>,
  ) => void;
  /** Reply to main with the machines a streamed run is feeding now, by name, so quit can refuse (Q-streamed-host). */
  readonly machinesStreaming?: (requestId: ServicesQuestionId, machines: readonly StreamingMachine[]) => void;
  /** Reply to main with how many human Terminal sessions this utility serves, so quit can ask first (T15). */
  readonly terminalSessionsAnswered?: (requestId: ServicesQuestionId, sessions: number) => void;
  /** The contained shell the agent's `shell` tool runs on (`services-host-shell.ts`); absent, no project offers it. */
  readonly shell?: DesktopShell | undefined;
  /** The desktop shell probe the `terminal` concern opens human sessions through; absent, each is refused. */
  readonly terminalShell?: TerminalConcernOptions['shell'];
  /** Tell main this project can record nothing, so a person is told (W5). */
  readonly onRevisionsUnavailable?: (
    workspaceRoot: string,
    event: Readonly<{ reason: string; missing: readonly string[] }>,
  ) => void;
  /**
   * Tell main a revision-engine command failed, so its error reporting can send it redacted. The failure is raw: its
   * `detail` is git's own stderr, which main redacts before anything leaves the machine.
   */
  readonly onRevisionEngineFailure?: (failure: RevisionEngineFailure) => void;
};

/** Result returned to main after a graceful quiesce request. */
export type ServicesHostQuiesceOutcome =
  | Readonly<{ type: 'quiesced' }>
  | Readonly<{ type: 'quiesce-failed'; message: string }>
  | QuiesceRefusal;

/**
 * Quiescence refused before anything closed (Q-streamed-host): a streamed run is feeding a machine, or this utility
 * could not tell whether one is and main did not say the person chose to quit anyway.
 */
export type QuiesceRefusal =
  | Readonly<{ type: 'quiesce-refused'; reason: 'streaming'; machines: readonly StreamingMachine[] }>
  | Readonly<{ type: 'quiesce-refused'; reason: 'streaming-unknown'; message: string }>;

/** What {@link ServicesHost.quiesce} throws when it refuses; nothing was closed, and a later quiesce asks again. */
export class ServicesQuiesceRefusedError extends Error {
  public readonly refusal: QuiesceRefusal;

  public constructor(refusal: QuiesceRefusal) {
    super(refusal.reason === 'streaming' ? 'A program is streaming to a machine.' : refusal.message);
    this.name = 'ServicesQuiesceRefusedError';
    this.refusal = refusal;
  }
}

/** The services host, seen by its entry and by tests. */
export type ServicesHost = {
  /** The permission store, the one reader and writer of chat modes (W9); its `permissionModeOfRun` feeds the shell. */
  readonly permissions: PermissionStore | undefined;
  /** Handle one `process.parentPort` message. */
  handleMessage(message: UtilityMessage): void;
  /** Whether a renderer-named root may be served. */
  isTrustedRoot(root: string): boolean;
  /** Main's agent configuration, once it has sent the frame. */
  agentHostConfig(): AgentHostConfig | undefined;
  /**
   * Settle every project this utility serves, then resolve (W19, D31).
   *
   * Each launcher wraps its project's revision actor tree (`revisions.record`),
   * so closing it takes the `close` cut and then awaits W13's `awaitSyncSettled`
   * through `ProjectRevisions.release()`. This never reimplements that wait; it
   * is the one place that lets it finish before the process goes.
   *
   * Refused first, with nothing closed, while a streamed run feeds a machine, or while that cannot be read unless
   * `quitIfStreamingUnknown` says the person chose to quit anyway ({@link ServicesQuiesceRefusedError}).
   */
  quiesce(options?: MachineQuitDecision): Promise<void>;
  /** Release project runtimes when the owning utility exits. */
  dispose(): void;
};

/**
 * Build the services host.
 *
 * @param options - Diagnostics sink and injected seams.
 * @returns The host.
 */
/** How long a filesystem request waits for an import grant main has not sent yet (W7.4). */
const importGrantWaitMilliseconds = 2000;

/** An import grant as main sends it: the chosen entry, its identity, and the window it was minted for. */
type HeldImportGrant = Readonly<{
  grant: string;
  path: string;
  kind: 'directory' | 'file';
  identity: Readonly<{ dev: string; ino: string }>;
  owner: string;
}>;

/* One grant from main's frame, or nothing for a malformed one. */
const heldImportGrant = (entry: unknown): HeldImportGrant | undefined => {
  const { grant, path, kind, identity, owner } = (entry ?? {}) as Record<string, unknown>;
  const { dev, ino } = (identity ?? {}) as Record<string, unknown>;
  return typeof grant === 'string' &&
    typeof path === 'string' &&
    isAbsolute(path) &&
    (kind === 'directory' || kind === 'file') &&
    typeof dev === 'string' &&
    typeof ino === 'string' &&
    typeof owner === 'string'
    ? { grant, path, kind, identity: { dev, ino }, owner }
    : undefined;
};

/** One admitted root: its canonical spelling once known, and whether finding it ran out of time. */
type TrustedRoot = { canonical?: string; isSettled: boolean; readonly settled: PromiseWithResolvers<void> };

/**
 * How long a port request that names an admitted root by a spelling not matched
 * yet waits for the background `realpath` calls before it is refused.
 */
const trustedRootSettleMilliseconds = 2000;

/** Background `realpath` calls of admitted roots in flight at once (blueprint D8). */
const maxTrustedRootCanonicalisations = 2;

export const createServicesHost = (options: ServicesHostOptions = {}): ServicesHost => {
  /* The renderer's Machines setting (Experimental, off by default), as each agent connection and each change of the
   * setting (`machines-setting`) last told it. The setting is the one gate: a window that has it off never dials
   * machines itself, and this keeps the agent's machine tools to the same answer. */
  let agentMachinesAdmitted = false;
  /* When the renderer read the answer above. Each answer carries its own read time, and only a newer one replaces it:
   * a connection that read `on` before the person turned Machines off never turns it back on, whichever of the two
   * reaches this process first. */
  let agentMachinesAsOf = Number.NEGATIVE_INFINITY;
  /**
   * Take the renderer's Machines setting if it is newer than the one held.
   *
   * @param enabled - Whether Machines is on.
   * @param asOf - When the renderer read it; an answer without a finite time is ignored.
   */
  const takeMachinesSetting = (enabled: boolean, asOf: unknown): void => {
    if (typeof asOf === 'number' && Number.isFinite(asOf) && asOf > agentMachinesAsOf) {
      agentMachinesAsOf = asOf;
      agentMachinesAdmitted = enabled;
    }
  };
  const log =
    options.log ??
    ((event: string, detail?: unknown, level?: 'info' | 'warn'): void => {
      // oxlint-disable-next-line no-console -- forwarded to userData/logs through main's stdio
      console.log(
        `[services] ${level === undefined ? '' : `${level} `}${event}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`,
      );
    });
  /* W8 diagnostics: each Git process of this realm that ran a second or longer, and each store open with the Git it
   * ran, as `services.git-command` and `services.git-phase` lines. Subcommands, phases and milliseconds only. */
  const stopGitActivity = gitCommandActivity.observe((event: GitActivityEvent) => {
    log(`git-${event.type}`, event);
  });
  const {
    agentHostRatingAnswered,
    agentHostReleased,
    authorityDirectory,
    gitExecutable,
    legacyMachinesDirectory,
    machineBindingCompleted,
    machinesDirectory,
    machinesStreaming,
    terminalSessionsAnswered,
    nativeKernels,
    onRevisionEngineFailure,
    onRevisionsUnavailable,
    quiesced,
    requestRuntimePort,
    requestGeometryPort,
    runtimeContext,
    shell,
    turnPlacement,
  } = options;
  const serve = options.serve ?? serveNodeFsProvider;
  const serveRuntimeFileSystem = options.serveRuntimeFileSystem ?? serveElectronFileSystemBridgePort;
  const authority =
    authorityDirectory === undefined
      ? undefined
      : new NodeFsAuthorityHost({
          authorityDirectory: () => authorityDirectory,
          /* Electron enforces one app process, and this stable userData owner
           * survives utility restarts. The authority queues only overlapping
           * physical resources, so this shared OS lease does not serialize
           * unrelated files. */
          authorityIdentity: () => 'desktop',
        });
  /**
   * Admitted roots by the spelling main published, each with its canonical
   * spelling once a background `realpath` settles (blueprint D8, B30). A root
   * on a mount that stopped answering is never canonicalised on a request's
   * path, so it cannot stall a request for another root.
   */
  const trustedRoots = new Map<string, TrustedRoot>();
  const canonicalisation = { active: 0, queue: [] as Array<() => void> };
  const releaseCanonicalisationSlot = (): void => {
    const next = canonicalisation.queue.shift();
    if (next === undefined) {
      canonicalisation.active -= 1;
      return;
    }
    next();
  };
  const settleCanonical = async (stored: string, entry: TrustedRoot): Promise<void> => {
    try {
      entry.canonical = await fsPromises.realpath(stored);
    } catch {
      /* Unresolvable now: a request matches the stored spelling only. */
    } finally {
      /* The slot is held until `realpath` returns: a hung call
       * holds a libuv thread, and at most two may (blueprint D1). */
      releaseCanonicalisationSlot();
      entry.isSettled = true;
      entry.settled.resolve();
    }
  };
  const canonicaliseInBackground = (stored: string, entry: TrustedRoot): void => {
    const start = (): void => {
      // async-iife: bootstrap -- canonicalisation runs behind requests, which never wait for it.
      void settleCanonical(stored, entry);
    };
    if (canonicalisation.active < maxTrustedRootCanonicalisations) {
      canonicalisation.active += 1;
      start();
    } else {
      canonicalisation.queue.push(start);
    }
  };

  const candidateRoots = new Map<string, number>();
  /**
   * The large-object store each root lands objects from (W11.3): a project's
   * live root its own repository's, and an admitted checkout the store its
   * admission named, while admitted. Resolved here, by root, never from the
   * wire: a write names an object, not a path (I6).
   */
  const largeObjectStores = new Map<string, string>();
  /**
   * The sources a person chose to import (W7.4), by the grant main minted
   * when they chose them: the renderer names a grant, and the host lists and
   * copies the source by it, so no host path for an import ever comes from
   * the renderer (I6). Replaced whole by each `importGrants` frame.
   */
  let importGrants = new Map<string, HeldImportGrant>();
  /* Woken on each `importGrants` frame: a request may arrive on its own port before the frame naming its grant. */
  // eslint-disable-next-line tau-lint/no-handrolled-fanout -- Resolvers of bounded grant waits, woken when a grants frame lands; not event subscriptions.
  const importGrantWaiters = new Set<() => void>();
  /**
   * The grant a window's filesystem connection may resolve (W7.4): only one
   * minted for that window. A grant not seen yet is waited for, a bounded
   * time, since main sends it on another channel just before the renderer can
   * ask; anything else is refused at once.
   */
  const importGrantFor = async (grant: string, owner: string | undefined): Promise<ImportSourceGrant | undefined> => {
    if (owner === undefined) {
      return undefined;
    }
    const deadline = Date.now() + importGrantWaitMilliseconds;
    while (!importGrants.has(grant) && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- each frame is waited for in turn, until the deadline.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(wake, Math.max(0, deadline - Date.now()));
        function wake(): void {
          clearTimeout(timer);
          importGrantWaiters.delete(wake);
          resolve();
        }
        importGrantWaiters.add(wake);
      });
    }
    const held = importGrants.get(grant);
    return held?.owner === owner ? { path: held.path, kind: held.kind, identity: held.identity } : undefined;
  };
  // eslint-disable-next-line tau-lint/no-handrolled-fanout -- Owned disposal registry for the served filesystems, not event subscriptions.
  const nodeFileSystemDisposers = new Set<() => Promise<void>>();
  const runtimeFileSystemDisposers = new Set<RuntimeFileSystemDisposer>();
  /* One `projectHost` actor per workspace root (W6 RH-S5), outliving every
   * connection to it: a run keeps executing with zero clients attached, which is
   * the whole point of the portable host. It leaves the map when it ends. */
  const projectHosts = new Map<string, ProjectHostActor>();
  const retiredProjectHosts = new Set<ProjectHostActor>();
  /* Renderer ports held for the actor that serves or refuses them, by connection id. */
  const connections = new Map<string, UtilityPort>();
  let connectionCount = 0;
  /* Quiesce and dispose wait for each actor's `shutdown` answer, by request id. */
  const shutdowns = new Map<string, (failure: string | undefined) => void>();
  type DesktopRuntime = ReturnType<typeof createDesktopRuntime>;
  type DesktopClient = ReturnType<typeof createRuntimeClient<DesktopRuntime>>;
  let disposed = false;
  let quiescing = false;
  let quiescence: Promise<void> | undefined;
  /* Main's quit question holds the machine host's starts from its read until quit closes the host or main calls the
   * quit off (`machines-resume`), so the "nothing streams" main acts on before the renderer quiesces stays true:
   * the utility's quiesce then has nothing new to find and never refuses after the renderer let go. */
  let heldStarts: (() => void) | undefined;
  /* Counts main's quit questions and call-offs, so a hold that lands after its quit was called off lets go at once. */
  let quitAttempt = 0;
  let activeQuitRequest: string | undefined;
  /** The quit attempt whose Terminal question holds new shell starts (T15). */
  let terminalHoldAttempt: string | undefined;
  const releaseHeldStarts = (): void => {
    heldStarts?.();
    heldStarts = undefined;
  };
  /* The API's deployment answer, asked at each run's admission (D1): it, not the build, chooses whether a run carries
   * the billing layer. One per host, in memory, so every project it opens shares the channel's cached answer. */
  const deployment = createDeploymentModeResolver();
  let authToken: string | undefined;
  /** The signed-in account's user id, which main reads from `get-session` and sends with the bearer. */
  let sessionPrincipal: UserId | undefined;
  /** The signed-in account's display name, sent with its id; the Terminal's git commits under both. */
  let sessionPrincipalName: string | undefined;
  /**
   * The renderer's resolved telemetry consent as desktop main relays it (`telemetryConsent` frame, AR-W6-02). Read per
   * settled sync attempt, so a change applies to every open project; until main says it, `unknown` sends nothing.
   */
  let telemetryConsent: ReportingConsent = 'unknown';
  /**
   * T19: the utility's runtime reporter, under route `desktop`: one `machine` entry per new machine operation, one
   * `admit` entry per refused machine admission and one `prepare` entry per settled agent preparation. Consent is the
   * renderer's, read at every record and send; the bearer and principal are main's, read per identity check.
   */
  const telemetryTarget = options.runtimeTelemetry;
  const runtimeTelemetry: NodeHostTelemetry | undefined =
    telemetryTarget === undefined
      ? undefined
      : createNodeHostTelemetry({
          route: 'desktop',
          release: telemetryTarget.release,
          apiOrigin: telemetryTarget.apiOrigin,
          configDir: telemetryTarget.configDir,
          env: telemetryTarget.env ?? process.env,
          cloudBuild: telemetryTarget.cloudBuild,
          /*
           * Main already read the principal from `get-session` and sends it with the bearer. A bearer main published
           * before its `get-session` answered is not signed out: entries stay held until the principal, and with it
           * the account's usage-metrics preference, resolves.
           */
          readIdentity: async () =>
            authToken === undefined
              ? { kind: 'signed-out' }
              : sessionPrincipal === undefined
                ? { kind: 'unresolved', reason: 'session-failed' }
                : { kind: 'signed-in', authorization: `Bearer ${authToken}`, principalId: sessionPrincipal },
          rendererConsent: () => telemetryConsent,
          platform: process.platform,
          ...(telemetryTarget.fetch === undefined ? {} : { fetch: telemetryTarget.fetch }),
        });
  let agentHostConfig: AgentHostConfig | undefined;
  /* One machine host per utility lifetime: opened on the first machines
   * concern or ceremony, surviving every renderer reload, closed on quiesce.
   * A job names its project by `tau.json` id; these are the project
   * roots each id was last found at. */
  let machineHost: Promise<MachineHostServices> | undefined;
  let projectRoots = new Map<string, readonly string[]>();
  /** Connections parked until main's `agentHost` frame lands. @see serveAgentHost */
  // eslint-disable-next-line tau-lint/no-handrolled-fanout -- Resolvers of connections parked until the agentHost frame, each woken once; not event subscriptions.
  const agentHostConfigWaiters = new Set<() => void>();
  let internalAuthorityStopped: Promise<void> | undefined;
  /* V7: the utility's own MCP surface. One loopback listener for the whole
   * utility — mounted *inside* the `agentHost` concern rather than as a member
   * of `servicesConcerns`, because it faces the adapter child over HTTP, not
   * the renderer over a `MessagePortMain` (VI6). One endpoint per workspace
   * root beneath it, each on its own route, because the tool registry it
   * dispatches into is per root and one desktop app opens many projects: the
   * route belongs to the root's actor, and each host it opens mounts its own. */
  const mcpEndpoints = new Map<string, HostMcpEndpoint>();
  /** Each open project host's agent-observability evidence, by its copy's route key, for the ratings main relays. */
  const chatEvidence = new Map<string, HostEvidence>();
  let mcpServer: Server | undefined;
  let mcpOrigin = '';

  /** Bind the utility's single loopback listener, once. */
  const listenForMcp = (): void => {
    if (mcpServer) {
      return;
    }
    const server = createServer((request, response) => {
      const endpoint = mcpEndpoints.get(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      if (!endpoint) {
        response.writeHead(404).end();
        return;
      }
      /* async-iife: bootstrap. The endpoint owns its own refusals; a throw here
       * would take the whole services utility down over one adapter's frame. */
      const answer = async (): Promise<void> => {
        try {
          await endpoint.handle(request, response);
        } catch (error) {
          log('mcp.failed', {
            message: error instanceof Error ? error.message : String(error),
          });
          if (!response.headersSent) {
            response.writeHead(500, { 'content-type': 'application/json' });
          }
          response.end();
        }
      };
      void answer();
    });
    mcpServer = server;
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      mcpOrigin = typeof address === 'object' && address !== null ? `http://127.0.0.1:${String(address.port)}` : '';
      log('mcp-listening', { origin: mcpOrigin });
    });
  };

  /* Physical spellings on both sides, the comparison main's own registry makes
   * (`project-roots.ts`). Main names a project by its realpath when it mints
   * the kernel's filesystem port while the grant holds the spelling the person
   * picked, and under `$TMPDIR` those differ by `/private`. */
  const isTrustedRoot = (root: string): boolean => {
    if (!isAbsolute(root)) {
      return false;
    }
    /* Until its background `realpath` settles, the exact spelling main
     * published is admitted as is: its physical spelling can differ (Windows
     * short names such as `C:\\Users\\RUNNER~1`, macOS `/var` → `/private/var`).
     * Once settled, the physical target is checked against the settled
     * canonical spelling, so a retargeted link is refused. */
    const published = trustedRoots.get(resolve(root));
    if (published !== undefined && !published.isSettled) {
      return true;
    }
    const candidate = canonicalPath(root);
    const spelled = resolve(root);
    /* Descendants are admitted because projects live inside Home
     * (`userData/home/<project>`); the `sep` suffix keeps `…/home-evil` from
     * matching `…/home`. */
    const isWithin = (path: string, trusted: string): boolean => path === trusted || path.startsWith(trusted + sep);
    /* A root is matched by the spelling main published and, once its background
     * `realpath` settles, by its canonical spelling. No root is canonicalised on
     * a request's path ahead of need: a hung mount would hold this event loop
     * (blueprint D8). */
    for (const [stored, entry] of trustedRoots) {
      if (isWithin(candidate, stored) || (entry.canonical !== undefined && isWithin(candidate, entry.canonical))) {
        return true;
      }
      /* A request that names the root by its published, non-canonical spelling
       * before that root has settled (an 8.3 `RUNNER~1` profile on Windows,
       * `/var` for `/private/var` on macOS). Its own `realpath` above has just
       * answered on the same mount, so the root is canonicalised here, and the
       * comparison stays physical: a symlink under the root that leaves it is
       * still refused. */
      if (entry.canonical === undefined && isWithin(spelled, stored) && isWithin(candidate, canonicalPath(stored))) {
        return true;
      }
    }
    return false;
  };

  /**
   * Whether a port request's root is admitted, waiting a bounded time for the
   * background `realpath` calls when no spelling matches yet: main names a
   * project by its realpath when it mints a port, which can arrive right after
   * the roots that admit it. The wait is asynchronous, so no request for
   * another root waits on it.
   */
  const unsettledTrustedRoots = (): TrustedRoot[] =>
    [...trustedRoots.values()].filter((entry) => entry.canonical === undefined && !entry.isSettled);
  const isTrustedRootSettled = async (root: string, isTrusted: (candidate: string) => boolean): Promise<boolean> => {
    if (isTrusted(root)) {
      return true;
    }
    const pending = unsettledTrustedRoots().map(async (entry) => entry.settled.promise);
    if (pending.length === 0) {
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, trustedRootSettleMilliseconds);
      timer.unref();
    });
    await Promise.race([Promise.all(pending), deadline]);
    clearTimeout(timer);
    return isTrusted(root);
  };

  const terminals = createTerminalConcern({
    shell: options.terminalShell,
    isTrustedRoot,
    canonicalRoot: canonicalPath,
    /* Read at each open: a session opened after a sign-in, a sign-out or an account switch commits as the new state. */
    account: () =>
      sessionPrincipal === undefined
        ? undefined
        : {
            id: sessionPrincipal,
            ...(sessionPrincipalName === undefined ? {} : { name: sessionPrincipalName }),
          },
    log,
  });

  const isInternalRoot = (root: string): boolean => {
    if (isTrustedRoot(root)) {
      return true;
    }
    const candidate = canonicalPath(root);
    /* Candidate checkouts are recorded by `resolve()` below, so they are
     * canonicalised here rather than at admission. */
    return [...candidateRoots].some(([admitted]) => {
      const trusted = canonicalPath(admitted);
      return candidate === trusted || candidate.startsWith(trusted + sep);
    });
  };

  const permissions =
    options.permissionsDirectory === undefined
      ? undefined
      : createPermissionStore({
          directory: options.permissionsDirectory,
          onError: (event, message) => {
            log(event, message, 'warn');
          },
        });
  const permissionHost =
    permissions === undefined
      ? undefined
      : createPermissionHost({
          store: permissions,
          /* A root main has just published is waited for, bounded, so a new chat's seed is not refused (R12). */
          isTrustedRoot: async (root) => isTrustedRootSettled(root, isTrustedRoot),
          answer: (frame) => options.permissionsAnswered?.(frame),
          log,
        });

  const internalPorts = authority === undefined ? undefined : new MessageChannel();
  const stopInternalAuthority =
    authority === undefined || internalPorts === undefined
      ? undefined
      : /* The reserved layout every provider this host opens enforces, so a
         * symlink inside a checkout cannot resolve onto the control plane (G0-6). */
        serve(toNodeFsPort(internalPorts.port1), {
          allowRoot: isInternalRoot,
          authority,
          policy: tauPathPolicy,
          largeObjectStore: (root) => largeObjectStores.get(resolve(root)),
        }).close;
  const internalChannel =
    internalPorts === undefined ? undefined : new NodeFsChannel(toNodeFsPort(internalPorts.port2));

  const providerForAgentRoot = (root: string): NodeFsProviderClient => {
    const canonicalRoot = resolve(root);
    if (!internalChannel || !isInternalRoot(canonicalRoot)) {
      throw Object.assign(new Error(`The desktop services host refused an unadmitted filesystem root: ${root}`), {
        code: 'EACCES',
      });
    }
    return new NodeFsProviderClient(internalChannel, canonicalRoot, {
      largeObjectSources: largeObjectStores.has(canonicalRoot),
    });
  };

  /**
   * The agent's view of one admitted root, for whatever executes project code.
   *
   * Typed as {@link HostToolFileSystem} for the same reason the tool registry is:
   * the client arms its watcher asynchronously, a shape `WatchableFileSystem`
   * does not describe, and a view composes over the provider's unwatched face
   * while the bridge keeps serving the client's own watch.
   */
  const executorViewFor = (root: string) => {
    const checkout: HostToolFileSystem = providerForAgentRoot(root);
    return composeView({ filesystem: checkout }, { consumer: 'agent', policy: tauPathPolicy });
  };

  // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the repeated-stop contract.
  const stopAuthority = (): Promise<void> => {
    internalAuthorityStopped ??= (async (): Promise<void> => {
      await stopInternalAuthority?.();
      internalChannel?.close();
      internalPorts?.port1.close();
      internalPorts?.port2.close();
    })();
    return internalAuthorityStopped;
  };

  /**
   * The folders directly inside `directory`, skipping dot folders such as
   * `.tau`; none when it is missing or no longer admitted.
   *
   * @param directory - An absolute directory under an admitted root.
   * @returns Their absolute paths.
   */
  const childDirectories = async (directory: string): Promise<string[]> => {
    try {
      const entries = await providerForAgentRoot(directory).readdirWithStats('');
      return entries
        .filter((entry) => entry.type === 'dir' && !entry.name.startsWith('.'))
        .map((entry) => join(directory, entry.name));
    } catch {
      return [];
    }
  };

  /**
   * Find every project the admitted roots hold, by the `tau.json` id of each
   * immediate child, and keep the answer for the next lookup.
   *
   * @returns Project roots by id; an id two folders share names both.
   */
  const scanProjectRoots = async (): Promise<ReadonlyMap<string, readonly string[]>> => {
    const children = await Promise.all([...trustedRoots.keys()].map(async (root) => childDirectories(root)));
    const found = new Map<string, string[]>();
    for (const [root, id] of await Promise.all(
      children.flat().map(async (root) => [root, await readProjectId(providerForAgentRoot(root))] as const),
    )) {
      if (id !== undefined) {
        found.set(id, [...(found.get(id) ?? []), root]);
      }
    }
    projectRoots = found;
    return found;
  };

  /**
   * Read a job's file from the project it names: each of the
   * project's roots, then its checkouts under the workspace's
   * `.tau/checkouts/<projectId>`, where a candidate turn's slice lands. Every
   * read goes through the internal authority, which refuses an unadmitted root.
   *
   * @param artifact - The request's reference.
   * @param roots - The project's roots.
   * @returns The first file whose digest matches, or `undefined`.
   */
  const readProjectArtifact = async (
    artifact: MachineArtifactReference,
    roots: readonly string[],
  ): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const checkouts = await Promise.all(
      roots.map(async (root) => childDirectories(join(dirname(root), '.tau', 'checkouts', artifact.projectId))),
    );
    for (const candidate of [...roots, ...checkouts.flat()]) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- the project first, then its checkouts; the first digest match wins.
        const bytes = await providerForAgentRoot(candidate).readFile(artifact.path);
        if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` === artifact.digest) {
          return bytes;
        }
      } catch {
        /* Not in this tree. */
      }
    }
    return undefined;
  };

  const openMachineHost = async (storeRoot: string): Promise<MachineHostServices> => {
    const identity = await openMachineHostIdentity(storeRoot);
    const authority = createHostAdmissionAuthority({ hostId: identity.hostId });
    /* T19: each refused admission is one `admit` entry; the refusal itself is the authority's own. */
    const admission =
      runtimeTelemetry === undefined
        ? authority
        : observeAdmissionRefusals(authority, admissionRefusalReporter(runtimeTelemetry));
    /* Main's allowlist forwards `TAU_SECRET_VAULT`, so automated runs keep
     * codes out of the person's keychain. Codes saved before the vault stay
     * readable from this directory's `secrets.json`. */
    const vault = openSecretVault({ directory: storeRoot, env: process.env });
    const secrets = createMachineSecretStore({ vault, legacyDirectory: storeRoot });
    log('machines.vault', { kind: vault.kind });
    const providers = await defaultMachineProviders();
    const host = await createNodeMachineHost({
      storeRoot,
      ...(legacyMachinesDirectory === undefined ? {} : { legacyStoreRoots: [legacyMachinesDirectory] }),
      ...identity,
      admission,
      providers,
      runtime: createNodeMachineRuntime({
        // ponytail: no native serial driver yet, so the real Grbl provider discovers nothing; add `serialport` here.
        secrets,
        /* The last scan's roots first; a miss, or roots that no longer hold
         * the file, rescans once, since projects appear, move and go. */
        readArtifact: async (artifact) => {
          const cached = projectRoots.get(artifact.projectId);
          let bytes = cached === undefined ? undefined : await readProjectArtifact(artifact, cached);
          if (bytes === undefined) {
            const scanned = await scanProjectRoots();
            bytes = await readProjectArtifact(artifact, scanned.get(artifact.projectId) ?? []);
          }
          if (bytes === undefined) {
            throw new Error('MACHINE_ARTIFACT_NOT_FOUND');
          }
          return bytes;
        },
        log: (entry) => {
          log('machines.provider', entry, entry.level === 'error' || entry.level === 'warning' ? 'warn' : undefined);
        },
      }),
      onError: (error) => {
        log('machines.error', error instanceof Error ? error.message : String(error), 'warn');
      },
      ...(runtimeTelemetry === undefined ? {} : { onOperation: machineOperationReporter(runtimeTelemetry) }),
    });
    log('machine-host-opened', { hostId: identity.hostId });
    return { host, admission, identity, secrets, providers };
  };

  // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the once-per-utility contract.
  const ensureMachineHost = (): Promise<MachineHostServices> => {
    if (activeQuitRequest !== undefined && machineHost === undefined) {
      return Promise.reject(new Error('Tau is reviewing a quit request. Cancel quitting to connect a machine.'));
    }
    if (machinesDirectory === undefined) {
      return Promise.reject(new Error('The desktop services host has no machine directory.'));
    }
    machineHost ??= (async (): Promise<MachineHostServices> => {
      try {
        return await openMachineHost(machinesDirectory);
      } catch (error) {
        /* A failed open is forgotten, so the next concern retries rather than
         * inheriting a rejection for the rest of the utility's life. */
        machineHost = undefined;
        throw error;
      }
    })();
    return machineHost;
  };

  const closeMachineHost = async (): Promise<void> => {
    const pending = machineHost;
    machineHost = undefined;
    if (pending === undefined) {
      return;
    }
    const { host } = await pending;
    await host.close();
    log('machine-host-closed');
  };

  /**
   * The machines a streamed run is feeding now, by name: the host's own answer (Q-streamed-host). Quitting would cut
   * such a run mid-way, and main keeps the computer awake while one runs.
   *
   * @returns The machines' names; none while the store is not open here.
   */
  const streamingMachines = async (): Promise<readonly StreamingMachine[]> => {
    const pending = machineHost;
    if (pending === undefined) {
      return [];
    }
    const { host, identity } = await pending;
    const streaming = await host.streamingMachines();
    return streaming.map(({ machineId, name }) => ({ hostId: identity.hostId, machineId, name }));
  };

  /**
   * Answer a machines connection the store cannot serve: every call and stream
   * rejects with `reason`, so the renderer can say why, and the channel closes
   * a moment after its first refusal, so the next call dials again and retries
   * the store.
   *
   * Says the machines protocol's own hello, so the client reads the refusal's
   * code rather than a failed handshake.
   *
   * @param port - The utility's leg of main's `MessageChannelMain`.
   * @param reason - Why the store is unavailable; its `code`, when it has one, travels with it.
   */
  const refuseMachines = (port: UtilityPort, reason: Error): void => {
    let closing: ReturnType<typeof setTimeout> | undefined;
    const refusal = (): Error => {
      if (closing === undefined) {
        /* Long enough for calls made together to read the same refusal. */
        closing = setTimeout(() => {
          server.dispose(reason.message);
          port.close();
        }, 1000);
        closing.unref();
      }
      return reason;
    };
    const server = createChannelServer({
      port: wrapMessagePortMain(port),
      sessionKey: 'machines-refused',
      hello: { server: 'machines', protocolVersion: machineChannelProtocolVersion },
      impl: {
        call: async () => {
          throw refusal();
        },
        listen: () => {
          throw refusal();
        },
      },
    });
  };

  /**
   * Bind one renderer or agent connection to the machine host over the transferred port.
   *
   * A machines connection names no project: printers belong to the store, and a
   * job names its own project. While another Tau app owns the store,
   * the connection is answered `MACHINE_STORE_OWNED_ELSEWHERE`.
   *
   * @param port - The utility's leg of main's `MessageChannelMain`.
   * @param caller - Who the session is for: the window's person, granted every operation, or the agent, whose
   * session the host issues as an agent with {@link machineAgentGrants}, whatever its calls claim.
   */
  const serveMachines = async (port: UtilityPort, caller: 'person' | 'agent'): Promise<void> => {
    let services: MachineHostServices;
    try {
      services = await ensureMachineHost();
    } catch (error) {
      const ownedElsewhere = (error as { readonly code?: unknown }).code === 'AUTHORITY_ALREADY_OWNED';
      const reason = error instanceof Error ? error.message : String(error);
      log('machines.unavailable', { reason: ownedElsewhere ? 'owned-elsewhere' : reason }, 'warn');
      if (quiescing || disposed) {
        port.close();
        return;
      }
      refuseMachines(
        port,
        ownedElsewhere
          ? Object.assign(new Error('MACHINE_STORE_OWNED_ELSEWHERE'), { code: 'MACHINE_STORE_OWNED_ELSEWHERE' })
          : error instanceof Error
            ? error
            : new Error(reason),
      );
      return;
    }
    if (quiescing || disposed) {
      port.close();
      return;
    }
    const session = services.host.issueSession(
      caller === 'agent'
        ? { actor: { kind: 'agent', id: hostActorIdSchema.parse('tau') }, grants: machineAgentGrants }
        : { actor: { kind: 'user', id: hostActorIdSchema.parse('desktop') }, grants: machineRouteGrants },
    );
    /* `@taucad/rpc` reports the port's death to the channel server, which
     * closes itself; the session is revoked with it. */
    const channel = services.host.serve({ port: wrapMessagePortMain(port), session });
    channel.onClose(() => {
      services.admission.revoke(session);
    });
    log('machines-served');
  };

  /**
   * One runtime client per tree, project or turn checkout. A client that died
   * without its port closing — a render timeout shuts the wire from this side —
   * is replaced on its next use; closing one terminates it.
   */
  const runtimeClients = keyedResource<string, DesktopClient>(
    async (root) => {
      if (!requestRuntimePort || agentHostConfig === undefined) {
        throw new Error('The desktop services host has no main runtime-port broker.');
      }
      const { tauApiUrl, tauWebSocketUrl } = agentHostConfig;
      const runtimeLease = await requestRuntimePort(root);
      /* No terminate on the port's `close`: the transport holds that close for
       * main's exit relay so the client can report the exit code and stderr,
       * and it releases the lease on its own way out. */
      return createRuntimeClient<DesktopRuntime>({
        transport: electronUtilityMainTransport({ port: runtimeLease.port, release: runtimeLease.release }),
        config: { tauApiUrl, tauWebSocketUrl },
      });
    },
    (client) => {
      client.terminate();
    },
    (client) => client.lifecycleState !== 'terminated',
  );
  /* A client close is a synchronous terminate; this only reports the rare failure. */
  const closeRuntimeClients = (close: () => Promise<void>): void => {
    // async-iife: bootstrap -- the callers release synchronously; the close owes them no answer.
    void (async (): Promise<void> => {
      try {
        await close();
      } catch (error) {
        log('runtime-client-close-failed', error instanceof Error ? error.message : String(error));
      }
    })();
  };
  /* D-DT-01: the renderer's own utility serves the open project; this one serves
   * tool calls only, so it goes once idle and the next call forks a fresh one. */
  const agentRuntimeClients = retireIdleClients({
    clients: runtimeClients,
    idleMilliseconds: agentRuntimeIdleMilliseconds,
    retire: (root, incarnation) => {
      closeRuntimeClients(async () => runtimeClients.close(root, incarnation));
    },
  });

  /**
   * Admit a turn checkout's root for one holder (a run or a revision capture).
   * The first admission registers it with main as a runtime context, because a
   * turn checkout is not a project; the last one releases that grant and
   * terminates its runtime client (V19).
   *
   * @param projectRoot - The project the checkout belongs to.
   * @returns The admission for {@link ProjectHostOptions.fileSystem}.
   */
  const admitCheckout =
    (projectRoot: string) =>
    (root: string, admission?: Readonly<{ largeObjectStore?: string }>): (() => void) => {
      const key = resolve(root);
      /* Checked before anything is admitted: only the project repository's own LFS store (I6). */
      const store =
        admission?.largeObjectStore === undefined || key === resolve(projectRoot)
          ? undefined
          : repositoryLargeObjectStore(projectRoot, admission.largeObjectStore);
      const held = candidateRoots.get(key) ?? 0;
      candidateRoots.set(key, held + 1);
      if (store !== undefined) {
        largeObjectStores.set(key, store);
      }
      if (held === 0) {
        runtimeContext?.('register', root, projectRoot);
      }
      let released = false;
      return () => {
        if (released) {
          return;
        }
        released = true;
        const remaining = (candidateRoots.get(key) ?? 1) - 1;
        if (remaining > 0) {
          candidateRoots.set(key, remaining);
          return;
        }
        candidateRoots.delete(key);
        if (key !== resolve(projectRoot)) {
          largeObjectStores.delete(key);
        }
        runtimeContext?.('release', root, projectRoot);
        closeRuntimeClients(async () => runtimeClients.close(root));
      };
    };

  /**
   * The roots each copy's hosts asked a runtime client for, by its actor's MCP route: the copies of one project share
   * the area their trees are in (OQ6), so an actor that goes closes only the clients of its own trees.
   */
  const copyRuntimeRoots = new Map<string, Set<string>>();

  /**
   * One project's host options, read each time its actor opens a host.
   *
   * @param workspaceRoot - The project root, canonical.
   * @param project - The renderer's project id and its working copy's route key.
   * @param route - The actor's MCP route.
   * @returns The options.
   */
  const projectHostOptions = (
    workspaceRoot: string,
    { projectId, routeKey }: FramedProject,
    route: string,
  ): ProjectHostOptions => {
    const config = agentHostConfig;
    if (config === undefined || internalChannel === undefined || authority === undefined) {
      throw new Error('The desktop agent host has no configuration or filesystem authority.');
    }
    /* The live root lands objects from its own repository's store, which the native port fills (W11.3). */
    largeObjectStores.set(resolve(workspaceRoot), join(workspaceRoot, '.git', 'lfs', 'objects'));
    const { evidenceDirectory } = options;
    return {
      workspaceRoot,
      /* The renderer's project id is the project's `tau.json` id: every slice
       * `request_job` records names it, and the artifact reader finds the
       * project by it. */
      projectId,
      /* The working copy the host routes: its live checkout is `/projects/<routeKey>` and a linked one
       * `/checkouts/<routeKey>/<id>`, as the page mounts them (project identity W8). */
      workingCopyId: routeKey,
      /* Desktop projects are immediate children of their connected workspace.
       * Keep linked worktrees in that workspace's private area by project id,
       * shared by every copy of the project there as on the browser leg: each
       * tree carries its owner's marker, and a job's artifact read looks here
       * by the project id it records (OQ6). */
      checkoutsDirectory: join(dirname(workspaceRoot), '.tau', 'checkouts', projectId),
      /* Where the page mounts each linked checkout's route from: the tree a worktree's registry records (OQ6). */
      checkoutsInRoot: `.tau/checkouts/${projectId}`,
      ...(gitExecutable === undefined ? {} : { gitExecutable }),
      fileSystem: {
        open: providerForAgentRoot,
        admit: admitCheckout(workspaceRoot),
        mutate: async (target, mutation) =>
          authority.run({ root: target.parentRoot, paths: [target.targetPath] }, mutation),
      },
      /* Rooted per run, exactly as the daemon does it: a candidate turn's kernel
       * and GeoSpec tools read the checkout its file tools write. */
      runtimeClient: async (root) => {
        copyRuntimeRoots.set(route, (copyRuntimeRoots.get(route) ?? new Set()).add(root));
        return agentRuntimeClients.get(root);
      },
      geospecRunner: async (root) => {
        if (!requestGeometryPort) {
          throw new Error('The desktop services host has no isolated geometry runner broker.');
        }
        const port = await requestGeometryPort(root);
        return createGeometryRunnerClient(port);
      },
      systemSkillBundles,
      ...(nativeKernels === undefined
        ? {}
        : {
            /* T19: each settled preparation the agent asks for is one `prepare` entry. */
            prepareKernel:
              runtimeTelemetry === undefined
                ? nativeKernels.prepare
                : reportingPrepareKernel(nativeKernels.prepare, preparationReporter(runtimeTelemetry)),
            preparableKernels: nativeKernels.preparable,
          }),
      apiBaseUrl: config.tauApiUrl,
      ...(config.safeMode === true ? { safeMode: true } : {}),
      syncTelemetryPlacement: 'desktop',
      /* PR-7 follow-up (AR-W6-02): sync attempts under the renderer's one consent rule, read per attempt. */
      syncTelemetryConsent: () => telemetryConsent,
      /* B1: every revision this host records names the desktop app as its leg. */
      via: 'desktop',
      /* W8 diagnostics: each turn admission's phases and the Git it waited on, ids and milliseconds only. */
      admissionTimed: (timing) => {
        log('turn-admission-timed', timing);
      },
      tauCredential: () => {
        const token = authToken;
        return token === undefined ? undefined : { apiBaseUrl: config.tauApiUrl, authorization: `Bearer ${token}` };
      },
      systemPrompt: config.systemPrompt,
      /* The channel's API answers whether a run is funded (D1), never the build. The bearer is resolved per
       * request, never captured: main refreshes it. The project id is the one the renderer's frame names, the id
       * `GET /v1/projects` lists, never the working copy's route key (project identity W8, I12). */
      modelTransport: createGatewayModelTransport({
        baseUrl: config.gatewayBaseUrl,
        projectId,
        auth: () => authToken,
        /* LW17: the host and build the desktop's own evidence reports, so one run reads one release. */
        hostLabels: desktopHostLabels(),
        billing: {
          /* An unknown answer refuses the run before any model call (I1). */
          deployment: async () => deployment.mode(config.gatewayBaseUrl),
          /* A funded run names the account an attempt charges (GI-Q6). */
          principal: () => sessionPrincipal,
        },
      }),
      /* The desktop rides the signed-in session (RH-R13), naming its account so a resume refuses another's
       * attempt (GI-Q6). Read per admission: main re-sends both on every sign-in, refresh and sign-out. */
      credential: () => {
        const principal = sessionPrincipal;
        return principal === undefined ? { mode: 'session' } : { mode: 'session', principal };
      },
      ...(turnPlacement === undefined ? {} : { turnPlacement }),
      /* T11: summaries of the chats this host leads, only under the server's current grant for this account. */
      ...(evidenceDirectory === undefined
        ? {}
        : {
            observeChats: (read) => {
              const evidence = desktopChatObserver({
                directory: evidenceDirectory,
                apiBaseUrl: config.tauApiUrl,
                projectId,
                /* One queue per working copy, by its route key, which a rename or move of the folder keeps (project
                 * identity W7); the reports name the project id above (W8). */
                routeKey,
                principal: () => sessionPrincipal,
                token: () => authToken,
              })(read);
              /* The copy's open host is the one a rating from the renderer reaches (LW8). The rating frame and this
               * map name the copy by its route key: two copies of one project are two hosts (project identity W8). */
              chatEvidence.set(routeKey, evidence);
              return {
                onChatQuiescent: evidence.onChatQuiescent,
                close: () => {
                  if (chatEvidence.get(routeKey) === evidence) {
                    chatEvidence.delete(routeKey);
                  }
                  evidence.close();
                },
              };
            },
          }),
      ...(shell === undefined
        ? {}
        : {
            shell: (checkouts, chatOfRun) => {
              return shell.forProject(
                workspaceRoot,
                checkouts,
                permissions === undefined
                  ? undefined
                  : {
                      permissionModeOf: permissionModeOfRun(permissions, workspaceRoot, chatOfRun),
                      recordCall: async ({ request, output }) =>
                        recordShellCall(permissions, {
                          projectRoot: workspaceRoot,
                          chatId: chatOfRun(request.runId),
                          runId: request.runId,
                          toolCallId: request.toolCallId,
                          widened: request.input.access !== undefined,
                          output,
                        }),
                    },
              );
            },
          }),
      /* The adapters main resolved, with the `tau` MCP server on this utility's
       * own loopback listener (V7); the port is known once the socket binds. */
      ...(config.externalAgents?.length
        ? {
            externalAgents: {
              agents: config.externalAgents,
              mcpUrl: () => (mcpOrigin === '' ? '' : `${mcpOrigin}${route}`),
            },
          }
        : {}),
      /* Reported, never fatal: the run is already durable in its own log, and a
       * window that stopped serving over a settlement failure would lose the
       * next turn too. */
      onRevisionEvent: (event) => {
        if (event.type === 'turn.finalized') {
          return;
        }
        if (event.type === 'revision.unavailable') {
          /* Not one turn's failure but this machine's: without `git` and
           * `git-lfs` (OQ-B8), or with a git that has not started for five
           * minutes (I8), the app records no history at all. The page reads the
           * engine case from the Sync facet, not from this line. */
          log('agent-host.revisions-unavailable', {
            workspaceRoot,
            cause: event.cause,
            reason: event.reason,
            missing: event.missing,
          });
          onRevisionsUnavailable?.(workspaceRoot, event);
          return;
        }
        /* WP10: a backup's phase lines (start, upload, push, outcome with its code), the diagnostics support reads
         * with the person's consent. Phase and bounded codes only: no workspace path, ref, remote or address. */
        if (event.type === 'revision.sync-phase') {
          log('agent-host.sync-phase', {
            phase: event.phase,
            ...(event.outcome === undefined ? {} : { outcome: event.outcome }),
            ...(event.code === undefined ? {} : { code: event.code }),
          });
          return;
        }
        if (event.type === 'revision.engine-failed') {
          /* The local log keeps the port's sentence; git's stderr goes only to main, which redacts it. */
          log('agent-host.revision-engine-failed', { workspaceRoot, code: event.code, message: event.message }, 'warn');
          onRevisionEngineFailure?.({
            code: event.code,
            message: event.message,
            ...(event.detail === undefined ? {} : { detail: event.detail }),
          });
          return;
        }
        log('agent-host.revision-not-recorded', { workspaceRoot, event: event.type });
      },
    };
  };

  const takeConnection = (connectionId: string): UtilityPort | undefined => {
    const port = connections.get(connectionId);
    connections.delete(connectionId);
    return port;
  };

  /**
   * The root's `projectHost` actor, started on the first connect.
   *
   * @param workspaceRoot - The project root, canonical.
   * @param project - The renderer's project id and its working copy's route key.
   * @returns The running actor.
   */
  /**
   * The agent's machines facet for one project host: one stable object whose every call goes to a channel opened for
   * the Machines setting as it is now. A change of setting closes the channel it had: off refuses every later call and
   * stream with `MACHINES_DISABLED`, as a window with the setting off would, and on dials the machine host afresh.
   * Nothing is dialled before the first call.
   *
   * @returns The facet, closed with the host that holds it.
   */
  const agentMachineFacet = (): ReturnType<typeof localMachineFacet> => {
    let channel: { readonly facet: ReturnType<typeof localMachineFacet>; readonly admitted: boolean } | undefined;
    const current = (): ReturnType<typeof localMachineFacet> => {
      if (channel?.admitted !== agentMachinesAdmitted) {
        channel?.facet.close();
        const admitted = agentMachinesAdmitted;
        channel = {
          admitted,
          facet: localMachineFacet(async (port) => {
            if (!admitted) {
              refuseMachines(port, Object.assign(new Error(machinesDisabledMessage), { code: 'MACHINES_DISABLED' }));
              return;
            }
            await serveMachines(port, 'agent');
          }),
        };
      }
      return channel.facet;
    };
    const facet: Record<PropertyKey, unknown> = {};
    return new Proxy(facet, {
      get: (_target, key): unknown => {
        if (key === 'available') {
          return true;
        }
        if (key === 'close') {
          return (): void => {
            channel?.facet.close();
            channel = undefined;
          };
        }
        /* Read from the channel current at the time of the call: its methods are bound arrows, and `ready` its own. */
        const value: unknown = Reflect.get(current(), key);
        return value;
      },
    }) as unknown as ReturnType<typeof localMachineFacet>;
  };

  const projectHostFor = (workspaceRoot: string, project: FramedProject): ProjectHostActor => {
    const { projectId } = project;
    const existing = projectHosts.get(workspaceRoot);
    if (existing !== undefined) {
      return existing;
    }
    const route = `/mcp/${randomUUID()}`;
    /* The agent's own machines facet: served by this utility's machine host
     * over an in-process channel once it opens, on an agent session of its own
     * beside the window's. One per actor, so every host it opens offers the same one. */
    const machines = agentMachineFacet();
    let servedHost: ProjectHost | undefined;
    const actor = createProjectHostActor({
      root: workspaceRoot,
      /* The agent's machine tools exist only in a host opened while Machines was on. */
      host: () => ({
        ...projectHostOptions(workspaceRoot, project, route),
        ...(agentMachinesAdmitted ? { machines } : {}),
      }),
      serve: (connectionId, host) => {
        const port = takeConnection(connectionId);
        if (port === undefined) {
          return;
        }
        if (host.mcp !== undefined) {
          mcpEndpoints.set(route, host.mcp);
        }
        /* The handle owns only this connection: `@taucad/rpc` reports the
         * port's death and closes the channel itself, and always-on lives in
         * the host, which deliberately survives. */
        serveAgentChannel(port, host.launcher, {
          build: packageVersion,
          sessionKey: agentSessionKey,
          revisions: host.revisions.channel,
        });
        log('agent-host-served', { workspaceRoot, reused: servedHost === host });
        servedHost = host;
      },
      refuse: (connectionId) => {
        takeConnection(connectionId)?.close();
      },
    });
    actor.on('released', ({ requestId, outcome, message }) => {
      const failure = outcome === 'failed' ? (message ?? 'The project host could not close.') : undefined;
      const shutdown = shutdowns.get(requestId);
      if (shutdown !== undefined) {
        shutdowns.delete(requestId);
        shutdown(failure);
        return;
      }
      if (failure === undefined) {
        agentHostReleased?.(requestId);
      } else {
        agentHostReleased?.(requestId, failure);
      }
    });
    /* Ended: the root's MCP route, its machines facet and every runtime client rooted beneath it go with it. */
    const retire = (): void => {
      if (projectHosts.get(workspaceRoot) === actor) {
        projectHosts.delete(workspaceRoot);
        largeObjectStores.delete(resolve(workspaceRoot));
        shell?.release(workspaceRoot);
      }
      retiredProjectHosts.add(actor);
      const settleRetired = async (): Promise<void> => {
        await actor.settled();
        retiredProjectHosts.delete(actor);
      };
      // async-iife: bootstrap -- completion has no caller; quiesce and dispose also await this actor.
      void settleRetired();
      mcpEndpoints.delete(route);
      machines.close();
      /* The project's area of trees is shared by every copy of it in the workspace (OQ6): only this copy's trees. */
      const checkoutsRoot = resolve(join(dirname(workspaceRoot), '.tau', 'checkouts', projectId));
      const ownRoots = copyRuntimeRoots.get(route);
      copyRuntimeRoots.delete(route);
      for (const root of runtimeClients.keys()) {
        if (
          root === workspaceRoot ||
          (ownRoots?.has(root) === true && (root === checkoutsRoot || root.startsWith(`${checkoutsRoot}${sep}`)))
        ) {
          closeRuntimeClients(async () => runtimeClients.close(root));
        }
      }
    };
    actor.subscribe({ complete: retire, error: retire });
    projectHosts.set(workspaceRoot, actor);
    actor.start();
    return actor;
  };

  /**
   * Close one root's host now, without draining (quit), and wait for its answer.
   *
   * @param actor - The root's actor.
   * @returns Once the host closed; rejects with its close failure.
   */
  const shutdownProjectHost = async (actor: ProjectHostActor): Promise<void> => {
    if (actor.getSnapshot().status !== 'active') {
      await actor.settled();
      return;
    }
    const requestId = hostReleaseIdSchema.parse(`shutdown-${randomUUID()}`);
    const failure = await new Promise<string | undefined>((resolve) => {
      shutdowns.set(requestId, resolve);
      actor.send({ type: 'shutdown', requestId });
    });
    await actor.settled();
    if (failure !== undefined) {
      throw new Error(failure);
    }
  };

  const handleControlFrame = (frame: Record<string, unknown>): void => {
    switch (frame['type']) {
      case 'importGrants': {
        const next = new Map<string, HeldImportGrant>();
        for (const entry of (frame['grants'] as readonly unknown[] | undefined) ?? []) {
          const held = heldImportGrant(entry);
          if (held !== undefined) {
            next.set(held.grant, held);
          }
        }
        importGrants = next;
        log('import-grants-updated', { count: importGrants.size });
        for (const wake of importGrantWaiters) {
          wake();
        }
        return;
      }
      case 'allowRoots': {
        trustedRoots.clear();
        for (const root of (frame['roots'] as readonly string[] | undefined) ?? []) {
          const stored = resolve(root);
          const entry: TrustedRoot = { isSettled: false, settled: Promise.withResolvers<void>() };
          trustedRoots.set(stored, entry);
          canonicaliseInBackground(stored, entry);
        }
        log('roots-updated', { count: trustedRoots.size });
        terminals.revokeUntrusted();
        return;
      }
      case 'permissions-request': {
        if (permissionHost === undefined) {
          const requestId = readStored(permissionRequestIdSchema, frame['requestId']);
          if (requestId !== undefined) {
            options.permissionsAnswered?.({
              type: 'permissions-failed',
              requestId,
              message: 'This build keeps no permissions.',
            });
          }
          return;
        }
        // async-iife: bootstrap -- the host answers through `permissionsAnswered`; a control frame has no caller.
        void permissionHost.handle(frame);
        return;
      }
      case 'authToken': {
        /* Held, not captured: main refreshes it on better-auth's 24 h
         * `updateAge`, and launcher 2's model transport reads it per request. */
        authToken = frame['token'] as string | undefined;
        sessionPrincipal = authToken === undefined ? undefined : readStored(userIdSchema, frame['principal']);
        sessionPrincipalName =
          sessionPrincipal !== undefined && typeof frame['principalName'] === 'string'
            ? frame['principalName']
            : undefined;
        log('credential-updated', { present: authToken !== undefined });
        return;
      }
      case 'telemetryConsent': {
        /* Main relays the renderer's resolved consent (AR-W4-03c); anything unrecognised reads as `unknown`. */
        const { consent } = frame;
        telemetryConsent = consent === 'granted' || consent === 'denied' ? consent : 'unknown';
        log('telemetry-consent-updated', { consent: telemetryConsent });
        return;
      }
      case 'quiesce': {
        /* One round trip: main asks, every launcher closes (cut, then W13's
         * `awaitSyncSettled`), and only then does main let the process die.
         * Main owns the bound; this end never cuts its own wait short. */
        // async-iife: bootstrap -- a control frame has no caller to return to.
        void (async (): Promise<void> => {
          try {
            const attemptId = readStored(quitAttemptIdSchema, frame['attemptId']);
            await quiesce(
              attemptId === undefined ? undefined : { attemptId, forceMachines: frame['forceMachines'] === true },
            );
            quiesced?.({ type: 'quiesced' });
          } catch (error) {
            if (error instanceof ServicesQuiesceRefusedError) {
              log('quiesce-refused', error.refusal);
              quiesced?.(error.refusal);
              return;
            }
            const message = error instanceof Error ? error.message : String(error);
            log('quiesce-failed', message);
            quiesced?.({ type: 'quiesce-failed', message });
          }
        })();
        return;
      }
      case 'agentHost': {
        agentHostConfig = frame['config'] as AgentHostConfig;
        /* Bound here rather than at the first connection: the URL is only known
         * once the socket is, and this frame arrives before any renderer has a
         * port — so no turn can outrun the listener it will be offered. */
        if (agentHostConfig.externalAgents?.length) {
          listenForMcp();
        }
        log('agent-host-config-received', {
          gatewayBaseUrl: agentHostConfig.gatewayBaseUrl,
          /* The utility's own witness that main's discovery reached it: the
           * renderer draws its rows from a different copy of this answer. */
          externalAgents: (agentHostConfig.externalAgents ?? []).map((adapter) => adapter.id),
        });
        for (const waiting of agentHostConfigWaiters) {
          waiting();
        }
        return;
      }
      case 'terminal-sessions': {
        /* Quit's Terminal question (T15): the sessions this utility serves now. Asked for a quit attempt, it also
         * holds new shell starts until the quit is called off or quiesce stops every Terminal, so the count main
         * asks about cannot grow before then. */
        const { attemptId } = frame;
        const requestId = readStored(servicesQuestionIdSchema, frame['requestId']);
        if (requestId === undefined) {
          return;
        }
        if (typeof attemptId === 'string') {
          terminals.holdStarts();
          terminalHoldAttempt = attemptId;
        }
        terminalSessionsAnswered?.(requestId, terminals.sessions());
        return;
      }
      case 'machines-streaming': {
        const requestId = readStored(servicesQuestionIdSchema, frame['requestId']);
        if (requestId === undefined) {
          return;
        }
        // async-iife: bootstrap -- a control frame has no caller to await the directory read.
        void (async () => {
          quitAttempt += 1;
          activeQuitRequest = requestId;
          const attempt = quitAttempt;
          let resume: (() => void) | undefined;
          /* Lets go of this question's own hold only; `resume` does nothing twice. */
          const letGo = (): void => {
            if (heldStarts === resume) {
              heldStarts = undefined;
            }
            resume?.();
          };
          try {
            const opened = machineHost;
            if (opened !== undefined) {
              const { host } = await opened;
              resume = await host.quiesce();
              if (attempt !== quitAttempt) {
                letGo();
                return;
              }
              releaseHeldStarts();
              heldStarts = resume;
            }
            const machines = await streamingMachines();
            machinesStreaming?.(requestId, machines);
          } catch (error) {
            /* A start still in flight: its gate is still up, and this question lets go of it as of any other hold. */
            if (error instanceof MachineHostStartInFlightError) {
              resume = error.resume;
            }
            if (attempt !== quitAttempt) {
              letGo();
              return;
            }
            if (resume !== undefined && heldStarts !== resume) {
              releaseHeldStarts();
              heldStarts = resume;
            }
            /* Unanswered, main's bound decides; the reason stays in the log. */
            log('machines.streaming-unread', error instanceof Error ? error.message : String(error), 'warn');
          }
        })();
        return;
      }
      case 'machines-streaming-peek': {
        /* Whether a program streams now, so main keeps the computer awake while one does. Unlike the quit
         * question, it holds no start: it only reads. */
        const requestId = readStored(servicesQuestionIdSchema, frame['requestId']);
        if (requestId === undefined) {
          return;
        }
        // async-iife: bootstrap -- a control frame has no caller to await the directory read.
        void (async () => {
          try {
            machinesStreaming?.(requestId, await streamingMachines());
          } catch (error) {
            /* Unanswered, main's bound decides and keeps what it held; the reason stays in the log. */
            log('machines.streaming-unread', error instanceof Error ? error.message : String(error), 'warn');
          }
        })();
        return;
      }
      case 'machines-resume': {
        /* Main called its quit off after asking: admit starts again. */
        if (terminalHoldAttempt !== undefined && frame['attemptId'] === terminalHoldAttempt) {
          terminalHoldAttempt = undefined;
          terminals.releaseStarts();
        }
        if (frame['attemptId'] !== activeQuitRequest) {
          return;
        }
        quitAttempt += 1;
        activeQuitRequest = undefined;
        releaseHeldStarts();
        return;
      }
      case 'machine-binding-complete': {
        /* The secret half of the ceremony, and the only frame that carries a
         * code: pinned from the endpoint the provider connects to, never the
         * `address` an older renderer still sends. */
        const { ceremonyId, accessCode } = frame;
        const requestId = readStored(servicesQuestionIdSchema, frame['requestId']);
        if (requestId === undefined || typeof ceremonyId !== 'string') {
          return;
        }
        // async-iife: bootstrap -- a control frame has no caller to await the ceremony.
        void (async () => {
          try {
            const { host, secrets, providers } = await ensureMachineHost();
            const outcome = await completeMachineBinding({
              host,
              secrets,
              providers,
              ceremonyId: machineCeremonyIdSchema.parse(ceremonyId),
              ...(typeof accessCode === 'string' ? { accessCode } : {}),
              onEvent: ({ type, providerId }) => {
                log(`machines.${type}`, { providerId }, type === 'rollback-failed' ? 'warn' : undefined);
              },
            });
            machineBindingCompleted?.(requestId, { outcome });
          } catch (error) {
            /* The ceremony's refusals are thrown as `new Error('<CODE>')`; main and the renderer read `code` only. */
            const refusal = withMachineCode(error);
            const message = refusal instanceof Error ? refusal.message : String(refusal);
            const code =
              typeof refusal === 'object' && refusal !== null && 'code' in refusal && typeof refusal.code === 'string'
                ? refusal.code
                : undefined;
            log('machines.binding-failed', message, 'warn');
            machineBindingCompleted?.(requestId, { error: message, ...(code === undefined ? {} : { code }) });
          }
        })();
        return;
      }
      case 'machines-setting': {
        /* The renderer's Machines setting changed: an agent dial from now on follows it, even on an open connection. */
        if (typeof frame['enabled'] === 'boolean') {
          takeMachinesSetting(frame['enabled'], frame['asOf']);
        }
        return;
      }
      case 'agent-host-rated': {
        /* The account rated a run in the desktop app (LW8). Only the open host of that project holds the run's rows; it
         * reports the rating at once under the feedback grant and answers once its reporter settled it (D11). Main asks
         * with a request id and hands the answer to the page; no open host, or a rating that fails, is `pending`, so
         * the page delivers it again and the reporter counts it once. */
        const { projectId: ratedProject, routeKey: ratedCopy, chatId, runId, value, at, requestId } = frame;
        const answer = (rated: 'held' | 'pending'): void => {
          if (typeof requestId === 'string') {
            agentHostRatingAnswered?.(requestId, rated);
          }
        };
        /* The page's chat id is parsed here, where it enters the host: one that is no chat id is never rated. */
        const ratedChat = chatIdSchema.safeParse(chatId);
        const ratedRun = storedRunIdSchema.safeParse(runId);
        if (
          typeof ratedProject !== 'string' ||
          (ratedCopy !== undefined && typeof ratedCopy !== 'string') ||
          !ratedChat.success ||
          !ratedRun.success ||
          (value !== 'positive' && value !== 'negative') ||
          typeof at !== 'number'
        ) {
          answer('pending');
          return;
        }
        /* By the copy's route key; a renderer that predates W8 names the copy by the one id it sends. */
        const evidence = chatEvidence.get(ratedCopy ?? ratedProject);
        if (evidence === undefined) {
          answer('pending');
          return;
        }
        const rateAndAnswer = async (): Promise<void> => {
          let rated: 'held' | 'pending' = 'pending';
          try {
            rated =
              (await evidence.rate({ chatId: ratedChat.data, runId: ratedRun.data, value, at })) === 'held'
                ? 'held'
                : 'pending';
          } catch {
            /* Unsettled: the page delivers it again. */
          }
          answer(rated);
        };
        /* Answered on its own: the frame handler is synchronous, and main waits on the request's answer. */
        void rateAndAnswer();
        return;
      }
      case 'agent-host-release': {
        const { attachmentGeneration, workspaceRoot: root } = frame;
        const release = hostReleaseIdSchema.safeParse(frame['requestId']);
        if (!release.success || typeof root !== 'string') {
          return;
        }
        const requestId = release.data;
        /* The root's actor answers through `released`: it drains the host, or
         * answers a release of an older generation as stale (I31). */
        const actor = projectHosts.get(canonicalPath(root));
        if (actor === undefined) {
          agentHostReleased?.(requestId);
          return;
        }
        actor.send({
          type: 'release',
          gen: typeof attachmentGeneration === 'number' ? attachmentGeneration : null,
          requestId,
        });
        return;
      }
      default: {
        log('unknown-control-frame', { type: frame['type'] });
      }
    }
  };

  /**
   * Park until main's `agentHost` frame lands, or until the bound expires.
   *
   * @returns Nothing; the caller re-reads {@link agentHostConfig}.
   */
  const awaitAgentHostConfig = async (): Promise<void> =>
    new Promise((resolve) => {
      const release = (): void => {
        clearTimeout(configExpiry);
        agentHostConfigWaiters.delete(release);
        resolve();
      };
      const configExpiry = setTimeout(release, agentHostConfigTimeout);
      agentHostConfigWaiters.add(release);
    });

  /**
   * Bind one renderer connection to launcher 2 over the transferred port.
   *
   * @param port - The utility's leg of main's `MessageChannelMain`.
   * @param context - The connection's context; `workspaceRoot` scopes the launcher.
   */
  const serveAgentHost = async (port: UtilityPort, context: Record<string, unknown> | undefined): Promise<void> => {
    /* Taken on arrival, before any wait, so every connection's answer is in before any host of its root opens. */
    // Main hands the context on as strings, so the read time arrives as one.
    takeMachinesSetting(context?.['machines'] === 'on', Number(context?.['machinesAsOf']));
    const requested = context?.['workspaceRoot'];
    /* Main already refused an ungranted root before minting the port; this is
     * the utility's own copy of the same check, because the utility is the
     * process that actually opens the files. */
    if (
      typeof requested !== 'string' ||
      (!isTrustedRoot(requested) &&
        (unsettledTrustedRoots().length === 0 || !(await isTrustedRootSettled(requested, isTrustedRoot))))
    ) {
      log('agent-host.untrusted-root', { workspaceRoot: requested });
      port.close();
      return;
    }
    if (agentHostConfig === undefined) {
      /* Main does not await its external-agent discovery (D17), so the window
       * boots beside it and can ask for this port a second before the
       * `agentHost` frame arrives. Closing that port answered a request that
       * was early, not wrong: the renderer's channel client reads a remote
       * close as a dead host, and the project entered an error state it never
       * left. Park instead, and refuse only a host nobody ever configured. */
      await awaitAgentHostConfig();
    }
    if (agentHostConfig === undefined) {
      log('agent-host.not-configured', { workspaceRoot: requested });
      port.close();
      return;
    }
    const framedProjectId = context?.['projectId'];
    /* The working copy's route key (project identity W8); a renderer that predates it sends the one id, which then
     * names both. A minted `wc_` key, or the project id itself on a migrated copy (OQ3, I15). */
    const framedRouteKey = context?.['routeKey'];
    const keys = workingCopyKeysSchema.safeParse({
      workingCopyId: typeof framedRouteKey === 'string' && framedRouteKey !== '' ? framedRouteKey : framedProjectId,
      projectId: framedProjectId,
    });
    if (!keys.success) {
      log('agent-host.invalid-project-id', { projectId: framedProjectId, routeKey: framedRouteKey });
      port.close();
      return;
    }
    const { projectId, workingCopyId: routeKey } = keys.data;
    if (internalChannel === undefined) {
      /* The agent's tools, revisions and parameter actors all read through the
       * utility's one authority; production always has it. */
      log('agent-host.no-authority', { workspaceRoot: requested }, 'warn');
      port.close();
      return;
    }
    if (quiescing || disposed) {
      port.close();
      return;
    }
    /* The physical spelling, because main addresses this project by its
     * realpath when it releases it while the renderer holds the spelling the
     * person granted — under `$TMPDIR` those differ by `/private`, and an actor
     * filed under one of them is unreachable from the other. */
    const workspaceRoot = canonicalPath(requested);
    connectionCount += 1;
    const connectionId = `connection-${String(connectionCount)}`;
    connections.set(connectionId, port);
    const generation = Number(context?.['attachmentGeneration']);
    projectHostFor(workspaceRoot, { projectId, routeKey }).send({
      type: 'connect',
      gen:
        context?.['attachmentGeneration'] !== undefined && Number.isSafeInteger(generation) && generation >= 0
          ? generation
          : null,
      connectionId,
    });
  };

  /**
   * Settle a batch of operations, collecting each failure.
   *
   * Quit closes every project host and waits for each one: the bytes on disk
   * are the person's, and the close revision is how they survive. `dispose()`
   * fires the same closes and waits for none, because it is the window going
   * away and nothing is left to record into.
   */
  const settleAll = async (operations: ReadonlyArray<Promise<unknown>>, failures: unknown[]): Promise<void> => {
    for (const outcome of await Promise.allSettled(operations)) {
      if (outcome.status === 'rejected') {
        failures.push(outcome.reason);
      }
    }
  };

  const beginQuiesce = async (decision: MachineQuitDecision | undefined): Promise<void> => {
    const forceMachines = decision?.forceMachines === true && decision.attemptId === activeQuitRequest;
    if (decision !== undefined && decision.attemptId !== activeQuitRequest) {
      throw new ServicesQuiesceRefusedError({
        type: 'quiesce-refused',
        reason: 'streaming-unknown',
        message: 'The machine host changed. Review quitting again.',
      });
    }
    quiescing = true;
    /* Q-streamed-host, authoritative. When main's question held starts and found nothing streaming, that answer
     * still holds: nothing to read again. Otherwise (the store opened since, or a quiesce main did not ask before)
     * read here, with starts held, because a stream may have begun. Closing the machine host would cut it mid-run,
     * so nothing closes; a later quit asks again. The machine host starts no job from here on, so none begins
     * between the answer and its close. */
    const held = heldStarts;
    heldStarts = undefined;
    let resumeStarts = held ?? ((): void => undefined);
    const refuse = (refusal: QuiesceRefusal): never => {
      if (decision?.attemptId === activeQuitRequest && activeQuitRequest !== undefined) {
        heldStarts = resumeStarts;
      } else {
        resumeStarts();
      }
      quiescing = false;
      quiescence = undefined;
      throw new ServicesQuiesceRefusedError(refusal);
    };
    let streaming: readonly StreamingMachine[] = [];
    try {
      const opened = machineHost;
      if (held === undefined && opened !== undefined) {
        const { host } = await opened;
        resumeStarts = await host.quiesce();
      }
      streaming = await streamingMachines();
    } catch (error) {
      /* A start still in flight keeps the gate up: *Quit anyway* closes with no start admitted; a refusal lifts it. */
      if (error instanceof MachineHostStartInFlightError) {
        resumeStarts = error.resume;
      }
      if (!forceMachines) {
        refuse({
          type: 'quiesce-refused',
          reason: 'streaming-unknown',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (streaming.length > 0 && !forceMachines) {
      refuse({ type: 'quiesce-refused', reason: 'streaming', machines: streaming });
    }
    const failures: unknown[] = [];
    await settleAll([terminals.closeAll()], failures);
    const fileSystemDisposers = [...nodeFileSystemDisposers];
    const runtimeDisposers = [...runtimeFileSystemDisposers];
    const owned = [...projectHosts.values()];
    nodeFileSystemDisposers.clear();
    runtimeFileSystemDisposers.clear();
    await settleAll(
      [
        ...runtimeDisposers.map(async (disposeFileSystem) => disposeFileSystem.drain()),
        ...fileSystemDisposers.map(async (disposeFileSystem) => disposeFileSystem()),
      ],
      failures,
    );

    /* Per project: each host's close revision has to land, without a drain —
     * quit ends the utility, and the next start reconciles (D10). The runtime
     * clients and MCP routes rooted beneath it are released with it. */
    const closingHosts = owned.map(async (actor) => shutdownProjectHost(actor));
    await settleAll(closingHosts, failures);
    await settleAll(
      [...retiredProjectHosts].map(async (actor) => actor.settled()),
      failures,
    );
    /* After the hosts: a print in flight is the host's own journaled
     * effect, and closing drains its queue before the writer lock is released. */
    await settleAll([closeMachineHost()], failures);
    await settleAll([stopAuthority()], failures);
    /* Bounded by `nodeShutdownWait`; never rejects. */
    await runtimeTelemetry?.shutdown();
    if (failures.length > 0) {
      throw new AggregateError(failures, 'The services host could not quiesce every accepted operation.');
    }
    log('quiesced', { projects: closingHosts.length });
  };

  // Deliberately non-async: every caller observes the same close settlement.
  // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the repeated-close contract.
  const quiesce = (options?: MachineQuitDecision): Promise<void> => {
    quiescence ??= disposed
      ? Promise.reject(new Error('The services host was forcibly disposed before graceful quiescence.'))
      : beginQuiesce(options);
    return quiescence;
  };

  const reportForcedFileSystemDisposal = async (disposeFileSystem: () => Promise<void>): Promise<void> => {
    try {
      await disposeFileSystem();
    } catch (error) {
      log('node-fs-dispose-failed', error instanceof Error ? error.message : String(error));
    }
  };

  const closeForDispose = async (actor: ProjectHostActor): Promise<void> => {
    try {
      await shutdownProjectHost(actor);
    } catch (error) {
      log('dispose-close-failed', error instanceof Error ? error.message : String(error));
    }
  };

  /** Serve the kernel utility's filesystem over one transferred port, for an admitted project root. */
  const serveRuntimeFileSystemConcern = (port: UtilityPort, context: Record<string, unknown> | undefined): void => {
    const requested = context?.['workspaceRoot'];
    if (typeof requested !== 'string' || !isInternalRoot(requested) || internalChannel === undefined) {
      /* Warn, not info: the kernel utility answers a refused filesystem
       * handshake by closing every port it received, and all the agent
       * ever reads is that its runtime died. */
      log('runtime-fs.untrusted-root', { workspaceRoot: requested }, 'warn');
      port.close();
      return;
    }
    /* The kernel utility executes project code the agent wrote, so it reads
     * the agent's view of the checkout and never the working copy: the
     * control plane is absent from it and the records Tau keeps itself are
     * read-only (invariant CI1, W14). */
    const lifecycle = drainingRuntimeFileSystem(executorViewFor(requested));
    const server = serveRuntimeFileSystem(lifecycle.handlers, port);
    let stopped: Promise<void> | undefined;
    const stopRuntimeFileSystem = async (): Promise<void> => {
      lifecycle.stopAdmission();
      await lifecycle.drain();
      server.dispose();
      runtimeFileSystemDisposers.delete(disposer);
    };
    const drain = async (): Promise<void> => {
      stopped ??= stopRuntimeFileSystem();
      await stopped;
    };
    const disposer: RuntimeFileSystemDisposer = {
      drain,
      force(): void {
        lifecycle.stopAdmission();
        server.dispose();
        runtimeFileSystemDisposers.delete(disposer);
      },
    };
    runtimeFileSystemDisposers.add(disposer);
    port.on('close', () => {
      try {
        disposer.force();
      } catch (error) {
        log('runtime-fs-dispose-failed', error instanceof Error ? error.message : String(error));
      }
    });
    log('runtime-fs-served', { workspaceRoot: resolve(requested) });
  };

  return {
    isTrustedRoot,
    agentHostConfig: () => agentHostConfig,
    permissions,
    quiesce,
    dispose() {
      disposed = true;
      quiescing = true;
      stopGitActivity();
      const gracefulSettlement = quiescence;
      const runtimeDisposers = [...runtimeFileSystemDisposers];
      runtimeFileSystemDisposers.clear();
      const closingFileSystems: Array<Promise<void>> = [];
      for (const disposeFileSystem of runtimeDisposers) {
        try {
          disposeFileSystem.force();
        } catch (error) {
          log('runtime-fs-dispose-failed', error instanceof Error ? error.message : String(error));
        }
      }
      /* Each project host owns a revision actor tree over a served root, and a
       * disposed utility must stop writing into a project it no longer serves.
       * Tracked rather than fire-and-forget: the internal authority has to stay
       * up until these closes finish. */
      const closingLaunchers = [...projectHosts.values()].map(async (actor) => closeForDispose(actor));
      closingLaunchers.push(terminals.closeAll());
      for (const port of connections.values()) {
        port.close();
      }
      connections.clear();
      const closingMachines = (async (): Promise<void> => {
        try {
          await closeMachineHost();
        } catch (error) {
          log('machine-host-close-failed', error instanceof Error ? error.message : String(error));
        }
      })();
      for (const disposeFileSystem of nodeFileSystemDisposers) {
        closingFileSystems.push(reportForcedFileSystemDisposal(disposeFileSystem));
      }
      nodeFileSystemDisposers.clear();
      /* Each host closes its own MCP endpoint; only the routes and the listener are this utility's. */
      mcpEndpoints.clear();
      mcpServer?.close();
      mcpServer = undefined;
      mcpOrigin = '';
      agentRuntimeClients.dispose();
      closeRuntimeClients(async () => runtimeClients.closeAll());
      /** Keep the internal authority alive through every final revision write. */
      const settleForcedCleanup = async (): Promise<void> => {
        await Promise.allSettled(
          gracefulSettlement === undefined
            ? [...closingFileSystems, ...closingLaunchers, closingMachines]
            : [gracefulSettlement, ...closingFileSystems, ...closingLaunchers, closingMachines],
        );
        await Promise.allSettled([...retiredProjectHosts].map(async (actor) => actor.settled()));
        try {
          await stopAuthority();
        } catch (error) {
          log('node-fs-dispose-failed', error instanceof Error ? error.message : String(error));
        }
      };
      void settleForcedCleanup();
    },
    handleMessage(message) {
      const frame = message.data;
      if (frame === null || typeof frame !== 'object') {
        return;
      }
      const record = frame as Record<string, unknown>;
      if (record['type'] !== 'concern') {
        handleControlFrame(record);
        return;
      }
      const [port] = message.ports;
      if (!port) {
        log('concern-without-port', { concern: record['concern'] });
        return;
      }
      if (quiescing || disposed) {
        log('concern-refused-during-quiesce', { concern: record['concern'] });
        port.close();
        return;
      }
      const context = record['context'] as Record<string, unknown> | undefined;
      switch (record['concern']) {
        case 'nodeFs': {
          const stop = serve(toNodeFsPort(port), {
            allowRoot: isTrustedRoot,
            policy: tauPathPolicy,
            /* Main names the window this connection is for; its grants are the only ones it resolves. */
            importSource: async (grant) =>
              importGrantFor(grant, typeof context?.['importOwner'] === 'string' ? context['importOwner'] : undefined),
            ...(authority ? { authority } : {}),
          }).close;
          let stopped: Promise<void> | undefined;
          // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the repeated-close contract.
          const disposeFileSystem = (): Promise<void> => {
            stopped ??= (async (): Promise<void> => {
              try {
                await stop();
              } finally {
                port.close();
                nodeFileSystemDisposers.delete(disposeFileSystem);
              }
            })();
            return stopped;
          };
          nodeFileSystemDisposers.add(disposeFileSystem);
          const disposeDisconnectedFileSystem = async (): Promise<void> => {
            try {
              await disposeFileSystem();
              log('node-fs-disconnected');
            } catch (error) {
              log('node-fs-dispose-failed', error instanceof Error ? error.message : String(error));
            }
          };
          port.on('close', () => {
            if (disposed) {
              return;
            }
            // async-iife: bootstrap -- the retained disposer lets quiesce await this remote-close cleanup.
            void disposeDisconnectedFileSystem();
          });
          port.start();
          log('node-fs-served');
          return;
        }
        case 'runtimeFileSystem': {
          const requested = context?.['workspaceRoot'];
          if (typeof requested === 'string' && unsettledTrustedRoots().length > 0 && !isInternalRoot(requested)) {
            /* No spelling matches yet: wait, bounded, for the background `realpath` calls (D8). */
            const settleThenServe = async (): Promise<void> => {
              await isTrustedRootSettled(requested, isInternalRoot);
              if (disposed) {
                port.close();
                return;
              }
              serveRuntimeFileSystemConcern(port, context);
            };
            // async-iife: bootstrap -- a port request is answered when its root's spelling settles.
            void settleThenServe();
            return;
          }
          serveRuntimeFileSystemConcern(port, context);
          return;
        }
        case 'agentHost': {
          // async-iife: bootstrap -- a port that outran main's config frame
          // parks inside; a control frame has no caller to return to.
          void serveAgentHost(port, context);
          return;
        }
        case 'machines': {
          // async-iife: bootstrap -- the host opens on first use; a control frame has no caller to return to.
          void serveMachines(port, 'person');
          return;
        }
        case 'terminal': {
          terminals.serve(port, context);
          return;
        }
        default: {
          log('unknown-concern', { concern: record['concern'] });
          port.close();
        }
      }
    },
  };
};
