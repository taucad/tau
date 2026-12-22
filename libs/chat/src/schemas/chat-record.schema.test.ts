import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { describe, expect, it, vi } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { chatIdSchema, chatStartupRequestIdSchema } from '@taucad/project-core/chat-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import type { Chat } from '#types/chat.types.js';
import type { AcpAgentExecution } from '#schemas/agent-config.schema.js';
import type { MyUIMessage } from '#types/message.types.js';
import { chatRecordSchema, parseChatRecord, serializeChatRecord } from '#schemas/chat-record.schema.js';

const chat: Chat = {
  id: chatIdSchema.parse('chat_one'),
  resourceId: projectIdSchema.parse('proj_abcdefghijklmnopqrstu'),
  name: 'Bracket',
  messages: [{ id: 'msg_1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
  createdAt: 1,
  updatedAt: 2,
  recencyAt: 2,
};

describe('chat record', () => {
  it('round-trips irreversible deletion metadata and rejects invalid timestamps', () => {
    expect(parseChatRecord(serializeChatRecord({ ...chat, deletedAt: 3, purgedAt: 4 }))).toMatchObject({
      deletedAt: 3,
      purgedAt: 4,
    });
    for (const purgedAt of [-1, 1.5, 'now']) {
      expect(chatRecordSchema.safeParse({ ...chat, purgedAt }).success).toBe(false);
    }
  });
  /* A record is read field by field: an external agent's execution whose host no agent host id parses is reported and
   * dropped, and the rest of the record reads; an execution whose host parses, or that names none, is kept as written. */
  it('drops and reports an external agent execution whose host does not parse, and reads the rest of the record', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const record = (activeExecution: unknown): string =>
        JSON.stringify({
          id: 'chat_one',
          resourceId: chat.resourceId,
          name: 'Bracket',
          createdAt: 1,
          updatedAt: 2,
          activeExecution,
        });
      expect(parseChatRecord(record({ kind: 'acp', hostId: '', agentId: 'codex' }))).toEqual({
        id: 'chat_one',
        resourceId: chat.resourceId,
        name: 'Bracket',
        createdAt: 1,
        updatedAt: 2,
      });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('the execution is dropped'));
      expect(parseChatRecord(record({ kind: 'acp', hostId: 'dev_studio', agentId: 'codex' }))?.activeExecution).toEqual(
        {
          kind: 'acp',
          hostId: 'dev_studio',
          agentId: 'codex',
        },
      );
      expect(parseChatRecord(record({ kind: 'tau', model: 'm', placement: 'browser-host' }))?.activeExecution).toEqual({
        kind: 'tau',
        model: 'm',
        placement: 'browser-host',
      });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
  /* Tau's own execution names its host optionally: only the host that does not parse leaves it, and the chat keeps its
   * model and effort. */
  it.each([
    { label: 'empty', hostId: '' },
    { label: 'too long', hostId: 'h'.repeat(257) },
  ])('drops and reports only the host of a Tau execution whose host does not parse ($label)', ({ hostId }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const text = JSON.stringify({
        id: 'chat_one',
        resourceId: chat.resourceId,
        name: 'Bracket',
        createdAt: 1,
        updatedAt: 2,
        activeExecution: { kind: 'tau', model: 'm', effort: 'high', hostId },
      });
      expect(parseChatRecord(text)).toEqual({
        id: 'chat_one',
        resourceId: chat.resourceId,
        name: 'Bracket',
        createdAt: 1,
        updatedAt: 2,
        activeExecution: { kind: 'tau', model: 'm', effort: 'high' },
      });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('the host is dropped'));
    } finally {
      warn.mockRestore();
    }
  });
  it('round-trips a chat through its file bytes', () => {
    const parsed = parseChatRecord(serializeChatRecord(chat));
    expect(parsed).toEqual({
      id: 'chat_one',
      resourceId: 'proj_abcdefghijklmnopqrstu',
      name: 'Bracket',
      createdAt: 1,
      updatedAt: 2,
      recencyAt: 2,
    });
  });

  /* P26/D25: the transcript is the log's, and a copy in the record would be a
   * second history of the same turns — over the one path two devices both
   * claim, where the loser's copy overwrites the winner's. */
  it('never writes the derived transcript', () => {
    expect(serializeChatRecord(chat)).not.toContain('messages');
  });

  it('keeps a pending startup command message while omitting the transcript', () => {
    const message: MyUIMessage = {
      id: 'msg_pending',
      role: 'user',
      parts: [
        { type: 'file', url: 'attachments/image.png', mediaType: 'image/png' },
        { type: 'text', text: 'Build this' },
      ],
    };
    const seeded: Chat = {
      ...chat,
      messages: [message, { id: 'msg_other', role: 'assistant', parts: [{ type: 'text', text: 'not durable' }] }],
      startupRequest: {
        id: chatStartupRequestIdSchema.parse(examplePrefixedId(idPrefix.chatStartupRequest, 'pending')),
        kind: 'regenerate-tail',
        messageId: messageIdSchema.parse(message.id),
        message,
        source: 'homepage-initial-message',
        createdAt: 3,
      },
    };

    const bytes = serializeChatRecord(seeded);
    expect(bytes).not.toContain('msg_other');
    expect(parseChatRecord(bytes)).toEqual({
      ...chat,
      messages: undefined,
      startupRequest: seeded.startupRequest,
    });
  });

  it('accepts an older startup request without a message', () => {
    const parsed = parseChatRecord(
      serializeChatRecord({
        ...chat,
        startupRequest: {
          id: chatStartupRequestIdSchema.parse(examplePrefixedId(idPrefix.chatStartupRequest, 'old')),
          kind: 'regenerate-tail',
          messageId: messageIdSchema.parse('msg_old'),
          source: 'homepage-initial-message',
          createdAt: 3,
        },
      }),
    );
    expect(parsed?.startupRequest?.message).toBeUndefined();
  });

  /* R5: a pre-R5 record may hold a mode the composer copied from a session; it is dropped once, and a record this build
   * writes is marked, so a later pick survives every read. */
  describe('external-agent mode provenance', () => {
    const claude: AcpAgentExecution = {
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'claude',
      model: 'fable[1m]',
      config: { mode: 'default', effort: 'high' },
    };

    it('should drop the mode of an unmarked record once, keeping every other choice', () => {
      const legacy = JSON.stringify({ ...chat, messages: undefined, activeExecution: claude });
      expect(parseChatRecord(legacy)?.activeExecution).toEqual({ ...claude, config: { effort: 'high' } });
    });

    it('should drop the configuration of an unmarked record when the mode was all it held', () => {
      const legacy = JSON.stringify({
        ...chat,
        messages: undefined,
        activeExecution: { ...claude, config: { mode: 'auto' } },
      });
      const { config: _config, ...bare } = claude;
      expect(parseChatRecord(legacy)?.activeExecution).toEqual(bare);
    });

    it('should mark what it writes and keep the mode of a marked record', () => {
      const bytes = serializeChatRecord({ ...chat, activeExecution: claude });
      expect(JSON.parse(bytes)).toMatchObject({ executionPicks: true });
      const parsed = parseChatRecord(bytes);
      expect(parsed?.activeExecution).toEqual(claude);
      expect(parsed).not.toHaveProperty('executionPicks');
    });

    it('should not mark a record without an external-agent execution', () => {
      expect(serializeChatRecord(chat)).not.toContain('executionPicks');
      expect(serializeChatRecord({ ...chat, activeExecution: { kind: 'tau', model: 'm' } })).not.toContain(
        'executionPicks',
      );
    });
  });

  it('drops keys whose value is undefined rather than writing them', () => {
    expect(serializeChatRecord({ ...chat, activeKernel: undefined })).not.toContain('activeKernel');
  });

  /* D14: an older reader reads a newer writer's record, and saving it back does
   * not delete what it did not understand. */
  it('carries a field it does not know through the round trip', () => {
    const forward = JSON.stringify({ ...chat, futureField: { kept: true } });
    const parsed = parseChatRecord(forward);
    expect(parsed).toMatchObject({ futureField: { kept: true } });
    expect(serializeChatRecord(parsed!)).toContain('futureField');
  });

  /* W8: `draft`, `messageEdits` and `hasUnreadTurn` left `Chat` for the
   * device's composer records, but a record written before that — on disk here
   * or fetched from another device — still carries them. Reading it must not
   * fail, and neither the read nor the next save may carry them on. */
  it('reads a pre-W8 record and drops its composer keys on read and write', () => {
    const legacy = JSON.stringify({
      id: 'chat_one',
      resourceId: 'proj_abcdefghijklmnopqrstu',
      name: 'Bracket',
      createdAt: 1,
      updatedAt: 2,
      draft: { id: 'draft', role: 'user', parts: [{ type: 'text', text: 'half a thought' }] },
      messageEdits: Object.fromEntries([['msg_1', { id: 'edit_1', role: 'user', parts: [] }]]),
      hasUnreadTurn: true,
    });
    const parsed = parseChatRecord(legacy);
    expect(parsed).toEqual({
      id: 'chat_one',
      resourceId: 'proj_abcdefghijklmnopqrstu',
      name: 'Bracket',
      createdAt: 1,
      updatedAt: 2,
    });
    const bytes = serializeChatRecord(JSON.parse(legacy) as Chat);
    for (const field of ['draft', 'messageEdits', 'hasUnreadTurn']) {
      expect(bytes).not.toContain(field);
    }
  });

  it('reports bytes that are not a chat record rather than throwing', () => {
    expect(parseChatRecord('not json')).toBeUndefined();
    expect(parseChatRecord('{"id":"chat_one"}')).toBeUndefined();
    expect(chatRecordSchema.safeParse({ ...chat, createdAt: -1 }).success).toBe(false);
  });

  /* A record is written back whole on every save, by this device and by others, so an id its kind refuses is kept as it
   * was written: parsed, saved and parsed again it is the same text. */
  it.each([
    { label: 'a chat id with characters a chat id refuses', field: 'id', value: 'my chat@1' },
    { label: 'a chat id with a letter outside ASCII', field: 'id', value: 'café' },
    { label: 'a project id of an earlier format', field: 'resourceId', value: 'proj_one' },
    { label: 'a resource that is no project', field: 'resourceId', value: 'build/7' },
    { label: 'a checkout id of an earlier format', field: 'checkoutId', value: 'checkout one' },
  ])('keeps $label through a read and a save', ({ field, value }) => {
    const stored = JSON.stringify({ ...chat, messages: undefined, [field]: value });
    const parsed = parseChatRecord(stored);
    expect(parsed).toMatchObject({ [field]: value });
    const saved = serializeChatRecord({ ...parsed!, messages: [] });
    expect(JSON.parse(saved)).toMatchObject({ [field]: value });
    expect(parseChatRecord(saved)).toEqual(parsed);
  });

  it('ends the file with a newline so a diff reads as one record', () => {
    expect(serializeChatRecord(chat).endsWith('}\n')).toBe(true);
  });
});
