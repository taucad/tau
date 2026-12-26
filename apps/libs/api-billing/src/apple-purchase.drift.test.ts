/*
 * `specs/apple-purchase/ApplePurchase.tla` models how an Apple purchase becomes credit. The code its Tau actions
 * describe is reviewed under `ApplePurchase/reviews/`, so a change to that rule forces a look at the model. `billing-apple.foundation.test.ts`
 * drives the same rule through every order of delivery against PostgreSQL.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { driftManifestProblems, hashFiles } from '@taucad/formal/drift';
import { describe, expect, it } from 'vitest';

const specs = path.resolve(import.meta.dirname, '../specs/apple-purchase');

const methodHash = (file: string, start: string): string => {
  const text = readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');
  const from = text.indexOf(start);
  const to = text.indexOf('\n  }\n', from);
  if (from === -1 || to === -1) {
    throw new Error(`${file} no longer has the method ${JSON.stringify(start)}; update the drift test`);
  }
  return createHash('sha256').update(text.slice(from, to)).digest('hex');
};

describe('ApplePurchase.tla drift', () => {
  it('should match the committed drift manifest', () => {
    const ledger = 'src/credit-ledger.service.ts';
    const service = 'src/billing-apple.service.ts';
    expect(
      driftManifestProblems(path.join(specs, 'ApplePurchase/drift.json'), {
        alphabet: [],
        tables: {},
        reviewed: {
          // Applies, Apply.
          [`${ledger}#applyApplePurchase`]: methodHash(ledger, '  public async applyApplePurchase('),
          // CreditNamedAccount: whose credit it is.
          [`${service}#accountFor`]: methodHash(service, '  private async accountFor('),
          // FromApple: which failures Apple hears about, and so repeats.
          [`${service}#receiveNotification`]: methodHash(service, '  public async receiveNotification('),
        },
        specs: hashFiles(specs, ['ApplePurchase.tla']),
      }),
    ).toEqual([]);
  });
});
