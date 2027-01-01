import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { RecentCallers } from '#api/git/recent-callers.js';

const owner = testUserId('user_owner');
const other = testUserId('user_other');

describe('RecentCallers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('recalls a caller by the whole credential only, for ten minutes', () => {
    const callers = new RecentCallers();
    callers.remember({ authorization: 'Bearer one' }, owner);
    callers.remember({ cookie: 'Bearer one' }, other);

    expect(callers.recall({ authorization: 'Bearer one' })).toBe(owner);
    expect(callers.recall({ cookie: 'Bearer one' })).toBe(other);
    expect(callers.recall({ authorization: 'Bearer one', cookie: 'x' })).toBeUndefined();
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    expect(callers.recall({ authorization: 'Bearer one' })).toBeUndefined();
  });

  it('keeps nobody for a request without a credential, or once told to forget', () => {
    const callers = new RecentCallers();
    callers.remember({}, owner);
    callers.remember({ authorization: 'Bearer one' }, owner);
    callers.forget({ authorization: 'Bearer one' });

    expect(callers.recall({})).toBeUndefined();
    expect(callers.recall({ authorization: 'Bearer one' })).toBeUndefined();
  });
});
