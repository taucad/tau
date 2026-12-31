import { agentInstallsSchema } from '@taucad/types/desktop-agent-installs';
import type { AgentInstalls, DesktopAgentInstallsShell } from '@taucad/types/desktop-agent-installs';
import type { DesktopFieldSamplingBridge } from '@taucad/types/desktop-field-sampling';
import type { DesktopNativeKernelBridge } from '@taucad/types/desktop-native-kernels';
import type { DesktopSandboxBridge } from '@taucad/types/desktop-sandbox';
import type { DesktopUpdateBridge } from '@taucad/types/desktop-updates';
import type { DesktopWgslValidationBridge } from '@taucad/types/desktop-wgsl-validation';
/**
 * Renderer-side seam onto the Electron shell.
 *
 * Everything the desktop build needs from the main process arrives through one
 * preload-installed object, so the browser build reaches exactly one `undefined`
 * check and nothing else. The shell (lane L5) owns the other half; the shape
 * declared here is the contract.
 *
 * `contextBridge` can only carry plain values and functions, so the shell
 * exposes those and this module builds `connect()` on top: the services
 * `MessagePort` is relayed into the page and claimed through
 * `@taucad/runtime/electron/renderer`, whose same-window guard is the tree's
 * one relay-acceptance predicate.
 */
import type { ComputeStoreControl } from '@taucad/runtime/types';
import type { MachineBindingOutcome, MachineCeremonyId } from '@taucad/runtime/machine';
import { z } from 'zod';
import { externalAgentDescriptorSchema } from '@taucad/agent-host/wire';
import type { ChatId, ExternalAgentDescriptor, StoredRunId } from '@taucad/agent-host/wire';
import type {
  BambuMachineHints,
  BambuStudioCatalog,
  BambuStudioCatalogFilter,
  BambuStudioErrorCode,
  BambuStudioSelection,
  BambuStudioSettings,
} from '@taucad/slicer/bambu-studio';
import { isDesktopTarget as isDesktopBuildTarget } from '@taucad/ui-core/lib/build-target';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { machineCeremonyIdSchema, machineIdSchema } from '@taucad/runtime/machine';
import type { QuitAttemptId, AgentHostHoldId, ServicesPortRequestId } from '@taucad/types/desktop-ids';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { servicesPortRequestIdSchema } from '@taucad/types/desktop-ids';

/**
 * The `window.tau` object the preload script installs on the desktop build:
 * plain values and functions only, which is all `contextBridge` can carry.
 */
type DesktopShell = {
  readonly updates?: DesktopUpdateBridge;
  /** First-use download of native kernels; absent on a shell that still bundles them. */
  readonly nativeKernels?: DesktopNativeKernelBridge;
  /** "Set up Tau's sandbox", main's one route to a Windows elevation prompt; absent on a shell that predates it. */
  readonly sandbox?: DesktopSandboxBridge;
  /** WGSL validation the kernel utilities ask this window for (FLD-3); absent on a shell that predates it. */
  readonly wgslValidation?: DesktopWgslValidationBridge;
  /** Field sampling the kernel utilities' WGSL mesher asks this window for (FLD-5); absent on a shell that predates it. */
  readonly fieldSampling?: DesktopFieldSamplingBridge;
  /** Relay tag preload stamps on the message carrying a services port. */
  readonly relayTag: string;
  readonly nodeFs: { readonly homeRoot: string };
  readonly runtimeKernelIds?: readonly string[];
  /** Main found no window-state file and no launch link or file: the first launch after install. */
  readonly firstRun?: boolean;
  readonly externalAgents?: () => Promise<unknown>;
  /** Tells the page main's external agents changed; absent on a shell that predates it. */
  readonly onExternalAgentsChanged?: (listener: () => void) => () => void;
  /** This computer's agent CLIs; absent on a shell that predates them. */
  readonly agentInstalls?: DesktopAgentInstallsShell;
  readonly compute?: DesktopBridge['compute'];
  readonly appIcon: { setTheme(theme: 'light' | 'dark'): void };
  readonly window?: {
    isFullscreen(): boolean;
    onFullscreenChange(listener: () => void): () => void;
  };
  /** The quit hold's renderer half (D31, P49). */
  readonly quit?: {
    isReady(): boolean;
    onAsk(handler: (attemptId: QuitAttemptId) => void): () => void;
    reportQuiesced(attemptId: QuitAttemptId, forced: boolean): void;
    onNavigate(handler: (route: string) => void): () => void;
  };
  /** A `tau serve` daemon `tau open --desktop` handed over (X54); absent on a shell that predates it. */
  readonly hostHandOff?: {
    onHandOff(handler: (handOff: DesktopHostHandOff) => void): () => void;
  };
  readonly directories?: DesktopBridge['directories'];
  readonly dialog: DesktopBridge['dialog'];
  readonly openFiles: DesktopBridge['openFiles'];
  readonly generatedImages: DesktopBridge['generatedImages'];
  /** Runtime telemetry's `telemetry:consent`; absent on a shell that predates it. */
  readonly telemetry?: DesktopBridge['telemetry'];
  /** Absent while the desktop's `isQuickLookEnabled()` flag is off. */
  readonly quickLook?: {
    readonly directPreviewExtensions: readonly string[];
    previewPath(request: { readonly path: string; readonly displayName?: string }): Promise<DesktopQuickLookResult>;
    previewUsdz(request: {
      readonly bytes: Uint8Array<ArrayBuffer>;
      readonly displayName: string;
    }): Promise<DesktopQuickLookResult>;
    close(): void;
  };
  readonly agentHost: {
    retain(workspaceRoot: string, projectId: ProjectId, attachmentId: AgentHostHoldId): Promise<void>;
    release(workspaceRoot: string, projectId: ProjectId, attachmentId: AgentHostHoldId): Promise<void>;
    /**
     * Absent on a shell that predates the rating relay (LW8). A shell that relays it but predates the host's answer
     * resolves with nothing (chat reconnect D11).
     */
    rated?(rating: DesktopRunRating): Promise<unknown>;
  };
  readonly machines?: {
    completeBinding(input: DesktopMachineBindingCompletion): Promise<unknown>;
    /** Absent on a shell that predates it, which learns the setting only from each agent connection. */
    setting?(value: DesktopMachinesSetting): Promise<void>;
  };
  /** Answers are `{ ok, value }` or `{ ok: false, error: { code, message } }`; status answers plainly. */
  readonly slicers?: {
    readonly bambuStudio: Readonly<
      Record<'status' | 'catalog' | 'resolveSelection' | 'settings', (input?: unknown) => Promise<unknown>>
    >;
  };
  /** Ask main to broker a port for one concern; answered by a relayed message. */
  requestServicesPort(
    requestId: ServicesPortRequestId,
    concern: string,
    context?: Readonly<Record<string, string>>,
  ): void;
};

/**
 * The desktop host's answer to a rating (chat reconnect D11): `held` once its feedback reporter settled it, else
 * `pending`. @public
 */
export type DesktopRatingAnswer = 'held' | 'pending';

/** One rating the account gave a run's reply in the desktop app. @public */
export type DesktopRunRating = Readonly<{
  projectId: ProjectId;
  /** The rated copy's route key, which addresses its open host (project identity W8). */
  routeKey: WorkingCopyId;
  chatId: ChatId;
  /** The run the reply names, which an earlier build may have minted. */
  runId: StoredRunId;
  value: 'positive' | 'negative';
  at: number;
}>;

export type DesktopQuickLookResult = { readonly success: true } | { readonly success: false; readonly error: string };

/**
 * One daemon handed to the desktop app: the loopback origin a `tau://host/…` link named and its single-use code,
 * which main admitted and the page redeems at that origin (X54).
 * @public
 */
export type DesktopHostHandOff = { readonly origin: string; readonly code: string };

/**
 * The native half of one binding ceremony (D10). The host pins trust from the
 * address discovery found the printer at, so `address` is informational. Without an
 * `accessCode` the host reuses the code it saved for this printer, and refuses
 * with `MACHINE_CREDENTIAL_REQUIRED` or `MACHINE_CREDENTIAL_TRUST_CHANGED` when
 * none is saved or the printer's certificate changed. Both are absent for the
 * simulator.
 * @public
 */
export type DesktopMachineBindingCompletion = {
  readonly ceremonyId: MachineCeremonyId;
  readonly address?: string;
  /** A newly typed code, which wins over a saved one. */
  readonly accessCode?: string;
};

/**
 * Whether this machine has a usable Bambu Studio for the Print pane.
 * @public
 */
export type DesktopBambuStudioStatus =
  | { readonly available: true; readonly version: string; readonly executable: string }
  | { readonly available: false; readonly reason: string };

/**
 * A Bambu Studio refusal from main, with the engine's code kept.
 * @public
 */
export type DesktopBambuStudioError = Error & { readonly code: BambuStudioErrorCode };

/**
 * Bambu Studio presets and settings, read in the desktop main process (blueprint D12).
 *
 * Every call except `status` rejects with a {@link DesktopBambuStudioError}
 * when the engine refuses (`BAMBU_STUDIO_UNAVAILABLE`,
 * `BAMBU_STUDIO_PRESET_NOT_FOUND`, …), and with a plain `Error` when main
 * refuses the input itself. Slicing is not here: it runs on the export route.
 * @public
 */
export type DesktopBambuStudio = {
  /** Whether Bambu Studio is installed, and which version. Never rejects for a missing install. */
  status(): Promise<DesktopBambuStudioStatus>;
  /** The selectable presets, optionally narrowed to one printer preset or a model and nozzle. */
  catalog(filter?: BambuStudioCatalogFilter): Promise<BambuStudioCatalog>;
  /** Default presets for the bound printer, keeping any the person already chose in `partial`. */
  resolveSelection(input: {
    readonly hints: BambuMachineHints;
    readonly partial?: Partial<BambuStudioSelection>;
  }): Promise<BambuStudioSelection>;
  /** JSON Schema, current values and groups of the settings the presets resolve to. */
  settings(input: Pick<BambuStudioSelection, 'printer' | 'process' | 'filaments'>): Promise<BambuStudioSettings>;
};

/**
 * Unwrap main's answer, turning a refusal back into an error with its code.
 *
 * @param answer - `{ ok: true, value }` or `{ ok: false, error: { code, message } }`.
 * @returns The value.
 */
const bambuStudioValue = <Value>(answer: unknown): Value => {
  const result = answer as { ok?: unknown; value?: unknown; error?: { code?: unknown; message?: unknown } } | undefined;
  if (result?.ok === true) {
    return result.value as Value;
  }
  const message = typeof result?.error?.message === 'string' ? result.error.message : 'Bambu Studio did not answer.';
  throw Object.assign(new Error(message), { name: 'BambuStudioError', code: result?.error?.code });
};

/* Parsed, not trusted: main answers with whatever the utility said. A failure resolves as data, since an error
 * crossing the context bridge keeps only its message. */
const bindingAnswerSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('bound'), machineId: machineIdSchema }),
  z.object({ status: z.literal('operator-action-required'), ceremonyId: machineCeremonyIdSchema }),
  z.object({
    status: z.literal('failed'),
    code: z.string().min(1).max(128).optional(),
    message: z.string().max(4096),
  }),
]);

/** Keep the native app icon aligned with Tau's resolved local theme. */
export const setDesktopAppIconTheme = (theme: 'light' | 'dark'): void => {
  if (!isDesktopBuildTarget) {
    return;
  }
  (globalThis as { tau?: DesktopShell }).tau?.appIcon.setTheme(theme);
};

/** Native window state; viewer-only DOM fullscreen does not change application chrome. */
export const isDesktopFullscreen = (): boolean =>
  isDesktopBuildTarget && ((globalThis as { tau?: DesktopShell }).tau?.window?.isFullscreen() ?? false);

/** Subscribe to the native window's snapshot; browser builds have no native window. */
export const onDesktopFullscreenChange = (listener: () => void): (() => void) => {
  const shell = isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau : undefined;
  return shell?.window?.onFullscreenChange(listener) ?? ((): void => undefined);
};

/**
 * Listen for main's quit ask (D31, P49).
 *
 * Returns a no-op unsubscribe on the browser build, so the caller has one
 * shape and no host branch.
 *
 * @param handler - Run every live session's closing.
 * @returns The unsubscribe.
 * @public
 */
export const onDesktopQuitRequested = (handler: (attemptId: QuitAttemptId) => void): (() => void) => {
  const shell = isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau : undefined;
  return shell?.quit?.onAsk(handler) ?? ((): void => undefined);
};

/** Tell main every session has closed, or that the person cut it short. @public */
export const reportDesktopQuiesced = (attemptId: QuitAttemptId, forced: boolean): void => {
  if (!isDesktopBuildTarget) {
    return;
  }
  (globalThis as { tau?: DesktopShell }).tau?.quit?.reportQuiesced(attemptId, forced);
};

/**
 * The desktop seam, as `apps/ui` consumes it.
 * @public
 */
export type DesktopAgentHostConnectInput = {
  readonly workspaceRoot: string;
  /** The project id its row holds: everything the API or the repository reads names it. */
  readonly projectId: ProjectId;
  /**
   * The working copy's route key (project identity W8), which names the copy's evidence queue and its rating address.
   * A shell that predates it names both by the project id.
   */
  readonly routeKey: string;
  readonly computeMode: 'off' | 'memory' | 'durable';
  /**
   * The renderer's Machines setting: `on` gives the agent machine tools, anything else withholds them. A shell that
   * predates it reads absent as `off`.
   */
  readonly machines?: 'on' | 'off';
};

/**
 * The renderer's Machines setting as of one moment. The services utility keeps the newest by `asOf`, so a value read
 * before a later change never overrides it, whichever reaches the utility first.
 */
export type DesktopMachinesSetting = {
  readonly enabled: boolean;
  /** When the renderer read it, in milliseconds since the epoch, below a millisecond. */
  readonly asOf: number;
};

/**
 * The moment a Machines setting is read. Callers hand the bridge a value they read in the same task, and a change comes
 * from another task, so the time of the bridge call is the time of the read.
 *
 * @returns Milliseconds since the epoch.
 */
const machinesSettingClock = (): number => performance.timeOrigin + performance.now();

export type DesktopBridge = {
  /**
   * This computer's agent CLIs: their versions, what would update them and which copy runs (ACP agent policy rule 16).
   * Absent on a shell that predates them.
   */
  readonly agentInstalls?: DesktopAgentInstalls | undefined;
  /** Hear that {@link DesktopBridge.externalAgents} answers something new; absent on a shell that predates it. */
  readonly onExternalAgentsChanged?: ((listener: () => void) => () => void) | undefined;
  /** Exact AP242 measurement in the desktop services utility. */
  readonly exactMeasurement: { connect(): Promise<MessagePort> };
  readonly runtimeKernelIds: readonly string[];
  /** The first launch after install, with nothing to open. */
  readonly firstRun: boolean;
  readonly nodeFs: {
    /**
     * Absolute host directory backing the node Home workspace
     * (`app.getPath('userData')/home`). Known at preload time, so it is a plain
     * value rather than a call: `handle-store` needs it synchronously to build
     * the project-root configuration.
     */
    readonly homeRoot: string;
    /**
     * Ask main to broker a fresh `MessageChannelMain` to the node filesystem
     * host in the services utility, and hand back this side of it.
     */
    connect(): Promise<MessagePort>;
  };
  readonly agentHost: {
    /**
     * Ask main to broker a fresh `MessageChannelMain` to the portable agent
     * host's Node launcher for `workspaceRoot`, and hand back this side of it.
     *
     * The far end is `serveAgentChannel(port, launcher)` in the services
     * utility — ruling C3's launcher 2 — so the page drives it with
     * `createAgentChannelClient` from `@taucad/agent-host/channel-client`,
     * whose `connect` calls this again for every redial: structured frames, no
     * codec, the same keyed wire vocabulary the daemon serves over a WebSocket.
     * Main refuses a root the user never granted, and the promise then never
     * settles rather than resolving onto a port to nowhere.
     */
    connect(input: DesktopAgentHostConnectInput): Promise<MessagePort>;
    /** Keep launcher 2 alive for one project session in this renderer. */
    retain(workspaceRoot: string, projectId: ProjectId, attachmentId: AgentHostHoldId): Promise<void>;
    /** Release that hold and await launcher shutdown when it was the last one. */
    release(workspaceRoot: string, projectId: ProjectId, attachmentId: AgentHostHoldId): Promise<void>;
    /**
     * Tell the desktop project host that the account rated a run (LW8). The project's open host reports it under the
     * feedback grant at once and answers `held` once settled (chat reconnect D11). Anything else answers `pending`, so
     * the page delivers it again: no open host, a shell without the relay, or an older one that answers nothing.
     */
    rated(rating: DesktopRunRating): Promise<DesktopRatingAnswer>;
  };
  readonly machines: {
    /**
     * Ask main to broker a fresh `MessageChannelMain` to the node machine host
     * in the services utility, and hand back this side.
     *
     * The far end is `NodeMachineHost.serve` over that port, so the page
     * drives it with `connectMachineChannel` from `@taucad/runtime/machine` —
     * the same wire the daemon serves over a WebSocket. Printers belong to
     * this computer, not a project, so no root is named (blueprint D6).
     */
    connect(): Promise<MessagePort>;
    /**
     * Complete a ceremony `beginBinding` answered with `operator-action-required`.
     *
     * A typed access code goes straight to the host, which keeps it in the OS
     * keychain once the printer accepts it, and is never kept in page state;
     * the outcome is the host's own. A refusal rejects with the host's
     * message and, when it has one, its typed `code` on the error.
     */
    completeBinding(input: DesktopMachineBindingCompletion): Promise<MachineBindingOutcome>;
    /**
     * Tell the services utility the person's Machines setting, so the agent's machine tools follow a change at once,
     * an open agent connection included. A shell that predates it answers without doing anything.
     */
    setting(enabled: boolean): Promise<void>;
  };
  readonly compute: {
    inspect(projectRoot: string): ReturnType<ComputeStoreControl['inspect']>;
    clear(projectRoot: string): ReturnType<ComputeStoreControl['clear']>;
    collect(
      projectRoot: string,
      input: Omit<Parameters<ComputeStoreControl['collect']>[0], 'signal'>,
    ): ReturnType<ComputeStoreControl['collect']>;
  };
  /** Present only when this shell can open native directories. */
  readonly directories?: {
    readonly openLabel: string;
    readonly openIcon: 'finder' | 'file-explorer' | 'folder';
    /** Label for selecting a file or folder in its parent, e.g. `Reveal in Finder`. */
    readonly revealLabel: string;
    /** Exact saved folder grants, excluding the app-owned Home. */
    list(): Promise<readonly string[]>;
    /** Forget a folder without deleting files; refuses active projects. */
    disconnect(path: string): Promise<void>;
    /**
     * The text of a granted folder's `.tau/workspace.json`, or `undefined` when it has none or is not granted. Absent
     * on a shell that predates it (desktop resilient startup blueprint R7).
     */
    readMarker?(path: string): Promise<string | undefined>;
    onChange(listener: () => void): () => void;
    open(path: string): Promise<void>;
    /** Select a file or folder inside a granted root in the file manager. */
    reveal(path: string): Promise<void>;
  };
  readonly dialog: {
    /**
     * Native directory picker. Resolves to the chosen absolute path, or
     * `undefined` when the user cancels — the shape `showDirectoryPicker`'s
     * `AbortError` is normalized to.
     */
    selectDirectory(options?: {
      readonly id?: string;
      /** Where to open: Locate passes a folder's old place, and the picker opens at its nearest existing part (R4). */
      readonly defaultPath?: string;
    }): Promise<string | undefined>;
    /**
     * Native folder picker for an import (W7.4): the folder is copied, not
     * opened in place, so it is not admitted as a root. Resolves to the grant
     * the host minted for it and the folder's name, never its path (I6), or
     * `undefined` when the user cancels.
     */
    selectImportFolder(): Promise<{ readonly grant: string; readonly name: string } | undefined>;
    /**
     * Revoke import grants this window holds, once the import that used them
     * finished or was abandoned. Grants also lapse when the window closes.
     */
    releaseImportGrants(grants: readonly string[]): Promise<void>;
  };
  readonly openFiles: {
    /**
     * Consume the files the operating system opened with Tau, each as the
     * grant the host minted for it: the host copies them into an import's
     * staging itself (W7.4), so their bytes never cross to the page.
     */
    consume(): Promise<ReadonlyArray<{ readonly grant: string; readonly name: string }>>;
  };
  readonly generatedImages: {
    read(path: string): Promise<{ readonly path: string; readonly bytes: Uint8Array<ArrayBuffer> }>;
  };
  /** Absent while the desktop's `isQuickLookEnabled()` flag is off. */
  readonly quickLook?: NonNullable<DesktopShell['quickLook']>;
  /**
   * The renderer's RESOLVED runtime telemetry consent, sent to main on every change (sign-in, the switch, GPC), which
   * persists it so main's own reporter follows it (AR-W4-03c, AR-W5-03). Absent on a shell that predates it.
   */
  readonly telemetry?: { setConsent(consent: 'granted' | 'denied' | 'unknown'): void };
  /** Slicers that need the desktop host; absent on a shell built before them. */
  readonly slicers?: { readonly bambuStudio: DesktopBambuStudio };
  /**
   * External ACP agents launcher 2 knows about (W4-ACP), as the one canonical
   * descriptor (VSC1), which the execution selector draws one row each from.
   * Main CLI-probes and model-probes them; asked for rather than read off the
   * launch bootstrap, because that made the window wait on a 5 s vendor probe
   * (D17). Empty means Tau's own runs only.
   */
  externalAgents(): Promise<readonly ExternalAgentDescriptor[]>;
};

/** The page's view of the agent CLIs on this computer, each answer parsed. @public */
export type DesktopAgentInstalls = {
  list(): Promise<readonly AgentInstalls[]>;
  /** Read them, and ask for their newest versions, again now. */
  check(): Promise<readonly AgentInstalls[]>;
  /** Run an agent's turns with the copy at `path`. */
  choose(agentId: string, path: string): Promise<readonly AgentInstalls[]>;
  onChanged(listener: () => void): () => void;
};

/** Each agent on its own: one that does not parse is reported and never hides the others. An answer that is no list throws. */
const parsedInstalls = (answer: unknown): readonly AgentInstalls[] =>
  z
    .array(z.unknown())
    .max(16)
    .parse(answer)
    .flatMap((entry) => {
      const { data, error } = agentInstallsSchema.safeParse(entry);
      if (data === undefined) {
        console.error('[desktopBridge] an agent CLI entry could not be read', error);
        return [];
      }
      return [data];
    });

const agentInstallsOver = (shell: DesktopAgentInstallsShell): DesktopAgentInstalls => ({
  list: async () => parsedInstalls(await shell.list()),
  check: async () => parsedInstalls(await shell.check()),
  choose: async (agentId, path) => parsedInstalls(await shell.choose(agentId, path)),
  onChanged: (listener) => shell.onChanged(listener),
});

/**
 * True on the Electron renderer build.
 *
 * Re-exported, not rebound, from `@taucad/ui-core/lib/build-target`, which the
 * desktop build resolves to its `tau-desktop` variant: importers then reach the
 * literal itself, which the bundler inlines across chunks, so every desktop
 * branch folds out of the web bundle. A `const` bound to the import is not a
 * literal and survives as a runtime flag in the importing chunk.
 */
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- the re-export is what lets importers' desktop branches fold.
export { isDesktopTarget } from '@taucad/ui-core/lib/build-target';

/**
 * Build the typed Bambu Studio surface over preload's plain calls.
 *
 * @param calls - `window.tau.slicers.bambuStudio`.
 * @returns The typed surface.
 */
const bambuStudioBridge = (calls: NonNullable<DesktopShell['slicers']>['bambuStudio']): DesktopBambuStudio => ({
  status: async () => (await calls.status()) as DesktopBambuStudioStatus,
  catalog: async (filter) => bambuStudioValue(await calls.catalog(filter)),
  resolveSelection: async (input) => bambuStudioValue(await calls.resolveSelection(input)),
  settings: async (input) => bambuStudioValue(await calls.settings(input)),
});

let built: DesktopBridge | undefined;
/** Correlates one `connect()` with its own relayed port. */
let servicesRequests = 0;

/**
 * The installed bridge, or `undefined` on the web build (and on a desktop
 * renderer whose preload has not run yet).
 *
 * Built once per document from the shell's plain seam: `connect()` mints a
 * request id, subscribes to the relay, *then* asks — a shell that answers
 * synchronously must not beat its own listener.
 *
 * @returns The desktop bridge when present.
 */
export const desktopBridge = (): DesktopBridge | undefined => {
  const shell = isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau : undefined;
  if (!shell) {
    return undefined;
  }
  /**
   * One brokered concern port: mint a request id, subscribe to the relay,
   * *then* ask. Shared by both concerns so the listener-before-request order —
   * the thing a shell answering synchronously would break — exists once.
   */
  const connectServices = async (concern: string, context?: Readonly<Record<string, string>>): Promise<MessagePort> => {
    /* Dynamic so the electron renderer module never enters the web bundle's
     * eager graph — this module is reached from it. */
    const { awaitElectronRelayedPort } = await loadCode(async () => {
      const { awaitElectronRelayedPort } = await import('@taucad/runtime/electron/renderer');
      return { awaitElectronRelayedPort };
    });
    servicesRequests += 1;
    const requestId = servicesPortRequestIdSchema.parse(`tau-services-${servicesRequests}`);
    const relayed = awaitElectronRelayedPort(shell.relayTag, (payload) => payload['requestId'] === requestId);
    shell.requestServicesPort(requestId, concern, context);
    return relayed;
  };

  built ??= {
    exactMeasurement: {
      connect: async () => connectServices('exactMeasurement'),
    },
    runtimeKernelIds: shell.runtimeKernelIds ?? [],
    firstRun: shell.firstRun === true,
    /* Parsed, not trusted: the names and model ids main put here came out of a
     * vendor adapter's own config options, and this page renders them. */
    externalAgents: async () =>
      z
        .array(externalAgentDescriptorSchema)
        .max(16)
        .safeParse(await (shell.externalAgents?.() ?? [])).data ?? [],
    onExternalAgentsChanged: shell.onExternalAgentsChanged,
    agentInstalls: shell.agentInstalls === undefined ? undefined : agentInstallsOver(shell.agentInstalls),
    nodeFs: {
      homeRoot: shell.nodeFs.homeRoot,
      connect: async () => connectServices('nodeFs'),
    },
    agentHost: {
      connect: async ({ workspaceRoot, projectId, routeKey, computeMode, machines }) =>
        connectServices('agentHost', {
          workspaceRoot,
          projectId,
          routeKey,
          computeMode,
          ...(machines === undefined ? {} : { machines, machinesAsOf: String(machinesSettingClock()) }),
        }),
      retain: async (workspaceRoot, projectId, attachmentId) =>
        shell.agentHost.retain(workspaceRoot, projectId, attachmentId),
      release: async (workspaceRoot, projectId, attachmentId) =>
        shell.agentHost.release(workspaceRoot, projectId, attachmentId),
      rated: async (rating) => ((await shell.agentHost.rated?.(rating)) === 'held' ? 'held' : 'pending'),
    },
    machines: {
      connect: async () => connectServices('machines'),
      completeBinding: async (input) => {
        if (!shell.machines) {
          throw new Error('This desktop build has no machine binding ceremony.');
        }
        const answer = bindingAnswerSchema.parse(await shell.machines.completeBinding(input));
        if (answer.status === 'failed') {
          throw Object.assign(new Error(answer.message), answer.code === undefined ? {} : { code: answer.code });
        }
        return answer;
      },
      setting: async (enabled) => {
        await shell.machines?.setting?.({ enabled, asOf: machinesSettingClock() });
      },
    },
    compute: shell.compute ?? {
      inspect: async () => {
        throw new Error('Native compute controls are unavailable.');
      },
      clear: async () => {
        throw new Error('Native compute controls are unavailable.');
      },
      collect: async () => {
        throw new Error('Native compute controls are unavailable.');
      },
    },
    ...(shell.directories === undefined ? {} : { directories: shell.directories }),
    dialog: shell.dialog,
    openFiles: shell.openFiles,
    generatedImages: shell.generatedImages,
    ...(shell.quickLook === undefined ? {} : { quickLook: shell.quickLook }),
    ...(shell.telemetry === undefined ? {} : { telemetry: shell.telemetry }),
    ...(shell.slicers === undefined ? {} : { slicers: { bambuStudio: bambuStudioBridge(shell.slicers.bambuStudio) } }),
  };
  return built;
};

/**
 * Display name of an absolute host directory: its last segment.
 *
 * A picked node folder has no `FileSystemDirectoryHandle` to read `name` from,
 * and the dialog answers with a platform-native path — so both separators are
 * accepted and a trailing one is ignored. A path that is nothing but separators
 * (a drive root) keeps its own spelling rather than collapsing to an empty label.
 *
 * @param path - Absolute host directory.
 * @returns The folder's display name.
 */
export const hostPathName = (path: string): string => /[^/\\]+(?=[/\\]*$)/.exec(path)?.[0] ?? path;

/**
 * Absolute host directory of the node Home workspace.
 *
 * @returns The Home root path.
 * @throws When called off the desktop build, where Home is browser-backed.
 */
export const nodeHomeRoot = (): string => {
  const bridge = desktopBridge();
  if (!bridge) {
    throw new Error('The node filesystem backend is only available in the desktop app.');
  }
  return bridge.nodeFs.homeRoot;
};

/** Machine navigation preserves the live document and its project sessions. */
export const onDesktopMachineNavigation = (handler: (route: string) => void): (() => void) => {
  const shell = isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau : undefined;
  return shell?.quit?.onNavigate(handler) ?? ((): void => undefined);
};

/**
 * Daemon hand-offs main admitted from `tau://host/…` links, including one that arrived before the page listened.
 *
 * @param handler - Called with each hand-off.
 * @returns Unsubscribe; a no-op off the desktop build.
 */
export const onDesktopHostHandOff = (handler: (handOff: DesktopHostHandOff) => void): (() => void) => {
  const shell = isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau : undefined;
  return shell?.hostHandOff?.onHandOff(handler) ?? ((): void => undefined);
};

/** Native kernels are prepared only by the desktop's main process, never in a web session. */
export const desktopNativeKernels = (): DesktopNativeKernelBridge | undefined =>
  isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau?.nativeKernels : undefined;

/** "Set up Tau's sandbox" runs only in the desktop's main process, on the person's click, never in a web session. */
export const desktopSandbox = (): DesktopSandboxBridge | undefined =>
  isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau?.sandbox : undefined;

/** WGSL validation for the desktop kernel utilities, served by a window's WebGPU; never in a web session. */
export const desktopWgslValidation = (): DesktopWgslValidationBridge | undefined =>
  isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau?.wgslValidation : undefined;

/** Field sampling for the desktop kernel utilities' WGSL mesher, served by a window's WebGPU; never in a web session. */
export const desktopFieldSampling = (): DesktopFieldSamplingBridge | undefined =>
  isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau?.fieldSampling : undefined;

/** Updates are available only through the desktop preload, never in a web session. */
export const desktopUpdates = (): DesktopUpdateBridge | undefined =>
  isDesktopBuildTarget ? (globalThis as { tau?: DesktopShell }).tau?.updates : undefined;
