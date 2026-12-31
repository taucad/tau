/*
 * `specs/account-artifacts/AccountArtifacts.tla` models how the artifacts of all projects of an account are put
 * together. The code its actions describe is reviewed under `AccountArtifacts/reviews/`, so a change to that code
 * forces a look at the model.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { describe, expect, it } from 'vitest';

const specs = path.resolve(import.meta.dirname, '../../../specs/account-artifacts');

/** The hash of `listAll`, up to the comment of the next method. */
const listAllHash = (): string => {
  const text = readFileSync(path.join(import.meta.dirname, 'artifacts.service.ts'), 'utf8');
  const from = text.indexOf('  public async listAll(');
  const to = text.indexOf('  /**', from);
  if (from === -1 || to === -1) {
    throw new Error('artifacts.service.ts no longer has listAll; update the drift test');
  }
  return createHash('sha256').update(text.slice(from, to)).digest('hex');
};

describe('AccountArtifacts.tla drift', () => {
  it('should match the committed drift manifest', () => {
    expect(
      driftManifestProblems(path.join(specs, 'AccountArtifacts/drift.json'), {
        alphabet: [],
        tables: {},
        reviewed: { 'apps/api/app/api/git/artifacts.service.ts#listAll': listAllHash() },
        specs: hashFiles(specs, ['AccountArtifacts.tla']),
      }),
    ).toEqual([]);
  });
});
