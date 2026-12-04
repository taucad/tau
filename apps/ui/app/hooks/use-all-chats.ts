import { filesystemSourceIdentity } from '@taucad/ui-core/services/filesystem-source-identity';
import { useQuery } from '@tanstack/react-query';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { WorkingCopyChat } from '@taucad/project-library/types/chat-storage.types';
import { useProjectManager } from '#hooks/use-project-manager.js';

type AllChatsResult = {
  /** Each chat with the working copy that holds it: two copies of one project hold the same chats. */
  readonly chats: Array<WorkingCopyChat<ChatRecord>>;
  readonly isLoading: boolean;
  readonly error: Error | undefined;
  readonly retry: () => Promise<unknown>;
};

/** Non-deleted global chat inventory for command-palette navigation. */
export function useAllChats(): AllChatsResult {
  const {
    getAllChatRecords,
    isLoading: isWorkerLoading,
    metadataObservationError,
    refreshFilesystemObservations,
  } = useProjectManager();
  const {
    data: chats = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['all-chats', 'records', filesystemSourceIdentity(getAllChatRecords)],
    queryFn: async ({ signal }) => {
      const records = await getAllChatRecords();
      signal.throwIfAborted();
      return records;
    },
    enabled: !isWorkerLoading,
  });

  return {
    chats,
    retry: async () => {
      refreshFilesystemObservations();
      return refetch();
    },
    isLoading: isWorkerLoading || isLoading,
    error: metadataObservationError ? new Error(metadataObservationError) : error instanceof Error ? error : undefined,
  };
}
