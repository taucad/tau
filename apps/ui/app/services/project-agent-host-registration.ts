import type { AgentHostHoldId } from '@taucad/types/desktop-ids';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { registrationProbeChatId } from '@taucad/ui-core/lib/chat-observation-guard';
import { desktopWorkspaceRoot, localAgentHostId, openProjectAgentHostChannel } from '#lib/agent-host-placement.js';
import { probeBrowserAgentHostCapability } from '#services/agent-host-client.js';
import { getProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import { routeKeysOf } from '@taucad/project-library/types/project-library.types';
import type { AgentChannelClient, StorageDurabilityClass } from '@taucad/agent-host';
import type { FileSystemBackend } from '@taucad/types';
import { chatIdSchema, generateCommandId } from '@taucad/agent-host/wire';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

export type ProjectAgentHostRegistration = Readonly<{ release: () => Promise<void> }>;

/*
 * The log class each storage provider declares (`packages/filesystem` providers), which is what the worker's host
 * opens for the project. Only `exclusive-append` needs the origin-private filesystem and its sync access handle.
 */
const backendDurability: Readonly<Record<FileSystemBackend, StorageDurabilityClass>> = {
  opfs: 'exclusive-append',
  indexeddb: 'transactional-rewrite',
  webaccess: 'stream-append',
  memory: 'ephemeral',
  node: 'transactional-rewrite',
};

/* A project whose storage row cannot be read keeps the strictest probe. */
const projectDurability = async (projectId: WorkingCopyId): Promise<StorageDurabilityClass> => {
  try {
    const config = await getProjectFileSystemConfig(projectId);
    return config === undefined ? 'exclusive-append' : backendDurability[config.backend];
  } catch {
    return 'exclusive-append';
  }
};

/**
 * A read-only attach on a host channel: it answers at once and opens nothing for a chat nothing wrote (W0.12); a
 * `read` would park.
 */
/* The probe's sentinel chat, as the agent host takes it; `@taucad/ui-core` names it without the agent's kinds. */
const probeChatId = chatIdSchema.parse(registrationProbeChatId);

const probeAttach = async (client: AgentChannelClient): Promise<void> => {
  const answer = await client.execute({
    type: 'attach',
    commandId: generateCommandId(),
    payload: { chatId: probeChatId },
  });
  if (answer.status === 'refused') {
    throw Object.assign(new Error(answer.message), { code: answer.code });
  }
};

/**
 * Prove this project's local agent host is usable and retain its host resource.
 *
 * Browser registration runs the real worker capability request for the log the
 * project's own storage provides: an IndexedDB project needs no origin-private
 * filesystem, so a session without one still opens it. Desktop opens
 * the real launcher channel and performs a read-only attach before the
 * session may report ready. A page `tau serve` served does the same over the
 * daemon's `agent` route, naming the project's root, which the daemon refuses
 * unless it is the folder it serves (N2, N8): the daemon owns the run and its
 * process, so the page retains nothing.
 */
export const registerProjectAgentHost = async (
  projectId: WorkingCopyId,
  attachmentId: AgentHostHoldId,
): Promise<ProjectAgentHostRegistration> => {
  const localHost = localAgentHostId();
  if (localHost === originAgentHostId) {
    const client = await openProjectAgentHostChannel(originAgentHostId, projectId);
    try {
      await probeAttach(client);
    } finally {
      client.close('project-session-ready');
    }
    return { release: async () => undefined };
  }
  if (localHost === undefined) {
    const capability = await probeBrowserAgentHostCapability({ durability: await projectDurability(projectId) });
    if (!capability.supported) {
      throw new Error(`Browser agent host is unavailable: ${capability.reason}`);
    }
    return { release: async () => undefined };
  }

  const bridge = desktopBridge();
  if (bridge === undefined) {
    throw new Error('The desktop agent-host bridge is unavailable.');
  }
  const workspaceRoot = await desktopWorkspaceRoot(projectId);
  /* `projectId` is the working copy's route key; main files the launcher under the project id its row holds, as the
   * channel names it (project identity W8). */
  const row = await getProjectFileSystemConfig(projectId);
  const heldProject = row?.projectId ?? routeKeysOf(projectId).projectId;
  await bridge.agentHost.retain(workspaceRoot, heldProject, attachmentId);
  try {
    const client = await openProjectAgentHostChannel(desktopAgentHostId, projectId);
    try {
      await probeAttach(client);
    } finally {
      client.close('project-session-ready');
    }
  } catch (error) {
    await bridge.agentHost.release(workspaceRoot, heldProject, attachmentId);
    throw error;
  }

  let released = false;
  return {
    release: async () => {
      if (released) {
        return;
      }
      await bridge.agentHost.release(workspaceRoot, heldProject, attachmentId);
      released = true;
    },
  };
};
