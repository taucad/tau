/**
 * A journaled permanent delete's two keys are read back from the journal, which is stored data: the route id is parsed
 * with its project id (`workingCopyKeysSchema`), not trusted for its brand (project identity W2, review MINOR 4).
 */
import { describe, expect, it } from 'vitest';
import { permanentDeleteRouteKeys } from '#types/pending-project-operation.types.js';
import type { PendingPermanentDeleteProjectOperation } from '#types/pending-project-operation.types.js';

const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';
/* A stored row as the journal hands it back: its route id is whatever was written, typed by the reader. */
const stored = (routeId?: string): Pick<PendingPermanentDeleteProjectOperation, 'projectId' | 'routeId'> => {
  const row: Readonly<{ projectId: string; routeId?: string }> = {
    projectId,
    ...(routeId === undefined ? {} : { routeId }),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored data, typed by the reader, as the journal's is.
  return row as Pick<PendingPermanentDeleteProjectOperation, 'projectId' | 'routeId'>;
};

describe('permanentDeleteRouteKeys', () => {
  it('should read a row journaled before route ids as its project id migrated key', () => {
    expect(permanentDeleteRouteKeys(stored())).toEqual({ routeId: projectId, projectId });
  });

  it('should keep a minted route id and the row own project id', () => {
    expect(permanentDeleteRouteKeys(stored('wc_minted000000000000000'))).toEqual({
      routeId: 'wc_minted000000000000000',
      projectId,
    });
  });

  it.each(['proj_bbbbbbbbbbbbbbbbbbbbb', 'wc_short', 'not-a-key'])(
    'should refuse a stored route id that is neither a minted key nor the row own project id: %s',
    (routeId) => {
      expect(() => permanentDeleteRouteKeys(stored(routeId))).toThrow();
    },
  );
});
