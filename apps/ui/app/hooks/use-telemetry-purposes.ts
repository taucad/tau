import { z } from 'zod';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UseMutationResult } from '@tanstack/react-query';
import { useSession } from '@better-auth-ui/react';
import { authClient } from '#lib/auth-client.js';
import { ENV } from '#environment.config.js';
import { recordApiRequestId } from '@taucad/ui-core/lib/api-request-id';

/** The agent-observability processing purposes, in the server's order. */
export const telemetryPurposes = ['summary', 'feedback', 'content', 'diagnosis', 'reuse', 'training'] as const;

/** One processing purpose. */
export type TelemetryPurpose = (typeof telemetryPurposes)[number];

/** The effective state of one purpose, exactly as the server resolved it. */
export type TelemetryPurposeState = {
  purpose: TelemetryPurpose;
  allowed: boolean;
  decided: boolean;
  granted: boolean;
  refusal?: string;
};

/** The whole effective answer for the signed-in account. */
export type EffectiveTelemetryPurposes = {
  epoch: string;
  /** Absent while no approved notice is in force, which is when nothing can be decided. */
  noticeVersion?: string;
  /** The Tau Cloud project the answer is for, when the question named one. */
  projectId?: ProjectId;
  purposes: TelemetryPurposeState[];
};

/** One explicit decision; a request names every purpose it decides. */
export type PurposeDecision = Readonly<{ purpose: TelemetryPurpose; granted: boolean }>;

/** The query key root, so a sign-out can drop every subject's answer at once. */
export const telemetryPurposesQueryKey = ['telemetry-purposes'] as const;

/** How long one subject's answer is used without asking again. Milliseconds. @public */
export const telemetryPurposesStaleTime = 5 * 60 * 1000;

const subjectKey = (userId: string, projectId: ProjectId | undefined): readonly unknown[] => [
  ...telemetryPurposesQueryKey,
  userId,
  projectId ?? null,
];

/** The project an answer names, parsed. */
const answerProjectSchema = z.object({ projectId: projectIdSchema.optional() });

const request = async (path: string, init: RequestInit): Promise<EffectiveTelemetryPurposes> => {
  const response = await fetch(`${ENV.TAU_API_URL}/v1/telemetry-purposes${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });

  if (!response.ok) {
    throw recordApiRequestId(new Error(`Failed to read agent-observability purposes: ${response.status}`), response);
  }

  const body: unknown = await response.json();
  /* The project the server echoes is parsed where it arrives; an answer whose project does not read as one names none. */
  const echoed = answerProjectSchema.safeParse(body);
  const { projectId: _unparsed, ...answer } = body as EffectiveTelemetryPurposes;
  return echoed.success && echoed.data.projectId !== undefined
    ? { ...answer, projectId: echoed.data.projectId }
    : answer;
};

type UseTelemetryPurposesReturn = {
  /** The server's answer, or `undefined` while it is unknown. Never a local default. */
  effective: EffectiveTelemetryPurposes | undefined;
  /** Whether a purpose is permitted. Unknown is not permitted. */
  isAllowed: (purpose: TelemetryPurpose) => boolean;
  /** The state to display, which is a refusal for every purpose until the server answers. */
  stateOf: (purpose: TelemetryPurpose) => TelemetryPurposeState;
  /** False while no approved notice is in force, which is when no decision can be taken. */
  canDecide: boolean;
  isLoading: boolean;
  error: unknown;
  /** Record one explicit decision per named purpose in one request; resolves once the server has answered. */
  decide: UseMutationResult<EffectiveTelemetryPurposes, unknown, readonly PurposeDecision[]>['mutateAsync'];
  isDeciding: boolean;
};

const unknownState = (purpose: TelemetryPurpose): TelemetryPurposeState => ({
  purpose,
  allowed: false,
  decided: false,
  granted: false,
  refusal: 'no-decision',
});

/**
 * Read and decide the agent-observability processing purposes for the signed-in
 * account.
 *
 * The answer is cached per principal and project, never globally: an account
 * switch asks again rather than showing the previous account's grants, and a
 * sign-out drops every cached answer. Nothing here infers a permission from a
 * missing field — an unknown purpose is a refused purpose.
 *
 * @param options - `projectId` scopes the question to one Tau Cloud project: never a working copy's route key (route-key
 *   cloud identity S12). `enabled: false` asks nothing, as while a scoped caller's project is not known yet; its answer
 *   then stays unknown, which refuses every purpose.
 * @returns The effective state, the decision mutation and their query state.
 */
export function useTelemetryPurposes(
  options: Readonly<{ projectId?: ProjectId | undefined; enabled?: boolean }> = {},
): UseTelemetryPurposesReturn {
  const queryClient = useQueryClient();
  const { data: session } = useSession(authClient);
  const userId = session?.user.id;
  const { projectId, enabled = true } = options;

  /* A sign-out or an account switch invalidates every subject's answer. A
   * response already in flight for the previous principal lands under that
   * principal's key, which this has just dropped, so it is never displayed. */
  useEffect(() => {
    if (userId === undefined) {
      queryClient.removeQueries({ queryKey: telemetryPurposesQueryKey });
    }
  }, [queryClient, userId]);

  const queryKey = subjectKey(userId ?? '', projectId);
  const {
    data: cached,
    isLoading,
    error,
  } = useQuery({
    queryKey,
    queryFn: async () =>
      request(projectId === undefined ? '' : `?projectId=${encodeURIComponent(projectId)}`, { method: 'GET' }),
    enabled: userId !== undefined && enabled,
    /* Every rating under every assistant message reads this answer: without a stale time each mount asked again,
     * about 25 requests in 15 s of a turn (chat performance plan WP-02). A decision made here invalidates every subject
     * of the account below, and the server checks consent again on every upload, so a cached answer only ever shows. */
    staleTime: telemetryPurposesStaleTime,
    retry: 1,
    retryDelay: 1000,
  });

  /* A disabled caller's key can name an answer another caller cached, such as the account's while a scoped caller's
   * project is not known yet: it must not read that answer as its own, so it stays unknown and can decide nothing. */
  const effective = enabled ? cached : undefined;

  const mutation = useMutation({
    mutationKey: [...queryKey, 'decide'],
    mutationFn: async (decisions: readonly PurposeDecision[]) => {
      const noticeVersion = effective?.noticeVersion;
      if (noticeVersion === undefined) {
        throw new Error('No agent-observability notice is in force, so no purpose can be decided.');
      }
      return request('', {
        method: 'PUT',
        body: JSON.stringify({ noticeVersion, decisions }),
      });
    },
    async onSettled() {
      // The PUT answers for the account alone, and a refusal (such as a stale notice) leaves the cached
      // answer stale too; refetch either way so the key shows the server's current answer. An account decision also
      // changes every project's effective answer, so every subject of this account is asked again.
      await queryClient.invalidateQueries({ queryKey: [...telemetryPurposesQueryKey, userId ?? ''] });
    },
  });

  const stateOf = (purpose: TelemetryPurpose): TelemetryPurposeState =>
    effective?.purposes.find((state) => state.purpose === purpose) ?? unknownState(purpose);

  return {
    effective,
    isAllowed: (purpose) => stateOf(purpose).allowed,
    stateOf,
    canDecide: typeof effective?.noticeVersion === 'string',
    isLoading,
    error,
    decide: mutation.mutateAsync,
    isDeciding: mutation.isPending,
  };
}
