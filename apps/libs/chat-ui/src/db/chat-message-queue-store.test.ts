import { describe, expect, it, vi } from 'vitest';
import { createChatMessageQueueStore, chatMessageQueuePath } from '#db/chat-message-queue-store.js';
import type { QueuedChatMessage } from '#db/chat-message-queue-store.js';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import {
  chatIdSchema,
  generateCommandId,
  messageIdSchema,
  runIdSchema,
  startCommandIdOf,
  storedRunIdSchema,
} from '@taucad/agent-host/wire';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';

const copyExample = exampleId(workingCopyIdSchema, 'project');

const runIdOf = (id: string) => runIdSchema.parse(examplePrefixedId(idPrefix.run, id.replaceAll('-', '')));
const item = (id: string): QueuedChatMessage => ({
  id: messageIdSchema.parse(id),
  requestId: runIdOf(id),
  message: { id, role: 'user', parts: [{ type: 'text', text: id }] },
});
const fixture = () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const client = {
    readFile: async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return bytes;
    },
    writeFile: vi.fn(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      files.set(path, bytes);
    }),
    unlink: async (path: string) => {
      files.delete(path);
    },
  };
  const mutex = new KeyedMutex<string>();
  const lock = mutex.run.bind(mutex);
  const path = chatMessageQueuePath(copyExample, chatIdSchema.parse('chat'));
  return { files, client, path, open: () => createChatMessageQueueStore(client, path, lock) };
};
describe('durable chat message queue', () => {
  it('should report invalid saved attachments as a recovery error and preserve the bytes', async () => {
    const f = fixture();
    const invalid = item('one');
    invalid.message.parts.push({ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA==' });
    await expect(f.open().enqueue(invalid)).rejects.toThrow('Save attachments before queueing this message.');
    const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, items: [invalid] }));
    f.files.set(f.path, bytes);
    await expect(f.open().read()).rejects.toThrow(
      'Queued messages could not be read. The saved file has been preserved.',
    );
    await expect(f.open().enqueue(item('two'))).rejects.toThrow('The saved file has been preserved.');
    expect(f.files.get(f.path)).toEqual(bytes);
    expect(f.client.writeFile).not.toHaveBeenCalled();
  });

  it('should set aside a send queued under a request id, rather than migrate it, and still take a new send (OQ-B5)', async () => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const requestId = examplePrefixedId(idPrefix.request, 'old');
    const legacy = {
      id: 'old',
      requestId,
      message: { id: 'old', role: 'user', parts: [{ type: 'text', text: 'old' }] },
      held: true,
      command: {
        type: 'start',
        commandId: requestId,
        payload: {
          chatId: 'chat',
          runId: requestId,
          trigger: 'submit',
          message: { id: 'old', role: 'user', content: 'old' },
        },
      },
    };
    f.files.set(f.path, new TextEncoder().encode(JSON.stringify({ version: 1, items: [legacy, item('one')] })));
    const saved = () => JSON.parse(new TextDecoder().decode(f.files.get(f.path))) as unknown;

    const before = await f.open().read();
    expect(before.items).toEqual([item('one')]);
    expect(before.setAsideCount).toBe(1);
    await expect(f.open().enqueue(item('two'))).resolves.toMatchObject({ items: [item('one'), item('two')] });
    expect(saved()).toEqual({ version: 1, items: [item('one'), item('two')], setAside: [legacy] });
    expect(warn).toHaveBeenCalledOnce();

    await f.open().change(messageIdSchema.parse('one'), () => undefined);
    expect(saved()).toEqual({ version: 1, items: [item('two')], setAside: [legacy] });
    expect(warn).toHaveBeenCalledOnce();
    await expect(f.open().read()).resolves.toEqual({ version: 1, items: [item('two')], setAsideCount: 1 });
    /* A record read back, count and all, writes no count. */
    await f.open().update((record) => ({ ...before, items: record.items }));
    expect(saved()).toEqual({ version: 1, items: [item('two')], setAside: [legacy] });
    warn.mockRestore();
  });

  it('should set aside a send whose delivery names its chat by an id no host accepts, and still read the others (OQ-B5)', async () => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const old = item('old');
    const unaddressed = {
      ...old,
      command: {
        type: 'start',
        commandId: startCommandIdOf(old.requestId),
        payload: {
          chatId: 'my chat',
          runId: old.requestId,
          trigger: 'submit',
          message: { id: old.id, role: 'user', content: 'old' },
        },
      },
    };
    f.files.set(f.path, new TextEncoder().encode(JSON.stringify({ version: 1, items: [unaddressed, item('one')] })));
    const saved = () => JSON.parse(new TextDecoder().decode(f.files.get(f.path))) as unknown;

    await expect(f.open().read()).resolves.toEqual({ version: 1, items: [item('one')], setAsideCount: 1 });
    await f.open().enqueue(item('two'));
    expect(saved()).toEqual({ version: 1, items: [item('one'), item('two')], setAside: [unaddressed] });
    warn.mockRestore();
  });

  const unaddressedAs = (chatId: unknown, extra: Readonly<Record<string, unknown>> = {}) => {
    const old = item('old');
    return {
      ...old,
      ...extra,
      command: {
        type: 'start',
        commandId: startCommandIdOf(old.requestId),
        payload: {
          chatId,
          runId: old.requestId,
          trigger: 'submit',
          message: { id: old.id, role: 'user', content: 'old' },
        },
      },
    };
  };

  const steerAs = (chatId: unknown) => ({
    type: 'cancel',
    commandId: generateCommandId(),
    payload: { chatId, runId: runIdOf('live'), supersede: true },
  });

  it.each([
    ['a steer (cancel) naming its chat by a refused id', { ...item('old'), steer: steerAs('my chat') }],
    ['a start naming its chat by an earlier id over 128 characters', unaddressedAs('c'.repeat(129))],
    ['a start and a steer both naming refused chat ids', { ...unaddressedAs('my chat'), steer: steerAs('my chat') }],
  ])('should set aside %s and still read the others (OQ-B5)', async (_case, unaddressed) => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    f.files.set(f.path, new TextEncoder().encode(JSON.stringify({ version: 1, items: [unaddressed, item('one')] })));
    const saved = () => JSON.parse(new TextDecoder().decode(f.files.get(f.path))) as unknown;

    await expect(f.open().read()).resolves.toEqual({ version: 1, items: [item('one')], setAsideCount: 1 });
    await f.open().enqueue(item('two'));
    expect(saved()).toEqual({ version: 1, items: [item('one'), item('two')], setAside: [unaddressed] });
    warn.mockRestore();
  });

  it.each([
    ['a chat id no earlier build wrote', unaddressedAs('a/b')],
    ['an empty chat id', unaddressedAs('')],
    ['a chat id that is not a string', unaddressedAs(7)],
    ['a refused chat id beside another fault', unaddressedAs('my chat', { priority: 'high' })],
  ])('should refuse and preserve the whole file for a send naming %s', async (_case, unreadable) => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, items: [unreadable, item('one')] }));
    f.files.set(f.path, bytes);

    await expect(f.open().read()).rejects.toThrow(
      'Queued messages could not be read. The saved file has been preserved.',
    );
    await expect(f.open().enqueue(item('two'))).rejects.toThrow('The saved file has been preserved.');
    expect(f.files.get(f.path)).toEqual(bytes);
    expect(f.client.writeFile).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('should refuse and preserve a file holding a send this version cannot read, rather than set a newer send aside', async () => {
    const f = fixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* A newer build's send: every field this build knows, valid, and one it does not. */
    const newer = { ...item('newer'), priority: 'high' };
    const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, items: [newer, item('one')] }));
    f.files.set(f.path, bytes);

    await expect(f.open().read()).rejects.toThrow(
      'Queued messages could not be read. The saved file has been preserved.',
    );
    await expect(f.open().enqueue(item('two'))).rejects.toThrow('The saved file has been preserved.');
    expect(f.files.get(f.path)).toEqual(bytes);
    expect(f.client.writeFile).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('should persist arbitrary moves without replacing identities or concurrent submissions', async () => {
    const f = fixture();
    const a = f.open();
    await a.enqueue(item('one'));
    await a.enqueue(item('two'));
    await f.open().enqueue(item('three'));
    await a.move(messageIdSchema.parse('one'), undefined);
    const reordered1 = await f.open().read();
    expect(reordered1.items).toEqual([item('two'), item('three'), item('one')]);
    f.client.writeFile.mockRejectedValueOnce(new Error('disk full'));
    await expect(a.move(messageIdSchema.parse('one'), messageIdSchema.parse('three'))).rejects.toThrow('disk full');
    const reordered2 = await f.open().read();
    expect(reordered2.items).toEqual([item('two'), item('three'), item('one')]);
    await a.move(messageIdSchema.parse('one'), messageIdSchema.parse('three'));
    await a.move(messageIdSchema.parse('one'), messageIdSchema.parse('three'));
    const reordered3 = await f.open().read();
    expect(reordered3.items).toEqual([item('two'), item('one'), item('three')]);
    await expect(a.move(messageIdSchema.parse('one'), messageIdSchema.parse('missing'))).rejects.toThrow('changed');
    const reordered4 = await f.open().read();
    expect(reordered4.items).toEqual([item('two'), item('one'), item('three')]);
  });
  it('should reject a stale reorder after another client prepares steering', async () => {
    const f = fixture();
    const a = f.open();
    await a.enqueue(item('one'));
    await f.open().enqueue({
      ...item('two'),
      steer: {
        type: 'cancel',
        commandId: generateCommandId(),
        payload: { chatId: chatIdSchema.parse('chat'), runId: runIdOf('active') },
      },
    });
    const before = await a.read();
    await expect(a.move(messageIdSchema.parse('one'), undefined)).rejects.toThrow('sending');
    expect(await f.open().read()).toEqual(before);
  });
  it('should preserve simultaneous submissions from independent clients across reopen', async () => {
    const f = fixture();
    const a = f.open();
    const b = f.open();
    await Promise.all([a.enqueue(item('one')), b.enqueue(item('two'))]);
    const saved1 = await f.open().read();
    expect(saved1.items).toEqual([item('one'), item('two')]);
    expect(f.path).toBe(`/.tau/composers/chats/${copyExample}/chat/queue.json`);
  });
  it('should preserve terminal authorization and original message identity across reopen', async () => {
    const f = fixture();
    const authorized = { ...item('after-stop'), afterTerminalRunId: storedRunIdSchema.parse('stopped-run') };
    await f.open().enqueue(authorized);
    const reopened = await f.open().read();
    expect(reopened.items).toEqual([authorized]);
    await f.open().enqueue({ ...authorized, afterTerminalRunId: storedRunIdSchema.parse('different-run') });
    const duplicate = await f.open().read();
    expect(duplicate.items).toEqual([authorized]);
  });
  it('should read and keep a queue whose runs and message an earlier build named by other text', async () => {
    const f = fixture();
    const message = { id: 'a message of 2025', role: 'user', parts: [{ type: 'text', text: 'Hello' }] };
    const stored = {
      version: 1,
      items: [{ id: message.id, requestId: runIdOf('older'), afterTerminalRunId: 'the stopped run', message }],
      afterRunId: 'r/1',
    };
    f.files.set(f.path, new TextEncoder().encode(JSON.stringify(stored)));

    await expect(f.open().read()).resolves.toEqual(stored);
    await f.open().enqueue(item('one'));
    await expect(f.open().read()).resolves.toEqual({ ...stored, items: [...stored.items, item('one')] });
  });
  it('should keep saved items when a write fails and allow retry', async () => {
    const f = fixture();
    const q = f.open();
    await q.enqueue(item('one'));
    f.client.writeFile.mockRejectedValueOnce(new Error('disk full'));
    await expect(q.enqueue(item('two'))).rejects.toThrow('disk full');
    const saved2 = await q.read();
    expect(saved2.items).toEqual([item('one')]);
    await q.enqueue(item('two'));
    const saved = await q.read();
    expect(saved.items.map((i) => i.id)).toEqual(['one', 'two']);
  });
  it('should preserve unreadable bytes instead of replacing them with an empty queue', async () => {
    const f = fixture();
    const bytes = new TextEncoder().encode('{broken');
    f.files.set(f.path, bytes);
    await expect(f.open().enqueue(item('one'))).rejects.toThrow();
    expect(f.files.get(f.path)).toEqual(bytes);
  });
  it('should prohibit editing or deleting a prepared delivery until matching acknowledgement', async () => {
    const f = fixture();
    const q = f.open();
    const one = item('one');
    const command = {
      type: 'start',
      commandId: startCommandIdOf(one.requestId),
      payload: {
        chatId: chatIdSchema.parse('chat'),
        runId: one.requestId,
        trigger: 'submit',
        message: { id: messageIdSchema.parse(one.id), role: 'user', content: 'one' },
      },
    } as const;
    await q.enqueue({ ...one, command });
    await expect(q.change(messageIdSchema.parse('one'), () => undefined)).rejects.toThrow('being sent');
    await expect(q.move(messageIdSchema.parse('one'), undefined)).rejects.toThrow('sending');
    await q.acknowledge(messageIdSchema.parse('one'), generateCommandId());
    const saved3 = await q.read();
    expect(saved3.items).toHaveLength(1);
    const reopened = await f.open().read();
    expect(reopened.items[0]?.command).toEqual(command);
    await q.acknowledge(
      messageIdSchema.parse('one'),
      startCommandIdOf(one.requestId),
      'host:loopback:http://127.0.0.1:50829',
    );
    const saved4 = await q.read();
    expect(saved4.items).toEqual([]);
    expect(saved4.afterPlacement).toBe('host:loopback:http://127.0.0.1:50829');
    const reopenedReceipt = await f.open().read();
    expect(reopenedReceipt.afterPlacement).toBe(saved4.afterPlacement);
  });
  /* HA-I4 (HA4): applied with nothing to do ends the item, once, by its key, with no receipt for the next item. */
  it('should end an item applied with nothing to do without a receipt, and only by its own key', async () => {
    const f = fixture();
    const q = f.open();
    const one = item('one');
    const command = {
      type: 'start',
      commandId: startCommandIdOf(one.requestId),
      payload: {
        chatId: chatIdSchema.parse('chat'),
        runId: one.requestId,
        trigger: 'submit',
        message: { id: messageIdSchema.parse(one.id), role: 'user', content: 'one' },
      },
    } as const;
    await q.enqueue({ ...one, command });
    await q.enqueue(item('two'));
    const kept = await q.end(messageIdSchema.parse('one'), generateCommandId());
    expect(kept.items.map((entry) => entry.id)).toEqual(['one', 'two']);
    const ended = await q.end(messageIdSchema.parse('one'), startCommandIdOf(one.requestId));
    expect(ended.items.map((entry) => entry.id)).toEqual(['two']);
    expect(ended.afterRunId).toBeUndefined();
    expect(ended.afterPlacement).toBeUndefined();
    expect(await q.end(messageIdSchema.parse('one'), startCommandIdOf(one.requestId))).toEqual(ended);
    const reopened = await f.open().read();
    expect(reopened.items.map((entry) => entry.id)).toEqual(['two']);
  });
  it('should make duplicate enqueue idempotent and preserve attachments in the saved message', async () => {
    const f = fixture();
    const q = f.open();
    const one = item('one');
    const image = {
      ...one,
      message: {
        ...one.message,
        parts: [
          ...one.message.parts,
          { type: 'file', mediaType: 'image/png', url: `attachments/${'a'.repeat(64)}.png` } as const,
        ],
      },
    };
    await q.enqueue(image);
    await q.enqueue(image);
    const saved5 = await f.open().read();
    expect(saved5.items).toEqual([image]);
  });
});
