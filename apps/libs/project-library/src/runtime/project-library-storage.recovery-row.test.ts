/**
 * A journal row's recovery projection names the route it holds back (project identity W7): route access matches a row
 * to a question by that route, so a minted copy (`wc_…`), whose key is not the project id it holds, is held back while
 * its own row recovers, and a migrated copy's route is its project id's key.
 */
import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { quarantinedLocatorsOf, recoveryRowOf } from '#runtime/project-library-storage.js';
import type { PendingProjectOperation } from '#types/pending-project-operation.types.js';
import { journaledProjectIdSchema, journaledOperationIdSchema } from '#types/journal-ids.js';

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
  operationId: journaledOperationIdSchema.parse('o2'),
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

  it('should keep a delete whose project id does not parse listable, naming no project and holding no route', () => {
    const legacy: PendingProjectOperation = {
      operationId: journaledOperationIdSchema.parse('o3'),
      kind: 'permanent-delete',
      projectId: journaledProjectIdSchema.parse('legacy-id'),
      storage: { backend: 'indexeddb', providerBasePath: '/projects/legacy' },
    };

    const row = recoveryRowOf(legacy);

    expect(row).toEqual({
      operationId: 'o3',
      kind: 'permanent-delete',
      storage: { backend: 'indexeddb', providerBasePath: '/projects/legacy' },
    });
  });

  it('should hold no route for a delete whose route id is corrupt, beside its project id', () => {
    const row = recoveryRowOf({
      operationId: journaledOperationIdSchema.parse('o4'),
      kind: 'permanent-delete',
      projectId,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored data: a route id the journal holds corrupt.
      routeId: 'wc_short' as typeof minted,
      storage: { backend: 'indexeddb', providerBasePath: '/projects/a' },
    });

    expect(row).toEqual(expect.objectContaining({ operationId: 'o4', projectId }));
    expect(row.routeId).toBeUndefined();
  });

  it("should hold no route for a create whose project id could not be normalized to its library row's key", () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stored data: a legacy row the store left as stored.
    const row = recoveryRowOf(create(undefined as unknown as typeof minted));

    expect(row).toEqual(expect.objectContaining({ operationId: 'o1', projectId }));
    expect(row.routeId).toBeUndefined();
  });

  it('should still claim the directory of a row that names no project', () => {
    const legacy = recoveryRowOf({
      operationId: journaledOperationIdSchema.parse('o5'),
      kind: 'permanent-delete',
      projectId: journaledProjectIdSchema.parse('legacy-id'),
      storage: { backend: 'indexeddb', providerBasePath: '/projects/legacy' },
    });

    const claimed = quarantinedLocatorsOf([{ ...legacy, status: 'recovering' }]);

    expect([...claimed]).toEqual([[expect.stringContaining('/projects/legacy'), undefined]]);
  });
});
