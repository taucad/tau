import { filesystemSourceIdentity } from '@taucad/ui-core/services/filesystem-source-identity';
import { useQuery } from '@tanstack/react-query';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { ChatWorkingCopy } from '@taucad/project-library/types/chat-storage.types';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { chatQueryKeyOf, chatWorkingCopyOf } from '@taucad/project-library/types/project-library.types';

/** Chat metadata of one working copy (a listed row's keys, or a project route's key), for navigation surfaces. */
export function useChatRecords(
  project: WorkingCopyId | ChatWorkingCopy | undefined,
  options?: { includeDeleted?: boolean; enabled?: boolean },
): {
  readonly chats: ChatRecord[];
  readonly isLoading: boolean;
  readonly error: string | undefined;
  readonly retry: () => Promise<unknown>;
} {
  const {
    getChatRecordsForResource,
    isLoading: isWorkerLoading,
    getMetadataObservationError,
    refreshFilesystemObservations,
  } = useProjectManager();
  const includeDeleted = options?.includeDeleted ?? false;
  const resourceId = project === undefined ? undefined : chatQueryKeyOf(project);
  const {
    data: chats = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['chats', resourceId, 'records', filesystemSourceIdentity(getChatRecordsForResource), { includeDeleted }],
    queryFn: async ({ signal }) => {
      if (project === undefined) {
        return [];
      }
      const records = await getChatRecordsForResource(chatWorkingCopyOf(project).workingCopyId, { includeDeleted });
      signal.throwIfAborted();
      return records;
    },
    enabled: options?.enabled !== false && !isWorkerLoading && resourceId !== undefined,
  });

  return {
    chats,
    isLoading: isWorkerLoading || isLoading,
    error:
      (resourceId === undefined ? undefined : getMetadataObservationError(resourceId)) ??
      (error instanceof Error ? error.message : undefined),
    retry: async () => {
      refreshFilesystemObservations(resourceId);
      return refetch();
    },
  };
}
