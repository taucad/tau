import { z } from 'zod';

import type { ChatId, ExternalAgentDescriptor, StoredRunId } from '@taucad/agent-host/wire';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';
import { userIdSchema } from '@taucad/project-core/user-id';
import { absentIfRefused, warnSetAsideOnce } from '@taucad/ids';
import { hostSessionIdSchema } from '@taucad/project-core/host-session-id';
import type { HostSessionId } from '@taucad/project-core/host-session-id';

export const pairingResponseSchema = z.object({
  deviceCode: z.string().min(16),
  userCode: z.string().min(4),
  verificationUri: z.url(),
  expiresAt: z.iso.datetime(),
  pollInterval: z.number().int().min(250).max(30_000),
});

export const pairingTokenResponseSchema = z.object({
  deviceId: pairedDeviceIdSchema,
  credential: z.string().min(32),
  /* The account the device was paired to, which the funded gateway names as its principal (RH-S6). Optional: an API
   * that does not send it yet still pairs. */
  accountId: absentIfRefused(
    userIdSchema,
    warnSetAsideOnce('[host] the pairing answer names an account id this build does not read, so it is set aside'),
  ),
});

const offerSchema = z.object({
  v: z.literal(1),
  type: z.literal('offer'),
  sessionId: hostSessionIdSchema,
  runtimeVersion: z.string().min(1),
  runtimeUrl: z.url(),
  fileSystemUrl: z.url(),
  runtimeAuthorization: z.string().min(32),
  fileSystemAuthorization: z.string().min(32),
  /* Optional so an API that has not shipped rung 2 — or a daemon started
   * without `--agent-port` — still pairs: the agent route is spliced only when
   * both sides offer it. */
  agentUrl: z.url().optional(),
  agentAuthorization: z.string().min(32).optional(),
  expiresAt: z.iso.datetime(),
});

const revokeSchema = z.object({
  v: z.literal(1),
  type: z.literal('revoke'),
  sessionId: hostSessionIdSchema,
});

export const hostControlInboundSchema = z.discriminatedUnion('type', [offerSchema, revokeSchema]);

/** Relay-to-daemon control message. @internal */
export type HostControlInbound = z.infer<typeof hostControlInboundSchema>;

/**
 * What this daemon can do beyond remote compute.
 *
 * Absent means "compute only": the API mints no agent grant and puts no
 * `agentUrl` on the offer, so an older daemon still pairs unchanged.
 *
 * @internal
 */
export type HostCapabilities = {
  readonly agent?: {
    readonly workspaceRoot: string;
    /**
     * External ACP agents this daemon knows about (W4-ACP): one canonical
     * descriptor each, carrying the probed model list — and, for an agent whose
     * adapter or CLI failed, the refusal code instead. Absent means Tau's own
     * runs only.
     */
    readonly externalAgents?: readonly ExternalAgentDescriptor[];
  };
};

/**
 * A run's state as the API's run directory records it (PH19 ruling 2).
 *
 * `paused` is the log's word for "an approval is pending"; the directory's is
 * `awaiting-approval`, because that is what a client that lost its page needs to
 * read off a row it can only see the outside of.
 *
 * @public
 */
export type HostRunState = 'admitted' | 'running' | 'awaiting-approval' | 'completed' | 'failed' | 'cancelled';

/** Daemon-to-relay control message. @internal */
export type HostControlOutbound =
  | {
      readonly v: 1;
      readonly type: 'ready';
      readonly deviceId: PairedDeviceId;
      readonly runtimeVersion: string;
      readonly capacity: number;
      readonly capabilities?: HostCapabilities;
    }
  | {
      /**
       * One run's identity and state — never its content. The transcript stays
       * in `<workspace>/.tau/chats/<chatId>/events.jsonl`; this frame exists so
       * a client that lost its page can find the run again.
       */
      readonly v: 1;
      readonly type: 'run';
      readonly runId: StoredRunId;
      readonly chatId: ChatId;
      readonly state: HostRunState;
      readonly updatedAt: string;
    }
  | { readonly v: 1; readonly type: 'accept'; readonly sessionId: HostSessionId }
  | {
      readonly v: 1;
      readonly type: 'reject';
      readonly sessionId: HostSessionId;
      readonly code: 'BUSY' | 'CHILD_UNAVAILABLE' | 'VERSION_MISMATCH';
    };
