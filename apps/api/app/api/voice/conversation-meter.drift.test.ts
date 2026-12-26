/*
 * `specs/voice-minutes/VoiceMinutes.tla` models how a spoken conversation is paid from Tau credit. The code its
 * actions describe is reviewed under `VoiceMinutes/reviews/`, so a change to that code forces a look at the model.
 * `voice-minutes.foundation.test.ts` in `@taucad/api-billing` runs the holds and receipts against PostgreSQL.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { describe, expect, it } from 'vitest';

const specs = path.resolve(import.meta.dirname, '../../../specs/voice-minutes');
const root = path.resolve(import.meta.dirname, '../../../../..');

/** The hash of a class from its declaration to the end of the file. */
const classHash = (file: string, declaration: string): string => {
  const text = readFileSync(path.join(root, file), 'utf8');
  const from = text.indexOf(declaration);
  if (from === -1) {
    throw new Error(`${file} no longer has ${declaration}; update the drift test`);
  }
  return createHash('sha256').update(text.slice(from)).digest('hex');
};

describe('VoiceMinutes.tla drift', () => {
  it('should match the committed drift manifest', () => {
    const meter = 'apps/api/app/api/voice/conversation-meter.ts';
    const ledger = 'apps/libs/api-billing/src/voice-minutes.service.ts';
    expect(
      driftManifestProblems(path.join(specs, 'VoiceMinutes/drift.json'), {
        alphabet: [],
        tables: {},
        reviewed: {
          // Ask, Enter, End, and which blocks are settled.
          [`${meter}#ConversationMeter`]: classHash(meter, 'export class ConversationMeter'),
          // Admit, Record, Settle.
          [`${ledger}#VoiceMinutesService`]: classHash(ledger, 'export class VoiceMinutesService'),
        },
        specs: hashFiles(specs, ['VoiceMinutes.tla']),
      }),
    ).toEqual([]);
  });
});
