import { describe, expect, it } from 'vitest';
import { idPrefix } from '#id-prefix.js';

/** The entries nothing minted, deleted when the table moved here (branded-ids blueprint OQ-B5). */
const neverMinted = [
  'publicationViewer',
  'blobRef',
  'toolCall',
  'source',
  'run',
  'attempt',
  'artifact',
  'revision',
  'runner',
  'publicKey',
  'observation',
  'data',
  'view',
  'tab',
  'creditTx',
  'creditRes',
  'turn',
];

describe('idPrefix', () => {
  it('should give every kind its own prefix', () => {
    const prefixes = Object.values(idPrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it('should hold prefixes of lowercase letters only, so a prefix never contains the separator', () => {
    for (const prefix of Object.values(idPrefix)) {
      expect(prefix).toMatch(/^[a-z]{2,4}$/u);
    }
  });

  it('should list only entries something mints', () => {
    expect(Object.keys(idPrefix)).toHaveLength(36);
    for (const name of neverMinted) {
      expect(idPrefix).not.toHaveProperty(name);
    }
  });
});
