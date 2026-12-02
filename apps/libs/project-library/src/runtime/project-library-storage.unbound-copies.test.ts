/**
 * Project identity blueprint W2, I1: the authority reports every copy of a shared id `valid`. The library tells the
 * copies no route binds apart against its own route rows, so the conflict card reads the same facts it read when the
 * authority marked them, until the working-copies store registers each copy as a row of its own (W7, W8).
 */
import { describe, expect, it } from 'vitest';
import { projectIdSchema, projectToManifest } from '@taucad/types';
import type { ProjectDiscoveryEntry, ProjectLocator } from '@taucad/filesystem';
import { markUnboundCopies } from '#runtime/project-library-storage.js';

const shared = projectIdSchema.parse('proj_s00000000000000000000');
const single = projectIdSchema.parse('proj_o00000000000000000000');
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });
const locatorAt = (relativeDirectory: string): ProjectLocator => ({
  backend: 'opfs',
  storageRootKey: 'opfs',
  relativeDirectory,
});
const valid = (projectId: typeof shared, relativeDirectory: string): ProjectDiscoveryEntry => ({
  status: 'valid',
  projectId,
  manifest,
  locator: locatorAt(relativeDirectory),
});
const entries: readonly ProjectDiscoveryEntry[] = [
  valid(shared, 'bound'),
  valid(shared, 'copy'),
  valid(single, 'single'),
  { status: 'invalid', locator: locatorAt('broken'), issue: { code: 'manifest-missing' } },
];
const statuses = (marked: ReturnType<typeof markUnboundCopies>): string[][] =>
  marked.map((entry) => [entry.locator.relativeDirectory, entry.status]);

describe('markUnboundCopies', () => {
  it('should mark the copy of a shared id no route binds, and keep the bound copy and a single id valid', () => {
    const marked = markUnboundCopies(entries, (entry) => entry.locator.relativeDirectory === 'bound');

    expect(statuses(marked)).toEqual([
      ['bound', 'valid'],
      ['copy', 'duplicate-id'],
      ['single', 'valid'],
      ['broken', 'invalid'],
    ]);
  });

  it('should mark every copy of a shared id when no route binds one, as the authority did before', () => {
    expect(statuses(markUnboundCopies(entries, () => false))).toEqual([
      ['bound', 'duplicate-id'],
      ['copy', 'duplicate-id'],
      ['single', 'valid'],
      ['broken', 'invalid'],
    ]);
  });

  it('should keep the time a copy last changed, which tells the copies apart on the card', () => {
    const [bound, copy] = markUnboundCopies(
      entries.map((entry) => ({ ...entry, modifiedAt: 7 })),
      () => false,
    );

    expect(bound).toMatchObject({ status: 'duplicate-id', modifiedAt: 7 });
    expect(copy).toMatchObject({ status: 'duplicate-id', modifiedAt: 7 });
  });
});
