import { z } from 'zod';
import { readStoredRows, warnSetAsideOnce } from '@taucad/ids';
import type { ProjectId } from '@taucad/project-core/project-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

import { externalAgentDescriptorSchema } from '@taucad/agent-host/wire';

import { ENV } from '#environment.config.js';
import { recordApiRequestId } from '@taucad/ui-core/lib/api-request-id';
import { pairedDeviceIdSchema } from '@taucad/project-core/paired-device-id';
import type { PairedDeviceId } from '@taucad/project-core/paired-device-id';
import { hostSessionIdSchema } from '@taucad/project-core/host-session-id';

const hostDeviceSchema = z.object({
  id: pairedDeviceIdSchema,
  label: z.string(),
  createdAt: z.coerce.date(),
  lastSeenAt: z.coerce.date().nullable(),
  revokedAt: z.coerce.date().nullable(),
  online: z.boolean(),
  runtimeVersion: z.string().optional(),
  capacity: z.number().int().positive().optional(),
  /**
   * Present only while the device is online *and* advertised the agent
   * capability in its control `ready` frame (W4 ruling 4). Its absence is the
   * only signal that a paired daemon has no agent workspace to place a turn on.
   */
  agent: z
    .object({
      workspaceRoot: z.string(),
      /** External ACP agents this daemon knows about (W4-ACP); absent = Tau runs only. */
      externalAgents: z.array(externalAgentDescriptorSchema).max(16).optional(),
    })
    .optional(),
  /**
   * The project this device is the cloud host *for* (launcher 3), or null for a
   * device the user paired themselves.
   *
   * It is what lets the selector show one "Tau Cloud" row for the project in
   * front of the user instead of another machine's name.
   *
   * Stored text: the API took any project name until project ids had a format, and such a device is still a cloud host.
   */
  cloudProjectId: storedProjectIdSchema.nullable().optional(),
});

const reportUnreadDevice = warnSetAsideOnce(
  '[remote-hosts] A paired computer is not in the shape this build reads, so it is not listed.',
);

const hostSessionSchema = z.object({
  id: hostSessionIdSchema,
  runtimeVersion: z.string(),
  expiresAt: z.iso.datetime(),
  url: z.url(),
  /** The relayed `/agent` socket, minted only for a device advertising the capability. */
  agentUrl: z.url().optional(),
});

const apiBase = (): string => `${ENV.TAU_API_URL.replace(/\/$/u, '')}/v1/agents`;

export type RemoteHostDevice = z.infer<typeof hostDeviceSchema>;
export type RemoteHostSession = z.infer<typeof hostSessionSchema>;

export class RemoteHostApiError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * What each refusal code means, in words the card can show.
 *
 * The API refuses with a `code` and usually no `message` — `ConflictException
 * ({ code: 'BUSY' })` for a daemon at capacity, and the daemon's own
 * `BUSY | CHILD_UNAVAILABLE | VERSION_MISMATCH` rejects arrive the same way.
 * Falling back to a generic sentence threw the only actionable fact away.
 */
const refusalMessages: Readonly<Record<string, string>> = {
  agentNotFound: 'That computer is no longer paired with your account.',
  busy: 'That computer is busy. Try again in a moment.',
  childUnavailable: 'That computer couldn’t start Tau.',
  cloudHostUnavailable: 'Couldn’t start the cloud agent.',
  deviceOffline: 'That computer is offline. Start `tau serve` on it and try again.',
  versionMismatch: 'That computer runs a different Tau version. Update it and try again.',
};

/**
 * Refusals whose `error` field is the API's own sentence rather than Nest's
 * generic status phrase.
 *
 * `HttpExceptionFilter` maps an exception's string `message` onto `error` and
 * synthesises `"Conflict Exception"` when there is none, so appending `error`
 * to every phrase would bolt that noise onto sentences that already say more.
 * A cloud provisioning refusal is the one that carries a reason worth reading —
 * which image is missing, which daemon is down.
 */
const reasonedRefusals: ReadonlySet<string> = new Set(['CLOUD_HOST_UNAVAILABLE']);

const refusalMessage = (code: string, reason: string | undefined): string => {
  const key = code.toLowerCase().replaceAll(/_(?<letter>[a-z])/gu, (_match, letter: string) => letter.toUpperCase());
  const phrase = refusalMessages[key] ?? `Tau Host refused the request (${code}).`;
  return reason && reasonedRefusals.has(code) ? `${phrase.replace(/\.$/u, '')}: ${reason}` : phrase;
};

const request = async (path: string, init?: RequestInit): Promise<Response> => {
  const response = await fetch(`${apiBase()}${path}`, {
    ...init,
    credentials: 'include',
    headers: { accept: 'application/json', ...init?.headers },
  });
  if (response.ok) {
    return response;
  }
  const body = (await response.json().catch(() => undefined)) as
    | { code?: string; message?: string; error?: string }
    | undefined;
  const code = body?.code ?? `HTTP_${String(response.status)}`;
  throw recordApiRequestId(new RemoteHostApiError(code, body?.message ?? refusalMessage(code, body?.error)), response);
};

/** The account's paired computers. One this build cannot read is reported and left out, and the rest still list. */
export const listRemoteHosts = async (): Promise<RemoteHostDevice[]> => {
  const response = await request('');
  const { rows, setAside } = readStoredRows(hostDeviceSchema, z.array(z.unknown()).parse(await response.json()));
  for (const { value } of setAside) {
    // Told apart by id: the rest of a computer's row changes while it is online, and one warning is enough.
    reportUnreadDevice(typeof value === 'object' && value !== null && 'id' in value ? value.id : value);
  }
  return [...rows];
};

export const approveRemoteHostPairing = async (userCode: string): Promise<void> => {
  await request('/pairings/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userCode }),
  });
};

export const revokeRemoteHost = async (deviceId: PairedDeviceId): Promise<void> => {
  await request(`/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
};

const cloudHostSchema = z.object({
  deviceId: pairedDeviceIdSchema,
  label: z.string(),
  state: z.enum(['existing', 'provisioned']),
});

/** What `POST /v1/agents/cloud` answers — never a credential. @public */
export type CloudHostProvisioning = z.infer<typeof cloudHostSchema>;

/**
 * Provision — or recover — this project's cloud host.
 *
 * Idempotent per owner and project: calling it for a project that already has a
 * host returns that host rather than starting a second one, so the selector can
 * call it on every choice without checking first.
 *
 * @param projectId - The Tau Cloud project whose host this is: never a working copy's route key.
 * @returns The device the caller can now place turns on.
 * @public
 */
export const provisionCloudHost = async (projectId: ProjectId): Promise<CloudHostProvisioning> => {
  const response = await request('/cloud', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId }),
  });
  return cloudHostSchema.parse(await response.json());
};

export const createRemoteHostSession = async (
  deviceId: PairedDeviceId,
  runtimeVersion: string,
): Promise<RemoteHostSession> => {
  const response = await request(`/${encodeURIComponent(deviceId)}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runtimeVersion }),
  });
  return hostSessionSchema.parse(await response.json());
};
