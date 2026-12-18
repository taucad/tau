import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { recomputedBoxViolations } from '#checks.test-support.js';
import { negativeCorpus, positiveCorpus } from '#corpus.test-support.js';
import type { CorpusEntry } from '#corpus.test-support.js';
import { tableIssueCodes } from '#issues.js';
import { readFaceTable } from '#validate.js';

/** `WRITE_FIXTURES=1` rewrites the committed corpus from the generators. */
const write = process.env['WRITE_FIXTURES'] === '1';
const root = join(import.meta.dirname, 'fixtures', 'corpus');

type ManifestEntry = { name: string; description: string; codes: string[] };
type Manifest = { positive: ManifestEntry[]; negative: ManifestEntry[] };

const codesOf = (bytes: Uint8Array<ArrayBuffer>): string[] => {
  const read = readFaceTable(bytes);
  return read.ok ? [] : [...new Set(read.issues.map((issue) => issue.code))];
};

const pathOf = (kind: 'positive' | 'negative', name: string): string => join(root, kind, `${name}.tft1.gz`);

if (write) {
  const manifest: Manifest = { positive: [], negative: [] };
  for (const [kind, corpus] of [
    ['positive', positiveCorpus],
    ['negative', negativeCorpus],
  ] as const) {
    mkdirSync(join(root, kind), { recursive: true });
    for (const entry of corpus) {
      const bytes = entry.bytes();
      writeFileSync(pathOf(kind, entry.name), gzipSync(bytes, { level: 9 }));
      manifest[kind].push({ name: entry.name, description: entry.description, codes: codesOf(bytes) });
    }
  }
  writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(manifest, undefined, 2)}\n`);
}

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as Manifest;

const committed = (kind: 'positive' | 'negative', entry: CorpusEntry): Uint8Array<ArrayBuffer> => {
  const path = pathOf(kind, entry.name);
  expect(existsSync(path), `${path} is committed`).toBe(true);
  return new Uint8Array(gunzipSync(readFileSync(path)));
};

describe('negative corpus (face-table-v1.md § 14)', () => {
  it('has a fixture for every table issue code', () => {
    const covered = new Set(negativeCorpus.map((entry) => entry.code));
    expect(tableIssueCodes.filter((code) => !covered.has(code))).toEqual([]);
  });

  it('lists every fixture in the manifest', () => {
    expect(manifest.negative.map((entry) => entry.name)).toEqual(negativeCorpus.map((entry) => entry.name));
    expect(manifest.positive.map((entry) => entry.name)).toEqual(positiveCorpus.map((entry) => entry.name));
  });

  it.each(negativeCorpus.map((entry) => [entry.name, entry] as const))('%s', (_, entry) => {
    const bytes = committed('negative', entry);
    expect(bytes).toEqual(entry.bytes());
    const read = readFaceTable(bytes);
    expect(read.ok).toBe(false);
    expect(read.issues[0]?.code).toBe(entry.code);
    expect(codesOf(bytes)).toEqual(manifest.negative.find((item) => item.name === entry.name)?.codes);
    expect(readFaceTable(bytes, { strict: true }).issues[0]?.code).toBe(entry.code);
  });
});

describe('frozen-tier fixtures (G2 ruling 4)', () => {
  it.each(positiveCorpus.map((entry) => [entry.name, entry] as const))('%s validates plain and strict', (_, entry) => {
    const bytes = committed('positive', entry);
    expect(bytes).toEqual(entry.bytes());
    expect(readFaceTable(bytes).issues).toEqual([]);
    expect(readFaceTable(bytes, { strict: true }).issues).toEqual([]);
  });

  it.each(positiveCorpus.map((entry) => [entry.name, entry] as const))(
    '%s has recomputed face boxes that contain sampled surface points (AR9)',
    (_, entry) => {
      const read = readFaceTable(committed('positive', entry));
      expect(read.ok).toBe(true);
      if (read.ok) {
        const { violations, sampled } = recomputedBoxViolations(read.value, 12);
        expect(sampled).toBeGreaterThan(0);
        expect(violations).toEqual([]);
        expect(readFaceTable(read.value.bytes, { strict: true }).issues).toEqual([]);
      }
    },
  );

  it('ships id sections exactly for the ids-incomplete table', () => {
    for (const entry of positiveCorpus) {
      const read = readFaceTable(entry.bytes());
      expect(read.ok).toBe(true);
      if (!read.ok) {
        continue;
      }
      const idSections = read.value.header.sections.filter((section) => section.name.endsWith('Ids'));
      expect(read.value.header.ids.complete).toBe(entry.name !== 'ids-incomplete');
      expect(idSections.length).toBe(entry.name === 'ids-incomplete' ? 2 : 0);
    }
  });

  it('maps the skipped mesh face to −1 and shifts the later ordinals', () => {
    const entry = positiveCorpus.find((item) => item.name === 'ids-incomplete')!;
    const read = readFaceTable(entry.bytes());
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect([...new Int32Array(new Uint32Array(read.value.words(0, 'faceIds')).buffer)]).toEqual([0, 1, -1, 2, 3, 4]);
      expect([...new Int32Array(new Uint32Array(read.value.words(0, 'edgeIds')).buffer)]).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
      ]);
    }
  });
});
