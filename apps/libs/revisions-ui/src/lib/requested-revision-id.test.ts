import { describe, expect, it } from 'vitest';
import { requestedRevisionId } from '#lib/requested-revision-id.js';

describe('requestedRevisionId', () => {
  it('should read a revision id as it was asked with', () => {
    expect(requestedRevisionId('0a1b2c', 'revisionId')).toBe('0a1b2c');
  });

  it.each(['', '-0a1b2c', 'a b'])('should refuse %j with the code the request frame carries back', (value) => {
    expect(() => requestedRevisionId(value, 'from')).toThrow(
      expect.objectContaining({
        code: 'INVALID_REVISION_REQUEST',
        message: 'Revision request from is not a revision id.',
      }),
    );
  });
});
