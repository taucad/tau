/**
 * STO-25 E1b-3, the pure part: a tree id from the rows' ids, equal to the capture's with no read, the paths it
 * names instead of guessing (ruling 20), and when a checkout's answered row holds (rulings 9, 18, 19).
 */
import type { AnsweredRow, FileMode, MeasuredFile, TrustAnswer, TrustedEntry } from '@taucad/filesystem';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import { revisionId } from '@taucad/project-core/revision-id';
import { describe, expect, it, vi } from 'vitest';

import { captureRevisionTree } from '#algorithms/revision-capture.js';
import type { ImmutableRevisionTree } from '#algorithms/revision-tree.js';
import { revisionTreeFiles } from '#algorithms/revision-tree.js';
import {
  answerAfterMeasures,
  answeredEntriesDigest,
  answeredHolds,
  lfsPointerBytesOf,
  treeIdFromEntries,
} from '#compare-rows.js';
import type { AnsweredNow } from '#compare-rows.js';
import { cleanLargeObjects, largeObjectBasisOf, lfsPointerFor } from '#lfs.js';
import { digestHex } from '#object-hash.js';
import { blobOid, createTreeIdMemo } from '#tree-id-memo.js';
import { generatedGitattributesContent, largeObjectThresholdBytes } from '#workspace-config.js';

const textEncoder = new TextEncoder();

/* Every file of a captured tree as a trusted row with both ids, as a writer or a measure records them. */
const rowsOf = (tree: ImmutableRevisionTree, version = 1): TrustedEntry[] =>
  [...revisionTreeFiles(tree)].map(([path, { content }]) => ({
    path,
    size: content.byteLength,
    mtimeMs: 0,
    version,
    ids: {
      blobOid: blobOid(content, 'sha1'),
      sha256: digestHex('sha256', content),
    },
  }));

const answerOf = (trusted: readonly TrustedEntry[], extra: Partial<TrustAnswer> = {}): TrustAnswer => ({
  epoch: 1,
  version: 1,
  trusted,
  untrusted: [],
  ...extra,
});

const seeded = async () => {
  const filesystem = await createMemoryProvider();
  await filesystem.writeFile('README.md', '# part\n');
  await filesystem.writeFile('src/main.ts', 'export const width = 10;\n');
  await filesystem.writeFile('src/lib/util.ts', 'export const half = (x: number) => x / 2;\n');
  await filesystem.writeFile('tools/build.sh', '#!/bin/sh\necho build\n');
  await filesystem.writeFile('assets/part.stl', new Uint8Array(4096).fill(3));
  await filesystem.writeFile('.gitattributes', generatedGitattributesContent(undefined));
  return filesystem;
};

describe('treeIdFromEntries', () => {
  it('should equal the capture’s tree id from seeded rows, reading nothing', async () => {
    const filesystem = await seeded();
    const modes = (path: string): FileMode | undefined => (path === 'tools/build.sh' ? '100755' : undefined);
    const captured = await captureRevisionTree(filesystem, {
      inheritedMode: modes,
    });
    const expected = createTreeIdMemo().treeId(cleanLargeObjects(captured).tree, 'sha1');
    const attributes = revisionTreeFiles(captured).get('.gitattributes')!.content;
    const reads = vi.spyOn(filesystem, 'readFile');

    const answer = treeIdFromEntries(
      {
        answer: answerOf(rowsOf(captured)),
        held: new Map([['.gitattributes', attributes]]),
      },
      { format: 'sha1', inheritedMode: modes, largeObjects: {} },
    );

    expect(answer).toEqual({ treeId: expected });
    expect(reads).not.toHaveBeenCalled();
  });

  it('should equal stock git’s tree id, a directory sorting as its name and a slash', () => {
    /* `git write-tree` over these files, `run.sh` executable: names around `b/` sort `b-c`, `b.c`, `b/`, `b0`. */
    const rows: TrustedEntry[] = [
      ['b-c', '4bcfe98e640c8284511312660fb8709b0afa888e'],
      ['b.c', 'f2ad6c76f0115a6ba5b00456a849810e7ec0af20'],
      ['b/x', '587be6b4c3f93f93c489c0111bba5596147a26cb'],
      ['b0', 'd905d9da82c97264ab6f4920e20242e088850ce9'],
      ['run.sh', '1a2485251c33a70432394c93fb89330ef214bfc9'],
    ].map(([path, oid]) => ({ path: path!, size: 2, mtimeMs: 0, version: 1, ids: { blobOid: oid! } }));

    expect(
      treeIdFromEntries(
        { answer: answerOf(rows) },
        { format: 'sha1', inheritedMode: (path) => (path === 'run.sh' ? '100755' : undefined) },
      ),
    ).toEqual({ treeId: 'cced0902af10a6599a12ea9f5812df2bf8d8beb7' });
  });

  it('should equal the capture’s tree id in a store that does not pointerise, with no bytes held', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);

    expect(treeIdFromEntries({ answer: answerOf(rowsOf(captured)) }, { format: 'sha1' })).toEqual({
      treeId: createTreeIdMemo().treeId(captured, 'sha1'),
    });
  });

  it('should name a large path whose row lacks its SHA-256 for a measure, never guess its pointer', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);
    const rows = rowsOf(captured).map((row) =>
      row.path === 'assets/part.stl' ? { ...row, ids: { blobOid: row.ids.blobOid! } } : row,
    );

    expect(
      treeIdFromEntries(
        {
          answer: answerOf(rows),
          held: new Map([['.gitattributes', revisionTreeFiles(captured).get('.gitattributes')!.content]]),
        },
        { format: 'sha1', largeObjects: {} },
      ),
    ).toEqual({ mustMeasure: ['assets/part.stl'], mustRead: [] });
  });

  it('should name a small path whose row lacks its blob id for a measure', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);
    const rows = rowsOf(captured).map((row) =>
      row.path === 'src/main.ts' ? { ...row, ids: { sha256: row.ids.sha256! } } : row,
    );

    expect(treeIdFromEntries({ answer: answerOf(rows) }, { format: 'sha1' })).toEqual({
      mustMeasure: ['src/main.ts'],
      mustRead: [],
    });
  });

  it('should name every untrusted path that is not left out for a measure', () => {
    const answer = answerOf([], {
      untrusted: [
        { path: 'a.ts', reason: 'stat' },
        { path: 'node_modules/x/index.js', reason: 'no-row' },
      ],
    });

    expect(
      treeIdFromEntries(
        { answer },
        {
          format: 'sha1',
          exclude: (path) => path === 'node_modules',
        },
      ),
    ).toEqual({ mustMeasure: ['a.ts'], mustRead: [] });
  });

  it('should take a measure over the answer, and drop a measured path that holds no file', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);
    const rows = rowsOf(captured);
    const main = rows.find(({ path }) => path === 'src/main.ts')!;
    await filesystem.unlink('README.md');
    const after = await captureRevisionTree(filesystem);

    expect(
      treeIdFromEntries(
        {
          answer: answerOf(
            rows.filter(({ path }) => path !== 'src/main.ts'),
            { untrusted: [{ path: 'src/main.ts', reason: 'stat' }] },
          ),
          measured: [
            {
              path: 'src/main.ts',
              stat: { size: main.size, mtimeMs: 0 },
              ids: { blobOid: main.ids.blobOid!, sha256: main.ids.sha256! },
              recorded: true,
            },
            { path: 'README.md', recorded: true },
          ],
        },
        { format: 'sha1' },
      ),
    ).toEqual({ treeId: createTreeIdMemo().treeId(after, 'sha1') });
  });

  it('should ask for the bytes of an attributes file in a store that pointerises', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);

    expect(treeIdFromEntries({ answer: answerOf(rowsOf(captured)) }, { format: 'sha1', largeObjects: {} })).toEqual({
      mustMeasure: [],
      mustRead: ['.gitattributes'],
    });
  });

  it('should ask for the bytes of a pointer-sized tracked file, which may be a pointer stored as itself', async () => {
    const filesystem = await createMemoryProvider();
    const pointer = lfsPointerFor(new Uint8Array(10).fill(1)).bytes;
    await filesystem.writeFile('.gitattributes', generatedGitattributesContent(undefined));
    await filesystem.writeFile('part.stl', pointer);
    const captured = await captureRevisionTree(filesystem);
    const held = new Map([['.gitattributes', revisionTreeFiles(captured).get('.gitattributes')!.content]]);
    const rules = { format: 'sha1', largeObjects: {} } as const;

    expect(treeIdFromEntries({ answer: answerOf(rowsOf(captured)), held }, rules)).toEqual({
      mustMeasure: [],
      mustRead: ['part.stl'],
    });
    expect(
      treeIdFromEntries(
        {
          answer: answerOf(rowsOf(captured)),
          held: new Map([...held, ['part.stl', pointer]]),
        },
        rules,
      ),
    ).toEqual({
      treeId: createTreeIdMemo().treeId(cleanLargeObjects(captured).tree, 'sha1'),
    });
  });

  it('should keep the head’s representation of unchanged content, from the ids alone', async () => {
    const filesystem = await createMemoryProvider();
    const content = new Uint8Array(2048).fill(9);
    await filesystem.writeFile('.gitattributes', '');
    await filesystem.writeFile('kept.stl', content);
    const captured = await captureRevisionTree(filesystem);
    /* The attributes say nothing, yet the head held the pointer: the cut keeps it (rule 13). */
    const basis = largeObjectBasisOf('sha1', [
      { path: 'kept.stl', oid: blobOid(lfsPointerFor(content).bytes, 'sha1') },
    ]);
    const held = new Map([['.gitattributes', new Uint8Array()]]);

    expect(
      treeIdFromEntries({ answer: answerOf(rowsOf(captured)), held }, { format: 'sha1', largeObjects: { basis } }),
    ).toEqual({
      treeId: createTreeIdMemo().treeId(cleanLargeObjects(captured, { basis }).tree, 'sha1'),
    });
  });

  it('should read nothing a verdict does not turn on: a pointer-sized file the head held as this blob', async () => {
    const filesystem = await createMemoryProvider();
    const attributes = textEncoder.encode(generatedGitattributesContent(undefined));
    const content = new Uint8Array(130).fill(4);
    await filesystem.writeFile('.gitattributes', attributes);
    /* A family no block line names in this case: the block's verdict turns on whether it is new content. */
    await filesystem.writeFile('Part.STL', content);
    const captured = await captureRevisionTree(filesystem);
    const basis = largeObjectBasisOf('sha1', [{ path: 'Part.STL', oid: blobOid(content, 'sha1') }]);

    expect(
      treeIdFromEntries(
        {
          answer: answerOf(rowsOf(captured)),
          held: new Map([['.gitattributes', attributes]]),
        },
        { format: 'sha1', largeObjects: { basis } },
      ),
    ).toEqual({
      treeId: createTreeIdMemo().treeId(cleanLargeObjects(captured, { basis }).tree, 'sha1'),
    });
  });

  it('should ask for the bytes of every file in a store whose format no row id is in', async () => {
    const filesystem = await seeded();
    const captured = await captureRevisionTree(filesystem);
    const rows = rowsOf(captured);

    const answer = treeIdFromEntries({ answer: answerOf(rows) }, { format: 'sha256' });

    expect(answer.mustRead).toEqual(rows.map(({ path }) => path).toSorted());
    expect(
      treeIdFromEntries(
        {
          answer: answerOf(rows),
          held: new Map([...revisionTreeFiles(captured)].map(([path, { content }]) => [path, content])),
        },
        { format: 'sha256' },
      ),
    ).toEqual({ treeId: createTreeIdMemo().treeId(captured, 'sha256') });
  });

  it('should fold case where the store’s attributes reading does', async () => {
    const filesystem = await createMemoryProvider();
    const attributes = textEncoder.encode('*.bin filter=lfs diff=lfs merge=lfs -text\n');
    await filesystem.writeFile('.gitattributes', attributes);
    await filesystem.writeFile('DATA.BIN', new Uint8Array(4096).fill(5));
    const captured = await captureRevisionTree(filesystem);
    const held = new Map([['.gitattributes', attributes]]);

    for (const ignoreCase of [false, true]) {
      expect(
        treeIdFromEntries(
          { answer: answerOf(rowsOf(captured)), held },
          { format: 'sha1', largeObjects: { ignoreCase } },
        ),
      ).toEqual({
        treeId: createTreeIdMemo().treeId(cleanLargeObjects(captured, { ignoreCase }).tree, 'sha1'),
      });
    }
  });

  it('should rewrite a block whose older unescaped line names new content, as the clean step does', async () => {
    const filesystem = await createMemoryProvider();
    const attributes = textEncoder.encode(
      generatedGitattributesContent(undefined, ['b[1].bin']).replace(String.raw`/b\[1]`, '/b[1]'),
    );
    await filesystem.writeFile('.gitattributes', attributes);
    await filesystem.writeFile('b[1].bin', new Uint8Array(512).fill(2));
    const captured = await captureRevisionTree(filesystem);
    const expected = createTreeIdMemo().treeId(cleanLargeObjects(captured).tree, 'sha1');

    expect(expected).not.toBe(createTreeIdMemo().treeId(captured, 'sha1'));
    expect(
      treeIdFromEntries(
        { answer: answerOf(rowsOf(captured)), held: new Map([['.gitattributes', attributes]]) },
        { format: 'sha1', largeObjects: {} },
      ),
    ).toEqual({ treeId: expected });
  });

  it('should name an untrusted attributes file to read with its measure, in a store that pointerises', () => {
    expect(
      treeIdFromEntries(
        { answer: answerOf([], { untrusted: [{ path: '.gitattributes', reason: 'no-ids' }] }) },
        { format: 'sha1', largeObjects: {} },
      ),
    ).toEqual({ mustMeasure: ['.gitattributes'], mustRead: ['.gitattributes'] });
    expect(
      treeIdFromEntries(
        { answer: answerOf([], { untrusted: [{ path: '.gitattributes', reason: 'no-ids' }] }) },
        { format: 'sha1' },
      ),
    ).toEqual({ mustMeasure: ['.gitattributes'], mustRead: [] });
  });

  it('should measure a path whose row holds an id of the wrong form', () => {
    expect(
      treeIdFromEntries(
        {
          answer: answerOf([
            {
              path: 'a.ts',
              size: 1,
              mtimeMs: 0,
              version: 1,
              ids: { blobOid: 'not-an-id' },
            },
          ]),
        },
        { format: 'sha1' },
      ),
    ).toEqual({ mustMeasure: ['a.ts'], mustRead: [] });
  });

  it('should name in one answer a measure and the read of a pointer-sized file whose head representation is untold', () => {
    const pointer = lfsPointerFor(new Uint8Array(16)).bytes;
    const text = textEncoder.encode('export const value = 0;\n');
    const attributes = textEncoder.encode(generatedGitattributesContent(undefined, ['b.c']));
    const sha256Only = (path: string, content: Uint8Array<ArrayBuffer>): TrustedEntry => ({
      path,
      size: content.byteLength,
      mtimeMs: 0,
      version: 1,
      ids: { sha256: digestHex('sha256', content) },
    });
    const basis = largeObjectBasisOf('sha1', [
      { path: 'mesh.glb', oid: 'f'.repeat(40) },
      { path: 'Mesh.GLB', oid: blobOid(text, 'sha1') },
    ]);

    expect(
      treeIdFromEntries(
        {
          answer: answerOf([
            sha256Only('mesh.glb', pointer),
            sha256Only('Mesh.GLB', text),
            sha256Only('.gitattributes', attributes),
          ]),
        },
        { format: 'sha1', largeObjects: { basis } },
      ),
    ).toEqual({ mustMeasure: ['Mesh.GLB', 'mesh.glb'], mustRead: ['.gitattributes', 'mesh.glb'] });
  });

  it('should name in one answer what a regenerated block would need of every file it may line', async () => {
    const filesystem = await createMemoryProvider();
    const attributes = textEncoder.encode(
      generatedGitattributesContent(undefined, ['b[1].bin']).replace(String.raw`/b\[1]`, '/b[1]'),
    );
    await filesystem.writeFile('.gitattributes', attributes);
    /* A family no line names in this case, the size of a pointer: whether it is new content takes its bytes. */
    await filesystem.writeFile('Mesh.GLB', new Uint8Array(130).fill(1));
    /* Over the threshold and new: owed a line, so a pointer, which takes its SHA-256. */
    await filesystem.writeFile('a.ts', new Uint8Array(largeObjectThresholdBytes).fill(2));
    const captured = await captureRevisionTree(filesystem);
    const rows = rowsOf(captured).map((row) =>
      row.path === 'a.ts' ? { ...row, ids: { blobOid: row.ids.blobOid! } } : row,
    );
    const held = new Map([['.gitattributes', attributes]]);

    expect(treeIdFromEntries({ answer: answerOf(rows), held }, { format: 'sha1', largeObjects: {} })).toEqual({
      mustMeasure: ['a.ts'],
      mustRead: ['Mesh.GLB'],
    });
    expect(
      treeIdFromEntries(
        {
          answer: answerOf(rowsOf(captured)),
          held: new Map([...held, ['Mesh.GLB', revisionTreeFiles(captured).get('Mesh.GLB')!.content]]),
        },
        { format: 'sha1', largeObjects: {} },
      ),
    ).toEqual({ treeId: createTreeIdMemo().treeId(cleanLargeObjects(captured).tree, 'sha1') });
  });

  it('should measure a path a tree cannot hold, never answer for it', () => {
    expect(
      treeIdFromEntries(
        {
          answer: answerOf([{ path: 'a/../b', size: 1, mtimeMs: 0, version: 1, ids: { blobOid: 'a'.repeat(40) } }]),
        },
        { format: 'sha1' },
      ),
    ).toEqual({ mustMeasure: ['a/../b'], mustRead: [] });
  });

  it('should refuse a tree over the capture’s byte bound, as the capture does', () => {
    const half = 512 * 1024 * 1024;
    const rows: TrustedEntry[] = ['a.bin', 'b.bin', 'c.bin'].map((path, index) => ({
      path,
      size: index === 2 ? 1 : half,
      mtimeMs: 0,
      version: 1,
      ids: { blobOid: 'a'.repeat(40) },
    }));

    expect(treeIdFromEntries({ answer: answerOf(rows.slice(0, 2)) }, { format: 'sha1' }).treeId).toBeDefined();
    expect(() => treeIdFromEntries({ answer: answerOf(rows) }, { format: 'sha1' })).toThrow(RangeError);
  });

  it('should build the pointer bytes lfsPointerFor writes', () => {
    const content = textEncoder.encode('x'.repeat(largeObjectThresholdBytes / 1024));
    const { pointer, bytes } = lfsPointerFor(content);

    expect(lfsPointerBytesOf(pointer.oid, pointer.size)).toEqual(bytes);
  });
});

describe('answeredHolds', () => {
  const checkoutId = checkoutIdSchema.parse('live');
  const head = revisionId('a'.repeat(40));
  const trusted: TrustedEntry = {
    path: 'a.ts',
    size: 1,
    mtimeMs: 0,
    version: 5,
    ids: { blobOid: 'c'.repeat(40) },
  };
  const row: AnsweredRow = {
    checkoutId,
    treeId: treeIdSchema.parse('b'.repeat(40)),
    epoch: 3,
    version: 7,
    head,
    rules: 'rules-1',
    ignores: 'ignores-1',
    entries: answeredEntriesDigest({ trusted: [trusted], untrusted: [{ path: 'b.ts', reason: 'no-ids' }] }),
  };
  /* A row an older build kept, before ruling 25: the table reads it as none, and it never holds here either. */
  const withoutEntries = { ...row, entries: undefined } as unknown as AnsweredRow;
  const now: AnsweredNow = {
    checkoutId,
    head,
    rules: 'rules-1',
    ignores: 'ignores-1',
    answer: {
      epoch: 3,
      version: 7,
      trusted: [trusted],
      untrusted: [{ path: 'b.ts', reason: 'no-ids' }],
    },
  };

  it('should hold when everything it was answered over still is', () => {
    expect(answeredHolds(row, now)).toBe(true);
  });

  it.each<[string, AnsweredRow | undefined, AnsweredNow]>([
    ['no row', undefined, now],
    ['an older epoch', { ...row, epoch: 2 }, now],
    ['another head', row, { ...now, head: revisionId('d'.repeat(40)) }],
    ['no head now', row, { ...now, head: undefined }],
    ['other rules', row, { ...now, rules: 'rules-2' }],
    ['another ignore context', row, { ...now, ignores: 'ignores-2' }],
    ['no ignore context now', row, { ...now, ignores: undefined }],
    ['a row with no entries digest (ruling 25)', withoutEntries, now],
    [
      'other trusted content at the same version (ruling 25)',
      row,
      { ...now, answer: { ...now.answer, trusted: [{ ...trusted, ids: { blobOid: 'd'.repeat(40) } }] } },
    ],
    ['another trusted size', row, { ...now, answer: { ...now.answer, trusted: [{ ...trusted, size: 2 }] } }],
    ['another trusted mtime', row, { ...now, answer: { ...now.answer, trusted: [{ ...trusted, mtimeMs: 1 }] } }],
    [
      'a trusted path more',
      row,
      { ...now, answer: { ...now.answer, trusted: [trusted, { ...trusted, path: 'b.ts' }] } },
    ],
    ['another checkout', row, { ...now, checkoutId: checkoutIdSchema.parse('0123456789abcdef') }],
    ['a newer root version', row, { ...now, answer: { ...now.answer, version: 8 } }],
    [
      'a newer row',
      row,
      {
        ...now,
        answer: { ...now.answer, trusted: [{ ...trusted, version: 8 }] },
      },
    ],
    [
      'a stat mismatch',
      row,
      {
        ...now,
        answer: {
          ...now.answer,
          untrusted: [{ path: 'b.ts', reason: 'stat' }],
        },
      },
    ],
    [
      'a stat mismatch beside the paths it was answered over',
      row,
      {
        ...now,
        answer: {
          ...now.answer,
          untrusted: [
            { path: 'b.ts', reason: 'no-ids' },
            { path: 'c.ts', reason: 'stat' },
          ],
        },
      },
    ],
    [
      'a file with no row',
      row,
      {
        ...now,
        answer: {
          ...now.answer,
          untrusted: [{ path: 'c.ts', reason: 'no-row' }],
        },
      },
    ],
    [
      'an open mark',
      row,
      {
        ...now,
        answer: {
          ...now.answer,
          untrusted: [{ path: 'b.ts', reason: 'marked' }],
        },
      },
    ],
    ['the empty sentinel', { ...row, treeId: '' as AnsweredRow['treeId'] }, now],
    ['a tree id that is no git id', { ...row, treeId: treeIdSchema.parse('live') }, now],
  ])('should not hold for %s', (_label, answered, at) => {
    expect(answeredHolds(answered, at)).toBe(false);
  });
});

describe('answeredEntriesDigest and answerAfterMeasures', () => {
  const entry: TrustedEntry = { path: 'a.ts', size: 1, mtimeMs: 0, version: 2, ids: { blobOid: 'c'.repeat(40) } };
  const both = { blobOid: 'd'.repeat(40), sha256: 'e'.repeat(64) };

  it('should move when a no-ids path appears or goes, and not with the order of paths', () => {
    const plain = answeredEntriesDigest({ trusted: [entry], untrusted: [] });

    expect(answeredEntriesDigest({ trusted: [entry], untrusted: [{ path: 'b.ts', reason: 'no-ids' }] })).not.toBe(
      plain,
    );
    expect(answeredEntriesDigest({ trusted: [entry], untrusted: [{ path: 'b.ts', reason: 'stat' }] })).toBe(plain);
    expect(answeredEntriesDigest({ trusted: [{ ...entry, path: 'z.ts' }, entry], untrusted: [] })).toBe(
      answeredEntriesDigest({ trusted: [entry, { ...entry, path: 'z.ts' }], untrusted: [] }),
    );
  });

  it('should complete an answer with its recorded measures, at its version', () => {
    const answer: TrustAnswer = {
      epoch: 1,
      version: 4,
      trusted: [entry],
      untrusted: [
        { path: 'b.ts', reason: 'stat' },
        { path: 'c.ts', reason: 'no-ids' },
      ],
    };

    expect(
      answerAfterMeasures(answer, [{ path: 'b.ts', stat: { size: 3, mtimeMs: 9 }, ids: both, recorded: true }]),
    ).toEqual({
      ...answer,
      trusted: [entry, { path: 'b.ts', size: 3, mtimeMs: 9, version: 4, ids: both }],
      untrusted: [{ path: 'c.ts', reason: 'no-ids' }],
    });
  });

  it.each<[string, TrustAnswer['untrusted'], MeasuredFile[]]>([
    [
      'a refused measure',
      [{ path: 'b.ts', reason: 'stat' }],
      [{ path: 'b.ts', stat: { size: 3, mtimeMs: 9 }, ids: both, recorded: false }],
    ],
    ['a measure that found no file', [{ path: 'b.ts', reason: 'stat' }], [{ path: 'b.ts', recorded: true }]],
    ['a path still distrusted', [{ path: 'b.ts', reason: 'marked' }], []],
  ])('should keep nothing after %s', (_label, untrusted, measured) => {
    expect(answerAfterMeasures({ epoch: 1, version: 4, trusted: [entry], untrusted }, measured)).toBeUndefined();
  });
});
