import { describe, expect, it } from 'vitest';

import { treeIdSchema } from '@taucad/project-core/checkout-id';

import { compareRulesRevision, compareRulesText, parseCompareRecord, serializeCompareRecord } from '#compare-record.js';
import type { CompareRecord } from '#compare-record.js';
import { exampleCheckoutId } from '#test/example-ids.js';

describe('compareRulesText', () => {
  it('should name the revision of Tau’s own tree-id rules beside the host’s, so an older release’s record answers nothing', () => {
    const text = compareRulesText(['threshold', 'registry', 'engine']);

    expect(compareRulesRevision).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(text)).toEqual([`tau-rules-${String(compareRulesRevision)}`, 'threshold', 'registry', 'engine']);
  });
});

describe('parseCompareRecord', () => {
  const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const record = (checkoutId: string): CompareRecord => ({
    treeId: treeIdSchema.parse(emptyTree),
    checkoutId: exampleCheckoutId(checkoutId),
    rules: compareRulesText([]),
    head: undefined,
    ignores: '',
    files: [['main.ts', 12, 1, 2]],
    ignored: [],
  });

  it('should read a record whose tree id is not a git object id as no record, leaving other records readable', () => {
    const badText = serializeCompareRecord(record('live')).replace(emptyTree, 'not-a-tree');
    const goodText = serializeCompareRecord(record('linked'));

    expect(badText).toContain('"treeId":"not-a-tree"');
    expect(parseCompareRecord(badText)).toBeUndefined();
    expect(parseCompareRecord(goodText)).toEqual(record('linked'));
  });
});
