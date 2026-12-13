/**
 * A journal row's recovery projection names the route it holds back (project identity W7): route access matches a row
 * to a question by that route, so a minted copy (`wc_…`), whose key is not the project id it holds, is held back while
 * its own row recovers, and a migrated copy's route is its project id's key.
 */
import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { recoveryRowOf } from '#runtime/project-library-storage.js';
import type { PendingProjectOperation } from '#types/pending-project-operation.types.js';

const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'a'));
const minted = workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, 'a'));

/* Only the fields the projection reads: the journal's operation carries its files, chats and editor state besides. */
const create = (workingCopyId: typeof minted): PendingProjectOperation =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a partial row: the projection reads none of the rest.
  ({
    operationId: 'o1',
    kind: 'create',
    projectId,
    backend: 'indexeddb',
    providerBasePath: '/projects/a',
    library: { workingCopyId, projectId, lastActivityAt: 0 },
  }) as unknown as PendingProjectOperation;

const remove = (routeId?: typeof minted): PendingProjectOperation => ({
  operationId: 'o2',
  kind: 'permanent-delete',
  projectId,
  ...(routeId === undefined ? {} : { routeId }),
  storage: { backend: 'indexeddb', providerBasePath: '/projects/a' },
});

describe('recoveryRowOf', () => {
  it("should name a minted copy's create by the copy's own key, beside its project id", () => {
    expect(recoveryRowOf(create(minted))).toEqual(
      expect.objectContaining({ operationId: 'o1', routeId: minted, projectId }),
    );
  });

  it("should name a minted copy's delete by the route it journaled", () => {
    expect(recoveryRowOf(remove(minted))).toEqual(
      expect.objectContaining({ operationId: 'o2', routeId: minted, projectId }),
    );
  });

  it("should name a delete journaled before route ids by its project id's migrated key", () => {
    expect(recoveryRowOf(remove())).toEqual(
      expect.objectContaining({ routeId: migratedWorkingCopyId(projectId), projectId }),
    );
  });
});
