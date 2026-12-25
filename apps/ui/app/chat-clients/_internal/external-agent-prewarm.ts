/**
 * Open an external agent's session while the person writes (chat performance WP-18 step 1).
 *
 * The composer taking focus (`chat-textarea.tsx`), the person's own act and never a passing render, asks the host of
 * the ACP agent it names to open the chat's session before the turn: the
 * adapter's spawn and `session/new` (1.25 s and 485 ms of a 2.57 s first turn, measured) then happen during the dwell,
 * and the turn finds the session open. The host decides whether it opens anything: one prewarm at a time, never by
 * closing a lent session, never for an agent it cannot start, and an unused one is evicted first and idle-expires.
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { originAgentHostId } from '@taucad/project-core/agent-host-id';
import type { CadAgentExecution } from '@taucad/chat';
import { dialExecutionHost } from '#chat-clients/_internal/turn-body.js';
import { assertOriginServesProject } from '#lib/agent-host-placement.js';
import { hostChatIdOf } from '#services/agent-chat-id.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/* The one session this window last asked for: a re-render, a remount or a second chat surface asks once (WP-18). */
let asked: string | undefined;

/**
 * Ask the chat's agent host for the chat's session, once per selection in this window.
 *
 * @param input - The project, the chat, and the execution its next turn runs.
 * @param dial - Opens the execution's host channel; tests pass a fake.
 * @param servesProject - Refuses the daemon that served this page when its folder is not the project's.
 */
export const prewarmExternalAgent = async (
  input: Readonly<{ projectId: WorkingCopyId; chatId: ChatId; execution: CadAgentExecution }>,
  dial: typeof dialExecutionHost = dialExecutionHost,
  servesProject: typeof assertOriginServesProject = assertOriginServesProject,
): Promise<void> => {
  const { execution, projectId } = input;
  /* A chat stored under an id the agent host refuses has no session to open. */
  const chatId = hostChatIdOf(input.chatId);
  if (execution.kind !== 'acp' || chatId === undefined) {
    return;
  }
  const key = JSON.stringify([execution.hostId, execution.agentId, chatId]);
  if (asked === key) {
    return;
  }
  asked = key;
  try {
    /* A turn admission would refuse opens no session: the agent would start in a folder that is not this project's. */
    if (execution.hostId === originAgentHostId) {
      await servesProject(projectId);
    }
    const client = await dial(execution, projectId);
    try {
      await client.prewarm({
        chatId,
        agent: {
          kind: 'acp',
          id: execution.agentId,
          hostId: execution.hostId,
          ...(execution.model === undefined ? {} : { model: execution.model }),
          ...(execution.config === undefined ? {} : { config: execution.config }),
        },
      });
    } finally {
      client.close();
    }
  } catch {
    /* A host this device cannot reach, one that predates prewarm, or a folder that is not this project's: the turn
     * opens its own session or is refused with the reason, as before. */
  }
};

/**
 * Forget the window's last prewarm, for tests.
 *
 * @internal
 */
export const resetExternalAgentPrewarm = (): void => {
  asked = undefined;
};
