import { z } from 'zod';

import { signInAgentSchema } from '#desktop-agent-sign-in.js';

/**
 * The external-agent CLIs installed on this computer, as the desktop's page sees them (ACP agent policy rule 16).
 *
 * Main reads them and preload relays them to this computer's own page. They hold local paths, so they are not part of
 * the agent descriptor, which a paired host publishes.
 */

/** Fixed IPC routes between preload and main. @public */
export const desktopAgentInstallsChannels = {
  /** Answer the installs; main re-reads them in the background when they are older than a minute. */
  list: 'tau:agent-installs:list',
  /** Read the installs and their newest versions again now, then answer. */
  check: 'tau:agent-installs:check',
  /** Run turns with another copy: `(agentId, path)`. */
  choose: 'tau:agent-installs:choose',
  /** Main tells each window its last answer changed. */
  changed: 'tau:agent-installs:changed',
} as const;

/** How many copies of one CLI main lists. @public */
export const agentInstallCopiesLimit = 32;

const versionSchema = z.string().max(64);
const pathSchema = z.string().min(1).max(4096);

/** Who installed a copy, and so who updates it. @public */
export const agentInstallMethodSchema = z.enum(['installer', 'npm', 'homebrew', 'winget', 'app', 'unknown']);

/** @public */
export type AgentInstallMethod = z.infer<typeof agentInstallMethodSchema>;

/**
 * What would get this agent a newer CLI: `use` another copy already here, run its own `update` in Tau's terminal, or
 * update it `manual`ly, because Tau knows no command that is certain to be right.
 *
 * @public
 */
export const agentInstallOfferSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('use'), version: versionSchema, path: pathSchema }),
  z.strictObject({ kind: z.literal('update'), version: versionSchema, command: z.string().max(4096) }),
  z.strictObject({ kind: z.literal('manual'), version: versionSchema }),
]);

/** @public */
export const agentInstallsSchema = z.strictObject({
  agentId: signInAgentSchema,
  displayName: z.string().min(1).max(128),
  /** Every copy, in search order. */
  copies: z
    .array(
      z.strictObject({
        path: pathSchema,
        version: versionSchema.optional(),
        method: agentInstallMethodSchema,
        /** The copy Tau runs. */
        isInUse: z.boolean(),
      }),
    )
    .max(agentInstallCopiesLimit),
  /** The person turned this CLI's updates off, so Tau checks for none. */
  areUpdatesOff: z.boolean(),
  /** Whether the newest version is known, so no offer means the copy in use is current. */
  isLatestKnown: z.boolean(),
  offer: agentInstallOfferSchema.optional(),
});

/** One agent's CLI on this computer. @public */
export type AgentInstalls = z.infer<typeof agentInstallsSchema>;

/** @public */
export type AgentInstallOffer = z.infer<typeof agentInstallOfferSchema>;

/** The seam the desktop preload exposes as `window.tau.agentInstalls`; answers are parsed by the page. @public */
export type DesktopAgentInstallsShell = {
  list(): Promise<unknown>;
  check(): Promise<unknown>;
  choose(agentId: string, path: string): Promise<unknown>;
  onChanged(listener: () => void): () => void;
};
