import { useEffect, useRef } from 'react';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import { toast } from '@taucad/ui/components/sonner';
import { generateChatStartupRequestId } from '@taucad/project-core/chat-id';
import { useChats } from '#hooks/use-chats.js';
import { useProject } from '#hooks/use-project.js';
import { useRevisionClient } from '#hooks/use-revision-status.js';
import { useChatWorkspaceAuthority } from '#providers/chat-workspace-authority-provider.js';
import { buildUserMessage } from '#utils/chat.utils.js';
import type { RevisionId } from '@taucad/project-core/revision-id';

/**
 * What the seeded chat is asked to do (AC14, A18/I12 — document words only).
 *
 * The prompt names the files and the conflicted revision, not the sides: the
 * turn's checkout holds only one of them, so the agent reads both from the
 * graph with the `revisions` tool's `conflict` action rather than from a
 * second, staler copy pasted here.
 *
 * @param revisionId - The conflicted revision.
 * @param paths - The files still without a side.
 * @returns The first message of the resolution chat.
 */
const resolutionPrompt = (revisionId: RevisionId, paths: readonly string[]): string =>
  [
    `Two lines changed the same ${paths.length === 1 ? 'file' : 'files'}. Please compose them:`,
    ...paths.map((path) => `- ${path}`),
    '',
    'Keep both sets of changes where they do not fight, and pick the one that belongs where they do.',
    `Read both sides with the history tool: { action: 'conflict', revision: '${revisionId}' }.`,
  ].join('\n');

/**
 * *Ask chat to resolve* — the second half of AC14.
 *
 * `resolution.machine` answers the verb with the fact, not the turn: only a
 * page (or a CLI) can start a chat, and both hold the root (A38). So the fact
 * crosses the port as `resolveWithChat` and lands here, which seeds one chat
 * and binds its placement.
 *
 * The binding places the turn on the checkout of the branch the decision lands
 * on, which holds only one side; the prompt names the conflicted revision so
 * the agent reads both sides with the `revisions` tool (A22). Nothing here
 * materializes markers, and nothing writes them into a tree.
 *
 * @returns Nothing; this is a subscriber, not a surface.
 */
export function RevisionConflictChat(): undefined {
  const client = useRevisionClient();
  const { routeKey, setFocusedChatId } = useProject();
  const { createChat } = useChats(routeKey, { enabled: false });
  const { bindConflict } = useChatWorkspaceAuthority();

  /* The seeding is tracked rather than fired and forgotten: two facts arriving
   * together would otherwise race into two chats for one conflict, and a
   * rejection would be lost. One chain, in arrival order. */
  const seeding = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (client === undefined) {
      return undefined;
    }
    const seed = async (
      request: Readonly<{ revisionId: RevisionId; checkoutId: CheckoutId | undefined; paths: readonly string[] }>,
    ): Promise<void> => {
      const message = buildUserMessage({ text: resolutionPrompt(request.revisionId, request.paths) });
      /* The same one-shot startup request *Fix in chat* uses, so the seeded
       * turn fires once on hydration and a plain pending tail is still only
       * display state (apps/ui/AGENTS.md). */
      const chat = await createChat({
        name: 'Resolve conflict',
        messages: [message],
        startupRequest: {
          id: generateChatStartupRequestId(),
          kind: 'regenerate-tail',
          messageId: message.id,
          message,
          source: 'resolve-conflict-new-chat',
          createdAt: Date.now(),
        },
      });
      bindConflict(chat.id, {
        revisionId: request.revisionId,
        paths: request.paths,
        checkoutId: request.checkoutId,
      });
      setFocusedChatId(chat.id);
    };
    return client.subscribeToasts((entry) => {
      if (entry.type !== 'resolveWithChat') {
        return;
      }
      const previous = seeding.current;
      seeding.current = (async () => {
        try {
          await previous;
        } catch {
          /* An earlier seed's failure is its own; it was reported there. */
        }
        try {
          await seed(entry);
        } catch (error) {
          /* Whatever threw is an engine sentence naming a checkout or a lease,
           * which Rule 1 forbids showing; the console is where it belongs. */
          console.error('[revisions] resolve with chat', error);
          toast.error('Could not start a chat to resolve this', {
            description: 'Tau could not start that chat. Try again.',
          });
        }
      })();
    });
  }, [bindConflict, client, createChat, setFocusedChatId]);

  return undefined;
}
