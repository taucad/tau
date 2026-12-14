import { describe, expect, it } from 'vitest';

import { generateRunId } from '@taucad/agent-host/wire';

import { asRunId } from '#commands/agent.js';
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
