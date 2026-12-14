import { describe, expect, it } from 'vitest';

import { generateRunId } from '@taucad/agent-host/wire';

import { asChatId, asRunId } from '#commands/agent/client.js';
import { exitCodes } from '#output.js';

describe('asRunId', () => {
  it('should take a run id as the host minted it', () => {
    const runId = generateRunId();

    expect(asRunId(runId)).toBe(runId);
  });

  it.each(['req_V1StGXR8Z5jdHi6BmyTzz', '3b241101-e2bb-4255-8caf-4136c566a962', 'run-1'])(
    'should refuse %s as a usage error, before any host is asked',
    (value) => {
      expect(() => asRunId(value)).toThrow(expect.objectContaining({ code: 'RUN_ID_INVALID', exit: exitCodes.usage }));
    },
  );
});

describe('asChatId', () => {
  it.each(['chat-1', 'chat_V1StGXR8Z5jdHi6BmyTzz', '3b241101-e2bb-4255-8caf-4136c566a962'])(
    'should take %s, a chat id a client chose or a page minted',
    (value) => {
      expect(asChatId(value)).toBe(value);
    },
  );

  it.each(['my chat', '../escape', '', 'c'.repeat(129)])(
    'should refuse %j as a usage error, before any host is asked',
    (value) => {
      expect(() => asChatId(value)).toThrow(
        expect.objectContaining({ code: 'CHAT_ID_INVALID', exit: exitCodes.usage }),
      );
    },
  );
});
