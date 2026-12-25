import { describe, expect, it, vi } from 'vitest';

import { createCommandOwner } from '#channel/command-owner.js';
import { emptyChatLedger } from '#log/chat-ledger.js';
import type { ChatLedger } from '#log/chat-ledger.js';
import type { HostCommand } from '#wire/commands.schema.js';
import { testChatId, testCommandId, testRunId } from '#test/wire-ids.fixture.js';
import type { CommandId } from '#wire/ids.js';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

const steer = (commandId: CommandId): HostCommand => ({
  type: 'steer',
  commandId,
  payload: { chatId: testChatId('c'), runId: testRunId('r'), message: 'thicker' },
});

const cancel = (commandId: CommandId): HostCommand => ({
  type: 'cancel',
  commandId,
  payload: { chatId: testChatId('c'), runId: testRunId('r') },
});

describe('createCommandOwner (SC-R4, SC-R7–SC-R9)', () => {
  it('should run a re-sent steer once, and answer the re-send as the original (L2b HD-13)', async () => {
    const effect = vi.fn(async () => ({ delivery: 'queued' }));
    const execute = createCommandOwner({ ledger: async () => emptyChatLedger, effect });

    const first = await execute(steer(testCommandId('k1')));
    const again = await execute(steer(testCommandId('k1')));

    expect(effect).toHaveBeenCalledTimes(1);
    expect(again).toEqual(first);
    expect(first).toMatchObject({ status: 'applied', effect: 'not-applied', details: { delivery: 'queued' } });
  });

  it('should answer from the applied set before deciding', async () => {
    const ledger: ChatLedger = {
      ...emptyChatLedger,
      maxEpoch: 3,
      applied: { [testCommandId('k1')]: { cursor: 7, runId: testRunId('r') } },
    };
    const effect = vi.fn(async () => undefined);
    const execute = createCommandOwner({ ledger: async () => ledger, effect });

    await expect(execute(cancel(testCommandId('k1')))).resolves.toEqual({
      commandId: testCommandId('k1'),
      generation: 3,
      status: 'replayed',
      effect: 'durable',
      cursor: 7,
    });
    expect(effect).not.toHaveBeenCalled();
  });

  it('should give a duplicate in flight the original answer, marked replayed (SC-R8)', async () => {
    let ledger: ChatLedger = emptyChatLedger;
    const gate = Promise.withResolvers<void>();
    const effect = vi.fn(async () => {
      await gate.promise;
      ledger = { ...ledger, applied: { [testCommandId('k1')]: { cursor: 0 } } };
      return undefined;
    });
    const execute = createCommandOwner({ ledger: async () => ledger, effect });

    const original = execute(cancel(testCommandId('k1')));
    const duplicate = execute(cancel(testCommandId('k1')));
    gate.resolve();

    await expect(original).resolves.toMatchObject({ status: 'applied', effect: 'durable', cursor: 0 });
    await expect(duplicate).resolves.toMatchObject({ status: 'replayed', effect: 'durable', cursor: 0 });
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('should refuse an unreadable payload without running it (SC-R4)', async () => {
    const effect = vi.fn(async () => undefined);
    const execute = createCommandOwner({ ledger: async () => emptyChatLedger, effect });

    const answer = await execute({
      type: 'cancel',
      commandId: testCommandId('k1'),
      payload: { chatId: 'c' },
    } as unknown as HostCommand);

    expect(answer).toMatchObject({ status: 'refused', effect: 'not-applied', code: 'COMMAND_UNREADABLE' });
    expect(effect).not.toHaveBeenCalled();
  });

  it('should answer a coded refusal as data, and a possibly-landed write as effect unknown', async () => {
    const refusing = createCommandOwner({
      ledger: async () => emptyChatLedger,
      effect: async () => {
        throw Object.assign(new Error('busy'), { code: 'CHAT_RUN_LIVE', details: { state: 'running' } });
      },
    });
    await expect(refusing(cancel(testCommandId('k1')))).resolves.toMatchObject({
      status: 'refused',
      effect: 'not-applied',
      code: 'CHAT_RUN_LIVE',
      details: { state: 'running' },
    });

    const shortWrite = createCommandOwner({
      ledger: async () => emptyChatLedger,
      effect: async () => {
        throw Object.assign(new Error('short'), { code: 'STORAGE_SHORT_WRITE' });
      },
    });
    await expect(shortWrite(cancel(testCommandId('k2')))).resolves.toMatchObject({
      status: 'refused',
      effect: 'unknown',
    });
  });

  it('should refuse a resume of a run that is not current, and a model change it cannot make', async () => {
    const ledger: ChatLedger = { ...emptyChatLedger, currentRunId: testRunId('r2') };
    const execute = createCommandOwner({ ledger: async () => ledger, effect: async () => undefined });

    await expect(
      execute({
        type: 'resume',
        commandId: testCommandId('k1'),
        payload: { chatId: testChatId('c'), runId: testRunId('r1') },
      }),
    ).resolves.toMatchObject({ status: 'refused', code: 'RESUME_UNAVAILABLE' });
    await expect(
      execute({
        type: 'resume',
        commandId: testCommandId('k2'),
        payload: {
          chatId: testChatId('c'),
          runId: testRunId('r2'),
          selection: { id: modelRouteIdSchema.parse('m'), providerKind: 'anthropic', contextWindow: 1 },
        },
      }),
    ).resolves.toMatchObject({ status: 'refused', code: 'COMMAND_UNSUPPORTED' });
  });

  it('should rethrow an uncoded failure as a defect', async () => {
    const execute = createCommandOwner({
      ledger: async () => emptyChatLedger,
      effect: async () => {
        throw new Error('bug');
      },
    });
    await expect(execute(cancel(testCommandId('k1')))).rejects.toThrow('bug');
  });
});
