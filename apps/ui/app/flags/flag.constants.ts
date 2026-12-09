import { z } from 'zod';
import { ENV } from '#environment.config.js';
import { isDesktopTarget } from '#lib/build-target.js';

/**
 * Feature Flag Registry
 *
 * Central source of truth for all feature flags. Each flag is defined with:
 *  - a zod schema (always `z.boolean()` with a default)
 *  - a human-readable label and description for the settings UI
 *
 * To add a new flag, add an entry to `flagRegistry` — everything else
 * (types, validation, settings panel) derives from it automatically.
 */

export type FlagDefinition = {
  readonly schema: z.ZodDefault<z.ZodBoolean>;
  /** Whether users can discover and override this flag in Experimental settings. */
  readonly showInExperimental: boolean;
  readonly label: string;
  readonly description: string;
  /**
   * PostHog feature flag key this flag follows. Once the PostHog client has evaluated flags, its value (including a
   * console `posthog.featureFlags.overrideFeatureFlags` override) replaces the default; without a PostHog key, before
   * evaluation, or without analytics consent the default applies. See `#flags/remote-flags`.
   */
  readonly posthogKey?: string;
  /** Registry name of a flag that must also be on for this one to take effect. */
  readonly requires?: string;
  /**
   * `false` keeps the flag at its default whatever `tau:flags` stores. Otherwise a stored override applies to hidden
   * flags too, so a developer can turn one on from the console. A PostHog-backed flag never reads `tau:flags`.
   */
  readonly localOverride?: false;
  /**
   * `true` for a flag only the desktop app can act on. The web build leaves it out of Experimental settings and keeps it
   * at its default whatever `tau:flags` stores, so a toggle that would do nothing there never shows.
   */
  readonly desktopOnly?: true;
};

/**
 * Whether this build offers a flag: every flag on desktop, and on the web every flag not marked `desktopOnly`.
 *
 * @param definition - The flag's registry entry.
 * @returns Whether the flag can be shown and overridden in this build.
 */
export const isFlagOfferedHere = (definition: FlagDefinition): boolean =>
  definition.desktopOnly !== true || isDesktopTarget();

/**
 * Resolve the boolean default for `tauDebug` (the *Debug tools* switch).
 *
 * `TAU_DEBUG=1|true` turns the switch on by default only in an undeployed
 * build (local dev and the e2e suite, which set it). A deployed site
 * (`TAU_DEPLOY_CONTEXT` set, staging included) may carry `TAU_DEBUG` for its
 * debug routes and harnesses, but users there start with debug tools off and
 * opt in from Experimental settings. A stored override always wins because the
 * default only fires when no override is stored.
 */
export function resolveTauDebugDefault({
  isDebugEnvironment,
  deployContext,
}: {
  readonly isDebugEnvironment: boolean | undefined;
  readonly deployContext: string | undefined;
}): boolean {
  return Boolean(isDebugEnvironment) && deployContext === undefined;
}

const tauDebugDefault = resolveTauDebugDefault({
  isDebugEnvironment: ENV.TAU_DEBUG,
  deployContext: ENV.TAU_DEPLOY_CONTEXT,
});

export const flagRegistry = {
  machines: {
    schema: z.boolean().default(false),
    showInExperimental: true,
    /* Machines are hosted by the desktop services utility; the web build has none to connect to. */
    desktopOnly: true,
    label: 'Machines',
    description: 'Connect 3D printers, CNC mills and other machines, and send jobs from the Print workbench',
  },
  automaticReload: {
    schema: z.boolean().default(false),
    showInExperimental: false,
    localOverride: false,
    label: 'Automatic reload',
    description: 'Show automatic credit reload controls in Billing',
  },
  partsWarehouse: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Parts warehouse',
    description: 'Browse and remix reusable parametric parts',
  },
  webGpu: {
    showInExperimental: true,
    schema: z.boolean().default(true),
    label: 'Prefer WebGPU',
    description: 'Falls back to WebGL2 when WebGPU is unavailable',
  },
  webGpuShaderStacks: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'WebGPU shader stacks',
    description: 'Capture shader source stacks for diagnostics. This slows large model loading substantially.',
  },
  webGpuInspector: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'WebGPU inspector',
    description: 'Load the Three.js pipeline inspector for WebGPU diagnostics',
  },
  modelPinning: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Model pinning',
    description: 'Pin models to the top of the model selector',
  },
  pluginsStore: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Plugin store',
    description: 'Browse plugins and skills',
  },
  zooCloudDispatch: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Zoo cloud dispatch',
    description:
      "Offer Zoo to automatic kernel routing. Off while Zoo's cloud dispatch is closed; the change that opens dispatch turns it on",
  },
  viewerControls: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    posthogKey: 'viewer-controls',
    label: 'Viewer controls',
    description: 'Control presets, gizmo styles and Settings → Viewer',
  },
  onboarding: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    posthogKey: 'onboarding',
    label: 'Onboarding',
    description: 'The setup route and the product tour',
  },
  onboardingAutoOpen: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    posthogKey: 'onboarding-auto-open',
    requires: 'onboarding',
    label: 'Open setup on first visit',
    description: 'Open setup automatically for a person who has not finished it. Needs Onboarding',
  },
  commentPins: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    posthogKey: 'comment-pins',
    label: 'Comment pins',
    description: 'Pin numbered comments on the model and mark up images for the chat',
  },
  humanProse: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    posthogKey: 'human-prose',
    label: 'Human-friendly replies',
    description: "The agent's replies talk about the part and its practical effects in plain language",
  },
  admissionOrder: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Admission order',
    description:
      'Mount the viewer, workbench and other panes one at a time behind the chat lane (STO-25 E2c). Off until the operator reads gate G8 on staging',
  },
  trustFromRows: {
    showInExperimental: false,
    schema: z.boolean().default(false),
    label: 'Trust from rows',
    description:
      'Answer unchanged files from the trust table instead of reading them (STO-25 E1b). Off until its entry facts hold (gate G7); a change applies at the next session',
  },
  tauDebug: {
    showInExperimental: true,
    schema: z.boolean().default(tauDebugDefault),
    label: 'Debug tools',
    description: 'Show diagnostic panels and geometry inspectors',
  },
} as const satisfies Record<string, FlagDefinition>;

export type FeatureFlagName = keyof typeof flagRegistry;

/**
 * Flags whose value can arrive after the page's first client render: those PostHog decides (`posthogKey`) and those
 * that follow another flag (`requires`). They have no boolean reader: `useFeatureState` and `readFeatureState` say
 * `unknown` until the value is settled, so a consumer cannot take "not known yet" for "off".
 */
export type RemoteFeatureFlagName = {
  [K in FeatureFlagName]: (typeof flagRegistry)[K] extends
    | { readonly posthogKey: string }
    | { readonly requires: string }
    ? K
    : never;
}[FeatureFlagName];

/** Flags whose value is known synchronously on the client (a build default or a stored override). */
export type LocalFeatureFlagName = Exclude<FeatureFlagName, RemoteFeatureFlagName>;

/**
 * Whether a flag is on, off, or not known yet. `unknown` holds during the server render and hydration for every flag,
 * and for a {@link RemoteFeatureFlagName} until PostHog has answered or the host decided no answer will come. A failed
 * flag load is `unknown` too: it decided nothing, so neither `on` nor `off` may follow from it.
 */
export type FeatureFlagState = 'on' | 'off' | 'unknown';

/**
 * Why a flag is or is not known, for a gate that must stop waiting ({@link FeatureFlagState} folds the last two into
 * `unknown`): `pending` while an answer is still coming, `failed` when it was due and did not arrive. Neither is a
 * value; a later answer turns `failed` into `on` or `off`.
 */
export type FeatureFlagAnswer = 'on' | 'off' | 'pending' | 'failed';

/**
 * What a gate on a flag does: `waiting` while the answer is still coming, `open` on `on` or a failed load (it fails
 * open), `closed` on an answered `off` before it ever opened. Once open it stays open.
 */
export type FeatureGate = 'waiting' | 'open' | 'closed';

/**
 * Whether a registry name is a {@link RemoteFeatureFlagName}.
 *
 * @param name - The registry name.
 * @returns Whether its value can arrive after the first client render.
 */
export const isRemoteFeatureFlag = (name: FeatureFlagName): name is RemoteFeatureFlagName => {
  const definition: FlagDefinition = flagRegistry[name];
  return definition.posthogKey !== undefined || definition.requires !== undefined;
};

export const featureFlagNames = Object.keys(flagRegistry) as FeatureFlagName[];

export const experimentalFeatureFlagNames: readonly LocalFeatureFlagName[] = featureFlagNames.filter(
  (name): name is LocalFeatureFlagName =>
    flagRegistry[name].showInExperimental && isFlagOfferedHere(flagRegistry[name]) && !isRemoteFeatureFlag(name),
);

/**
 * Zod object schema built from the registry.
 * Parsing unknown data through this guarantees every key exists and is a
 * boolean, falling back to the registered default for missing / invalid values.
 */
export const featureFlagsSchema = z.object(
  Object.fromEntries(featureFlagNames.map((name) => [name, flagRegistry[name].schema])) as {
    [K in FeatureFlagName]: (typeof flagRegistry)[K]['schema'];
  },
);

export type FeatureFlags = z.infer<typeof featureFlagsSchema>;

/** The resolved values of the {@link LocalFeatureFlagName} flags: what a boolean reader may show. */
export type LocalFeatureFlags = Readonly<Pick<FeatureFlags, LocalFeatureFlagName>>;

/**
 * Resolved defaults (all flags at their default values).
 * Useful as a fallback when storage is unavailable.
 */
export const featureFlagDefaults: FeatureFlags = featureFlagsSchema.parse({});

export const featureFlagStorageKey = 'tau:flags';
