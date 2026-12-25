import { describe, expect, it } from 'vitest';
import { browserIdentityOf } from '#components/runtime-telemetry-identity.js';
import { exampleId } from '@taucad/ids/testing';
import { userIdSchema } from '@taucad/project-core/user-id';

describe('browserIdentityOf', () => {
  it('should pin a session on the account id', () => {
    expect(
      browserIdentityOf({ accountId: exampleId(userIdSchema, 'account-1'), isPending: false, isError: false }),
    ).toEqual({
      kind: 'signed-in',
      accountId: 'account-1',
    });
  });

  it('should hold a pending or failed session as unresolved, never signed-out', () => {
    expect(browserIdentityOf({ accountId: undefined, isPending: true, isError: false })).toEqual({
      kind: 'unresolved',
    });
    expect(browserIdentityOf({ accountId: undefined, isPending: false, isError: true })).toEqual({
      kind: 'unresolved',
    });
  });

  it('should answer signed-out only when the session settled empty', () => {
    expect(browserIdentityOf({ accountId: undefined, isPending: false, isError: false })).toEqual({
      kind: 'signed-out',
    });
  });
});
