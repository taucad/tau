/*
 * `specs/github-signing-keys/GithubSigningKeys.tla` models a device's key on its way to GitHub while the device is
 * removed. The code its actions describe is reviewed, so a change to that code forces a look at the model.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { describe, expect, it } from 'vitest';

const specs = path.resolve(import.meta.dirname, '../../../specs/github-signing-keys');
const root = path.resolve(import.meta.dirname, '../../../../..');

/** The hash of a file from a declaration to its end. */
const hashFrom = (file: string, declaration: string): string => {
  const text = readFileSync(path.join(root, file), 'utf8');
  const from = text.indexOf(declaration);
  if (from === -1) {
    throw new Error(`${file} no longer has ${declaration}; update the drift test`);
  }
  return createHash('sha256').update(text.slice(from)).digest('hex');
};

describe('GithubSigningKeys.tla drift', () => {
  it('should match the committed drift manifest', () => {
    const keys = 'apps/api/app/api/github/github-signing-keys.service.ts';
    const devices = 'apps/api/app/api/signing-devices/signing-devices.service.ts';
    expect(
      driftManifestProblems(path.join(specs, 'GithubSigningKeys/drift.json'), {
        alphabet: [],
        tables: {},
        reviewed: {
          // Check, Ask, Added, Write, Look, Undo, then Read, Erase, Sweep and Drop.
          [`${keys}#GithubSigningKeysService`]: hashFrom(keys, 'export class GithubSigningKeysService'),
          // Mark.
          [`${devices}#remove`]: hashFrom(devices, 'public async remove('),
        },
        specs: hashFiles(specs, ['GithubSigningKeys.tla']),
      }),
    ).toEqual([]);
  });
});
