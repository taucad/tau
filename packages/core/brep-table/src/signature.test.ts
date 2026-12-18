import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { readGzippedTable } from '#checks.test-support.js';
import { sha256Hex } from '#sha256.js';
import { structurePreimage, structureSignature } from '#signature.js';
import { cubeEdges, cubeFaces, cubePart, encode, greyMaterial, tableInput } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

/** `WRITE_FIXTURES=1` rewrites the vectors from the committed tables. */
const write = process.env['WRITE_FIXTURES'] === '1';
const fixtures = join(import.meta.dirname, 'fixtures');

type Vector = {
  fixture: string;
  table: string;
  preimageBytes: number;
  preimage: string;
  structure: string;
};

const sources = {
  'hollow-box': 'tables/hollow-box.tft1.gz',
  'booleans-control': 'corpus/positive/booleans-control.tft1.gz',
  'booleans-two-trees': 'corpus/positive/booleans-two-trees.tft1.gz',
} as const;

const tableOf = (name: keyof typeof sources): FaceTable => readGzippedTable(join(fixtures, sources[name]));
const hex = (bytes: Uint8Array<ArrayBuffer>): string => Buffer.from(bytes).toString('hex');

if (write) {
  mkdirSync(join(fixtures, 'signature'), { recursive: true });
  for (const name of Object.keys(sources) as Array<keyof typeof sources>) {
    const preimage = structurePreimage(tableOf(name));
    const vector: Vector = {
      fixture: name,
      table: sources[name],
      preimageBytes: preimage.byteLength,
      preimage: hex(preimage),
      structure: `sha256:${createHash('sha256').update(preimage).digest('hex')}`,
    };
    writeFileSync(join(fixtures, 'signature', `${name}.json`), `${JSON.stringify(vector, undefined, 2)}\n`);
  }
}

const vectorOf = (name: string): Vector =>
  JSON.parse(readFileSync(join(fixtures, 'signature', `${name}.json`), 'utf8')) as Vector;

describe('structure signature test vectors (face-table-v1.md § 9)', () => {
  it.each(Object.keys(sources) as Array<keyof typeof sources>)('%s', (name) => {
    const vector = vectorOf(name);
    const table = tableOf(name);
    const preimage = structurePreimage(table);
    expect(hex(preimage)).toBe(vector.preimage);
    expect(preimage.byteLength).toBe(vector.preimageBytes);
    const digest = createHash('sha256').update(Buffer.from(vector.preimage, 'hex')).digest('hex');
    expect(vector.structure).toBe(`sha256:${digest}`);
    expect(structureSignature(table)).toBe(vector.structure);
    expect(table.header.structure).toBe(vector.structure);
  });

  it('starts with the format tag, its zero byte and padding, then P, I, M and the booleans flag', () => {
    const words = (name: keyof typeof sources): number[] => {
      const bytes = Buffer.from(vectorOf(name).preimage, 'hex');
      return Array.from({ length: 8 }, (_, word) => bytes.readUInt32LE(word * 4));
    };
    const tag = Buffer.from('tau.face-table/1\0\0\0\0', 'latin1');
    expect(Buffer.from(vectorOf('hollow-box').preimage, 'hex').subarray(0, 20)).toEqual(tag);
    expect(words('hollow-box').slice(5)).toEqual([1, 1, 1]);
    expect(words('booleans-control').slice(5)).toEqual([2, 3, 1]);
    expect(Buffer.from(vectorOf('booleans-control').preimage, 'hex').readUInt32LE(32)).toBe(1);
  });
});

describe('the booleans-two-trees vector locks § 9 item 5 (PA-2 question 5)', () => {
  it('has trees whose replaces differ in length and header leaves out of instance order with differing provenances', () => {
    const { booleans } = tableOf('booleans-two-trees').header;
    expect(booleans?.trees.map((tree) => tree.replaces.length)).toEqual([1, 2]);
    const instances = booleans?.leaves.map((leaf) => leaf.instance) ?? [];
    expect(instances).not.toEqual(instances.toSorted((a, b) => a - b));
    const provenance = (leaves: NonNullable<typeof booleans>['leaves']): string[] =>
      leaves.map((leaf) => leaf.provenance);
    expect(provenance(booleans!.leaves)).not.toEqual(
      provenance(booleans!.leaves.toSorted((a, b) => a.instance - b.instance)),
    );
  });

  it('keeps its digest when the header lists the same leaves in another order (V14 compares them as a set)', () => {
    const table = tableOf('booleans-two-trees');
    const reordered = {
      ...table,
      header: {
        ...table.header,
        booleans: {
          ...table.header.booleans!,
          leaves: table.header.booleans!.leaves.toReversed(),
        },
      },
    };
    expect(structureSignature(reordered)).toBe(vectorOf('booleans-two-trees').structure);
  });
});

describe('sha256', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ])('hashes %j', (text, expected) => {
    expect(sha256Hex(new TextEncoder().encode(text))).toBe(expected);
  });

  it('agrees with node:crypto across block boundaries', () => {
    for (const length of [55, 56, 63, 64, 65, 119, 120, 1000]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 7) % 256);
      expect(sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
  });
});

describe('what the signature covers', () => {
  const signatureOf = (bytes: Uint8Array<ArrayBuffer>): string => {
    const read = readFaceTable(bytes);
    if (!read.ok) {
      throw new Error(read.issues.map((issue) => issue.message).join('; '));
    }
    return read.value.header.structure;
  };
  const base = signatureOf(encode(tableInput()));

  it('ignores float words, boxes, materials and edge points', () => {
    expect(signatureOf(encode(tableInput([cubePart(cubeFaces(20), cubeEdges(20))])))).toBe(base);
    const material = {
      ...greyMaterial,
      colour: [1, 0, 0] as const,
      opacity: 0.5,
    };
    expect(signatureOf(encode(tableInput(undefined, { materials: [material] })))).toBe(base);
    const edges = cubeEdges().map((edge) => ({
      ...edge,
      points: [...edge.points, edge.points[0]!],
    }));
    expect(signatureOf(encode(tableInput([cubePart(cubeFaces(), edges)])))).toBe(base);
  });

  it('changes with a face flag and with instance flags', () => {
    const faces = cubeFaces();
    faces[0] = { ...faces[0]!, flags: 1 };
    expect(signatureOf(encode(tableInput([cubePart(faces)])))).not.toBe(base);
    const hidden = tableInput(undefined, {
      instances: [
        {
          part: 0,
          transform: tableInput().instances[0]!.transform,
          hidden: true,
        },
      ],
    });
    expect(signatureOf(encode(hidden))).not.toBe(base);
  });

  it('keeps the committed hollow-box table byte-identical after a gzip round trip', () => {
    const bytes = new Uint8Array(gunzipSync(readFileSync(join(fixtures, sources['hollow-box']))));
    expect(signatureOf(bytes)).toBe(vectorOf('hollow-box').structure);
  });
});
