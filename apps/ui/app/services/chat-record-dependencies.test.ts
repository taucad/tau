/**
 * Project identity W3 (audit row 24): the chat session store's record ports name the working copy its session's route
 * names, and a read that names no project reads nothing, as the device-wide search it replaced would have.
 */
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ProjectLibraryChatPorts } from '@taucad/project-library/runtime/project-library';
import { routeKeysOf } from '@taucad/project-library/types/project-library.types';
import { chatRecordDependencies } from '#services/chat-record-dependencies.js';

/* A project route's key: still its project id's migrated key until W5 keys routes by working copy. */
const route = 'proj_route0000000000000000';
const copy = routeKeysOf(route).routeId;

describe('chatRecordDependencies', () => {
  it("should name the session route's working copy on every read and write", async () => {
    const ports = mock<ProjectLibraryChatPorts>();
    const dependencies = chatRecordDependencies(ports);
    const accept = vi.fn(async () => true);

    await dependencies.getChat('chat_a', route);
    await dependencies.adoptLegacyChatPlacement?.('chat_a', route, accept);
    const writes = dependencies.chatRecordsOf(route);
    await writes.patchChat('chat_a', 'name', 'Renamed');
    await writes.touchChatRecency('chat_a', 7);
    await writes.consumeChatStartupRequest('chat_a', 'req_a');
    await writes.commitCancelledDraftRestore('chat_a', { messages: [] });

    expect(ports.getChat).toHaveBeenCalledWith(copy, 'chat_a');
    expect(ports.adoptLegacyChatPlacement).toHaveBeenCalledWith(copy, 'chat_a', accept);
    expect(ports.patchChat).toHaveBeenCalledWith(copy, 'chat_a', 'name', 'Renamed');
    expect(ports.touchChatRecency).toHaveBeenCalledWith(copy, 'chat_a', 7);
    expect(ports.consumeChatStartupRequest).toHaveBeenCalledWith(copy, 'chat_a', 'req_a');
    expect(ports.commitCancelledDraftRestore).toHaveBeenCalledWith(copy, 'chat_a', { messages: [] });
  });

  it('should read nothing for a chat whose project it is not told, rather than search for it', async () => {
    const ports = mock<ProjectLibraryChatPorts>();
    const dependencies = chatRecordDependencies(ports);

    await expect(dependencies.getChat('chat_a')).resolves.toBeUndefined();
    await expect(
      dependencies.adoptLegacyChatPlacement?.('chat_a', undefined, async () => true),
    ).resolves.toBeUndefined();

    expect(ports.getChat).not.toHaveBeenCalled();
    expect(ports.adoptLegacyChatPlacement).not.toHaveBeenCalled();
  });

  it('should refuse a route key that names no working copy', () => {
    const dependencies = chatRecordDependencies(mock<ProjectLibraryChatPorts>());

    expect(() => dependencies.chatRecordsOf('not-a-route')).toThrow();
  });
});
