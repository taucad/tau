/**
 * Test fixture: the chat store provider as it was before A2, for the component tests that mock `useProjectManager`
 * and `useFileManager` and render no app runtime. It builds its own store and mirrors those hooks' closures into it in
 * render through `setDependencies`, then hands it to the real `ChatSessionStoreProvider`. Production builds the store
 * in the runtime with the library's ports (A2).
 */
import { useState } from 'react';
import type { EventRejection } from 'xstate';
import { ChatSessionStore } from '#services/chat-session-store.js';
import type { ChatSessionStoreOptions } from '#services/chat-session-store.js';
import { ChatSessionStoreProvider } from '#hooks/chat-session-store-provider.js';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useFileManager } from '#hooks/use-file-manager.js';
import { peekRevisionClient } from '@taucad/revisions-ui/services/revision-client-registry';
import { inspect } from '#machines/inspector.js';
import { chatRecordDependencies } from '#services/chat-record-dependencies.js';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import {
  isPlacementOnThisDevice,
  isPlacementOnThisDeviceNow,
  onPlacementReachabilityChanged,
} from '#lib/agent-host-placement.js';

const warnRejectedEvent = (rejection: EventRejection): void => {
  console.warn('[ChatSessionStore] an actor rejected an event', rejection);
};

/**
 * The working copy a component test's project key names, as the mocked project manager receives it. A test names its
 * project with a short key (`'home'`, `'proj_a'`); the manager takes a working-copy id, so a key that is not a project
 * id stands for the migrated key of one made from it. Assert the manager's calls with it.
 *
 * @param label - The test's project key.
 * @returns The working copy the mirrored store names for it.
 */
export const fixtureWorkingCopyOf = (label: string): WorkingCopyId => {
  const parsed = projectIdSchema.safeParse(label);
  return migratedWorkingCopyId(
    parsed.success
      ? parsed.data
      : projectIdSchema.parse(
          `proj_${label
            .replaceAll(/[^\dA-Za-z]/gu, '')
            .slice(0, 21)
            .padEnd(21, 'x')}`,
        ),
  );
};

/**
 * A chat store provider over the mocked project manager and file manager.
 *
 * @param props - The tree, and the live project sessions the store follows.
 * @returns The provider element.
 */
export function MirroredChatSessionStoreProvider({
  children,
  projectSessions,
}: {
  readonly children: React.ReactNode;
  /** The live project sessions the store follows, as the runtime hands it the registry's (A7c). */
  readonly projectSessions?: ChatSessionStoreOptions['projectSessions'];
}): React.JSX.Element {
  const [store] = useState(
    () =>
      new ChatSessionStore({
        ...(inspect === undefined ? {} : { inspect }),
        ...(import.meta.env.DEV ? { onRejectedEvent: warnRejectedEvent } : {}),
        ...(projectSessions === undefined ? {} : { projectSessions }),
      }),
  );
  const projectManager = useProjectManager();
  const { recordFiles, watchRecordFile } = useFileManager();
  store.setDependencies({
    ...chatRecordDependencies(projectManager, fixtureWorkingCopyOf),
    isPlacementOnThisDevice,
    isPlacementOnThisDeviceNow,
    onPlacementReachabilityChanged,
    client: recordFiles,
    watchRecordFile,
    pullRemote: async (projectId, chatId) => (await peekRevisionClient(projectId)?.pullRemote(chatId)) ?? true,
  });
  return <ChatSessionStoreProvider store={store}>{children}</ChatSessionStoreProvider>;
}
