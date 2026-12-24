/**
 * Project identity W3 (audit row 24): the chat session store's record ports name the working copy its session's route
 * names, and a read that names no project reads nothing, as the device-wide search it replaced would have.
 */
import { testChatId, testStartupRequestId } from '#services/agent-ids.fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ProjectLibraryChatPorts } from '@taucad/project-library/runtime/project-library';
import { routeKeysOf, routeIdOf } from '@taucad/project-library/types/project-library.types';
import { chatRecordDependencies } from '#services/chat-record-dependencies.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const notARoute = routeKeyFixture('not-a-route');

/* A project route's key: still its project id's migrated key until W5 keys routes by working copy. */
const route = routeIdOf('proj_route0000000000000000');
const copy = routeKeysOf(route).routeId;

describe('chatRecordDependencies', () => {
  it("should name the session route's working copy on every read and write", async () => {
    const ports = mock<ProjectLibraryChatPorts>();
    const dependencies = chatRecordDependencies(ports);
    const accept = vi.fn(async () => true);

    await dependencies.getChat(testChatId('chat_a'), route);
    await dependencies.adoptLegacyChatPlacement?.(testChatId('chat_a'), route, accept);
    const writes = dependencies.chatRecordsOf(route);
    await writes.patchChat(testChatId('chat_a'), 'name', 'Renamed');
    await writes.touchChatRecency(testChatId('chat_a'), 7);
    await writes.consumeChatStartupRequest(testChatId('chat_a'), testStartupRequestId('a'));
    await writes.commitCancelledDraftRestore(testChatId('chat_a'), { messages: [] });

    expect(ports.getChat).toHaveBeenCalledWith(copy, 'chat_a');
    expect(ports.adoptLegacyChatPlacement).toHaveBeenCalledWith(copy, 'chat_a', accept);
    expect(ports.patchChat).toHaveBeenCalledWith(copy, 'chat_a', 'name', 'Renamed');
    expect(ports.touchChatRecency).toHaveBeenCalledWith(copy, 'chat_a', 7);
    expect(ports.consumeChatStartupRequest).toHaveBeenCalledWith(copy, 'chat_a', testStartupRequestId('a'));
    expect(ports.commitCancelledDraftRestore).toHaveBeenCalledWith(copy, 'chat_a', { messages: [] });
  });

  it('should read nothing for a chat whose project it is not told, rather than search for it', async () => {
    const ports = mock<ProjectLibraryChatPorts>();
    const dependencies = chatRecordDependencies(ports);

    await expect(dependencies.getChat(testChatId('chat_a'))).resolves.toBeUndefined();
    await expect(
      dependencies.adoptLegacyChatPlacement?.(testChatId('chat_a'), undefined, async () => true),
    ).resolves.toBeUndefined();

    expect(ports.getChat).not.toHaveBeenCalled();
    expect(ports.adoptLegacyChatPlacement).not.toHaveBeenCalled();
  });

  /* A binding over ports that lack one (a test's stand-in that drifted) fails when bound, not as a later rejection. */
  it('should refuse ports that lack a chat-record port, naming it', () => {
    const { touchChatRecency: _missing, ...partial } = {
      getChat: vi.fn(),
      patchChat: vi.fn(),
      adoptLegacyChatPlacement: vi.fn(),
      touchChatRecency: vi.fn(),
      consumeChatStartupRequest: vi.fn(),
      commitCancelledDraftRestore: vi.fn(),
    };

    expect(() => chatRecordDependencies(partial as unknown as ProjectLibraryChatPorts)).toThrow(
      'The chat ports lack touchChatRecency.',
    );
  });

  it('should adopt no legacy placement through ports that offer no adoption, as the chat store may not', async () => {
    const { adoptLegacyChatPlacement: _optional, ...ports } = mock<ProjectLibraryChatPorts>();
    const dependencies = chatRecordDependencies({
      ...ports,
      getChat: vi.fn(),
      patchChat: vi.fn(),
      touchChatRecency: vi.fn(),
      consumeChatStartupRequest: vi.fn(),
      commitCancelledDraftRestore: vi.fn(),
    } as unknown as ProjectLibraryChatPorts);

    await expect(
      dependencies.adoptLegacyChatPlacement?.(testChatId('chat_a'), route, async () => true),
    ).resolves.toBeUndefined();
  });

  it('should refuse a route key that names no working copy', () => {
    const dependencies = chatRecordDependencies(mock<ProjectLibraryChatPorts>());

    expect(() => dependencies.chatRecordsOf(notARoute)).toThrow();
  });
});
