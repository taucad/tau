import { describe, expect, it } from 'vitest';

import { parseLeadershipFrame } from '#launchers/leadership/frames.js';
import { testChatId, testCommandId } from '#test/wire-ids.fixture.js';
import { agentWorkerIdSchema } from '#wire/ids.js';

const chatId = testChatId('chat-1');
const self = { chatId, sender: agentWorkerIdSchema.parse('tab-a/host-1'), wire: 4, build: 'build-a' };
/** A command of another tab whose payload this build cannot read, or whose build is another one. */
const command = (build: string, body: Record<string, unknown>): unknown => ({
  chatId,
  sender: 'an older tab, named in its own way',
  wire: self.wire,
  build,
  epoch: 3,
  kind: 'cmd',
  body,
});

/* A tab of another build is always answered (I15, I32), so an id it sent in an older shape never drops its frame. */
describe('a command another tab sent', () => {
  it("should keep another build's command key as that build wrote it", () => {
    const body = { corr: 'c-1', type: 'cancel', commandId: 'req_0123456789abcdefABCDE', payload: {} };

    expect(parseLeadershipFrame(command('build-b', body), self)).toStrictEqual({
      kind: 'cmd',
      sender: 'an older tab, named in its own way',
      epoch: 3,
      corr: 'c-1',
      key: 'req_0123456789abcdefABCDE',
      foreign: true,
    });
  });

  it.each([
    ['is empty', ''],
    ['is not text', 7],
  ])('should answer by its return address alone when its key %s', (_case, commandId) => {
    const body = { corr: 'c-1', type: 'cancel', commandId, payload: {} };

    expect(parseLeadershipFrame(command('build-b', body), self)).toStrictEqual({
      kind: 'cmd',
      sender: 'an older tab, named in its own way',
      epoch: 3,
      corr: 'c-1',
      foreign: true,
    });
  });

  it('should name an unreadable command of this build by its key only when the key is a command id', () => {
    const commandId = testCommandId('cmd-1');
    const unreadable = { kind: 'unreadable', sender: 'an older tab, named in its own way', epoch: 3, corr: 'c-1' };

    expect(
      parseLeadershipFrame(command(self.build, { corr: 'c-1', type: 'no-such-verb', commandId }), self),
    ).toStrictEqual({
      ...unreadable,
      commandId,
    });
    expect(
      parseLeadershipFrame(command(self.build, { corr: 'c-1', type: 'no-such-verb', commandId: 'req_old' }), self),
    ).toStrictEqual(unreadable);
  });
});
