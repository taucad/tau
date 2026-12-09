/**
 * One pointer rule on every leg, derived from the tree (D16): a path is a
 * pointer exactly when the tree's attributes say `filter=lfs`, and Tau writes
 * only its own block. A large object is resident once: the objects a clean
 * hands its store are the tree's own bytes, and the result is cached for as
 * long as the tree lives (review finding 7).
 */
import { describe, expect, it, vi } from 'vitest';

import { ImmutableRevisionTree, revisionTreeFiles } from '#algorithms/revision-tree.js';
import {
  cleanLargeObjects,
  largeObjectBasisOf,
  lfsPointerFor,
  mayBeLfsPointerSize,
  prepareLargeObjectHashes,
  readLfsPointer,
} from '#lfs.js';
import type * as ObjectHash from '#object-hash.js';
import { blobOid } from '#tree-id-memo.js';
import { generatedGitattributesContent, generatedIgnoreContent } from '#workspace-config.js';

/* Every SHA-1 digest's input length, so a test can tell which bytes were hashed as a blob. */
const sha1Inputs = vi.hoisted((): number[] => []);
const sha256Inputs = vi.hoisted((): number[] => []);
vi.mock('#object-hash.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ObjectHash>();
  return {
    ...actual,
    digest: (format: 'sha1' | 'sha256', input: Uint8Array<ArrayBuffer>) => {
      (format === 'sha1' ? sha1Inputs : sha256Inputs).push(input.byteLength);
      return actual.digest(format, input);
    },
    digestHex: (format: 'sha1' | 'sha256', input: Uint8Array<ArrayBuffer>) => {
      (format === 'sha1' ? sha1Inputs : sha256Inputs).push(input.byteLength);
      return actual.digestHex(format, input);
    },
  };
});

const decoder = new TextDecoder();
const tauBlock = generatedGitattributesContent(undefined);
const sameRecord = (left: ImmutableRevisionTree, right: ImmutableRevisionTree, path: string): boolean =>
  revisionTreeFiles(left).get(path)?.content === revisionTreeFiles(right).get(path)?.content;

describe('mayBeLfsPointerSize', () => {
  it('should admit exactly the 126 to 144 bytes a pointer readLfsPointer accepts can take', () => {
    const smallest = lfsPointerFor(new Uint8Array(new ArrayBuffer(1))).bytes;
    const largest = new TextEncoder().encode(
      `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize ${'9'.repeat(19)}\n`,
    );

    expect([smallest.byteLength, largest.byteLength]).toEqual([126, 144]);
    expect(readLfsPointer(smallest)).toBeDefined();
    expect(readLfsPointer(largest)).toBeDefined();
    expect([125, 126, 144, 145].map((size) => mayBeLfsPointerSize(size))).toEqual([false, true, true, false]);
  });
});

describe('cleanLargeObjects', () => {
  it('should hand the store the bytes the tree holds, not a second copy', () => {
    const part = new Uint8Array(2 * 1024 * 1024).fill(7);
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', tauBlock],
      ['exports/part.stl', part],
      ['part.ts', 'export const part = 1;\n'],
    ]);

    const { tree: recorded, objects } = cleanLargeObjects(tree);

    const pointer = readLfsPointer(recorded.get('exports/part.stl')!);
    expect(pointer?.size).toBe(part.byteLength);
    expect(objects.get(pointer!.oid)).toBe(revisionTreeFiles(tree).get('exports/part.stl')?.content);
    expect(cleanLargeObjects(tree)).toBe(cleanLargeObjects(tree));
  });
});

describe("cleanLargeObjects under Tau's generated block", () => {
  it('should add a line for a large or case-variant file and keep every line outside the block in place', () => {
    const big = new Uint8Array(2 * 1024 * 1024).fill(5);
    const shouted = new Uint8Array(64).fill(6);
    const mine = '# mine\n*.raw filter=lfs diff=lfs merge=lfs -text\n';
    const after = 'kept.step -filter\n';
    const attributes = `${mine}${generatedGitattributesContent(undefined, ['old/tracked.txt'])}${after}`;
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['big.bin', big],
      ['PART.STEP', shouted],
      ['kept.step', 'solid kept\n'],
      ['old/tracked.txt', 'small now\n'],
      ['scan.raw', 'raw\n'],
      ['notes.txt', 'mine\n'],
    ]);

    const { tree: recorded, objects } = cleanLargeObjects(tree);

    const written = decoder.decode(recorded.get('.gitattributes'));
    expect(written).toBe(
      `${mine}${generatedGitattributesContent(undefined, ['PART.STEP', 'big.bin', 'old/tracked.txt'])}${after}`,
    );
    for (const path of ['big.bin', 'PART.STEP', 'old/tracked.txt', 'scan.raw']) {
      expect(readLfsPointer(recorded.get(path)!), path).toBeDefined();
    }
    /* The person's later line still wins over the family, and plain text stays text. */
    expect(sameRecord(recorded, tree, 'kept.step')).toBe(true);
    expect(sameRecord(recorded, tree, 'notes.txt')).toBe(true);
    expect(objects.size).toBe(4);
  });

  it('should regenerate a stale block to the current families', () => {
    const stale =
      '# BEGIN Tau generated — large objects are git LFS objects\n*.stl filter=lfs diff=lfs merge=lfs -text\n# END Tau generated\n';
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', stale],
      ['part.step', 'solid part\n'],
    ]);

    const { tree: recorded } = cleanLargeObjects(tree);

    expect(decoder.decode(recorded.get('.gitattributes'))).toBe(tauBlock);
    expect(readLfsPointer(recorded.get('part.step')!)).toBeDefined();
  });
});

describe("when a cut rewrites Tau's block (W11.2 review)", () => {
  const stale =
    '# BEGIN Tau generated — large objects are git LFS objects\n*.stl filter=lfs diff=lfs merge=lfs -text\n# END Tau generated\n';
  const big = new Uint8Array(2 * 1024 * 1024).fill(3);

  it('leaves a stale block alone in a cut that changed nothing', () => {
    const parent = new ImmutableRevisionTree([
      ['.gitattributes', stale],
      ['part.step', 'solid part\n'],
      ['big.bin', big],
    ]);
    const basis = largeObjectBasisOf(
      'sha1',
      [...revisionTreeFiles(parent)].map(([path, { content }]) => ({ path, oid: blobOid(content, 'sha1') })),
    );

    const { tree: recorded, objects } = cleanLargeObjects(parent, { basis });

    expect(recorded).toBe(parent);
    expect(objects.size).toBe(0);
  });

  it('rewrites it in the cut that adds a file it owes a line for, and keeps the unchanged entries as they were', () => {
    const parent = new ImmutableRevisionTree([
      ['.gitattributes', stale],
      ['part.step', 'solid part\n'],
    ]);
    const basis = largeObjectBasisOf(
      'sha1',
      [...revisionTreeFiles(parent)].map(([path, { content }]) => ({ path, oid: blobOid(content, 'sha1') })),
    );
    const next = new ImmutableRevisionTree([
      ...parent.entries().map(({ path, content }) => [path, content] as const),
      ['big.bin', big],
    ]);

    const { tree: recorded } = cleanLargeObjects(next, { basis });

    expect(decoder.decode(recorded.get('.gitattributes'))).toBe(generatedGitattributesContent(undefined, ['big.bin']));
    expect(readLfsPointer(recorded.get('big.bin')!)).toBeDefined();
    /* Its family is named now, but it is unchanged from the parent, so it stays the blob the parent holds. */
    expect(sameRecord(recorded, next, 'part.step')).toBe(true);
  });

  it("escapes an older build's unescaped line in the cut whose new content it names, never in one that changed nothing", () => {
    const older = tauBlock.replace(
      '# END Tau generated',
      '/renders/shot[final].bin filter=lfs diff=lfs merge=lfs -text\n# END Tau generated',
    );
    const shot = new Uint8Array(4096).fill(8);
    const parent = new ImmutableRevisionTree([
      ['.gitattributes', older],
      ['renders/shot[final].bin', lfsPointerFor(shot).bytes],
    ]);
    const basis = largeObjectBasisOf(
      'sha1',
      [...revisionTreeFiles(parent)].map(([path, { content }]) => ({ path, oid: blobOid(content, 'sha1') })),
    );
    const unchanged = new ImmutableRevisionTree([
      ['.gitattributes', older],
      ['renders/shot[final].bin', shot],
    ]);
    const reshot = new Uint8Array(4096).fill(9);
    const changed = new ImmutableRevisionTree([
      ['.gitattributes', older],
      ['renders/shot[final].bin', reshot],
    ]);

    const kept = cleanLargeObjects(unchanged, { basis }).tree;
    const rewritten = cleanLargeObjects(changed, { basis }).tree;

    expect(sameRecord(kept, unchanged, '.gitattributes')).toBe(true);
    expect(decoder.decode(kept.get('renders/shot[final].bin'))).toBe(decoder.decode(lfsPointerFor(shot).bytes));
    expect(decoder.decode(rewritten.get('.gitattributes'))).toBe(generatedGitattributesContent(older));
    expect(decoder.decode(rewritten.get('.gitattributes'))).toContain(String.raw`/renders/shot\[final].bin`);
    expect(readLfsPointer(rewritten.get('renders/shot[final].bin')!)).toStrictEqual(lfsPointerFor(reshot).pointer);
  });

  it('keeps content any parent of a merge holds, in that parent’s representation', () => {
    const attributes = '*.bin filter=lfs diff=lfs merge=lfs -text\n';
    const theirs = new Uint8Array(512).fill(4);
    const ours = new Uint8Array(512).fill(5);
    const first = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['ours.bin', lfsPointerFor(ours).bytes],
    ]);
    /* The second parent recorded its file as a plain blob, before the attributes named it. */
    const second = new ImmutableRevisionTree([['theirs.bin', theirs]]);
    const listing = (tree: ImmutableRevisionTree) =>
      [...revisionTreeFiles(tree)].map(([path, { content }]) => ({ path, oid: blobOid(content, 'sha1') }));
    const merged = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['ours.bin', ours],
      ['theirs.bin', theirs],
    ]);

    const recorded = cleanLargeObjects(merged, {
      basis: largeObjectBasisOf('sha1', listing(first), listing(second)),
    }).tree;
    const firstOnly = cleanLargeObjects(merged, { basis: largeObjectBasisOf('sha1', listing(first)) }).tree;

    expect(readLfsPointer(recorded.get('ours.bin')!)).toStrictEqual(lfsPointerFor(ours).pointer);
    expect(sameRecord(recorded, merged, 'theirs.bin')).toBe(true);
    expect(readLfsPointer(firstOnly.get('theirs.bin')!)).toBeDefined();
  });

  it('never adds a line to a block that lost its end marker', () => {
    const malformed =
      '# BEGIN Tau generated — large objects are git LFS objects\n*.stl filter=lfs diff=lfs merge=lfs -text\n';
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', malformed],
      ['big.bin', big],
      ['scan.stl', 'solid scan\n'],
    ]);

    const { tree: recorded } = cleanLargeObjects(tree);

    expect(sameRecord(recorded, tree, '.gitattributes')).toBe(true);
    expect(sameRecord(recorded, tree, 'big.bin')).toBe(true);
    /* What its lines say still stands, as Git reads them. */
    expect(readLfsPointer(recorded.get('scan.stl')!)).toBeDefined();
  });
});

describe("cleanLargeObjects under a repository's own attributes (D16)", () => {
  it('should pointerise exactly the paths their attributes name and never touch the attributes', () => {
    const scan = new Uint8Array(4096).fill(3);
    const unnamed = new Uint8Array(2 * 1024 * 1024).fill(5);
    const attributes = '*.stl filter=lfs diff=lfs merge=lfs -text\n';
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['scan.stl', scan],
      ['part.step', unnamed],
      ['notes.txt', 'mine\n'],
    ]);

    const { tree: recorded, objects } = cleanLargeObjects(tree);

    expect(readLfsPointer(recorded.get('scan.stl')!)).toStrictEqual(lfsPointerFor(scan).pointer);
    expect(objects.get(lfsPointerFor(scan).pointer.oid)).toBe(revisionTreeFiles(tree).get('scan.stl')?.content);
    /* No Tau block: neither the family nor the size adds a line. */
    expect(sameRecord(recorded, tree, 'part.step')).toBe(true);
    expect(decoder.decode(recorded.get('.gitattributes'))).toBe(attributes);
    expect(objects.size).toBe(1);
  });

  it('should keep a tree that names nothing as the same tree, and a pointer as itself', () => {
    const { bytes } = lfsPointerFor(new Uint8Array(64).fill(1));
    const plain = new ImmutableRevisionTree([
      ['big.bin', new Uint8Array(2 * 1024 * 1024)],
      ['part.step', 'solid part\n'],
      /* Tau's ignore block alone does not make a cut write attributes: `init` creates that file. */
      ['.gitignore', generatedIgnoreContent(undefined)],
    ]);
    const pointered = new ImmutableRevisionTree([
      ['.gitattributes', '*.bin filter=lfs\n'],
      ['a.bin', bytes],
    ]);

    expect(cleanLargeObjects(plain).tree).toBe(plain);
    expect(cleanLargeObjects(pointered).tree).toBe(pointered);
  });
});

describe('cleanLargeObjects with case folding (core.ignoreCase)', () => {
  it("writes the same block either way, and folds only the person's own patterns", () => {
    const shouted = new Uint8Array(64).fill(6);
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', `*.raw filter=lfs diff=lfs merge=lfs -text\n${tauBlock}`],
      ['PART.STEP', shouted],
      ['SCAN.RAW', 'raw\n'],
    ]);

    const folded = cleanLargeObjects(tree, { ignoreCase: true }).tree;
    const exact = cleanLargeObjects(tree).tree;

    expect(decoder.decode(folded.get('.gitattributes'))).toBe(decoder.decode(exact.get('.gitattributes')));
    expect(readLfsPointer(folded.get('PART.STEP')!)).toBeDefined();
    expect(readLfsPointer(exact.get('PART.STEP')!)).toBeDefined();
    /* The residual: a person's pattern matched only by case is a pointer only where the host folds case. */
    expect(readLfsPointer(folded.get('SCAN.RAW')!)).toBeDefined();
    expect(readLfsPointer(exact.get('SCAN.RAW')!)).toBeUndefined();
  });
});

describe('cleanLargeObjects over a parent that holds the pointer (X2 O6)', () => {
  const attributes = '*.bin filter=lfs diff=lfs merge=lfs -text\n';
  const listing = (tree: ImmutableRevisionTree) =>
    [...revisionTreeFiles(tree)].map(([path, { content }]) => ({ path, oid: blobOid(content, 'sha1') }));

  it('should not hash an unchanged large object as a blob', () => {
    const part = new Uint8Array(2 * 1024 * 1024).fill(9);
    const parent = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['part.bin', lfsPointerFor(part).bytes],
    ]);
    const basis = largeObjectBasisOf('sha1', listing(parent));
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['part.bin', part],
    ]);

    sha1Inputs.length = 0;
    const recorded = cleanLargeObjects(tree, { basis }).tree;

    expect(readLfsPointer(recorded.get('part.bin')!)).toStrictEqual(lfsPointerFor(part).pointer);
    expect(sha1Inputs.filter((length) => length >= part.byteLength)).toEqual([]);
  });

  it('should keep a merge’s first parent’s blob over a later parent’s pointer of the same content', () => {
    const part = new Uint8Array(2 * 1024 * 1024).fill(8);
    const first = new ImmutableRevisionTree([['part.bin', part]]);
    const second = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['part.bin', lfsPointerFor(part).bytes],
    ]);
    const merged = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['part.bin', part],
    ]);

    const blobFirst = cleanLargeObjects(merged, { basis: largeObjectBasisOf('sha1', listing(first), listing(second)) });
    const pointerFirst = cleanLargeObjects(merged, {
      basis: largeObjectBasisOf('sha1', listing(second), listing(first)),
    });

    expect(sameRecord(blobFirst.tree, merged, 'part.bin')).toBe(true);
    expect(readLfsPointer(pointerFirst.tree.get('part.bin')!)).toStrictEqual(lfsPointerFor(part).pointer);
  });

  it('should keep the blob a parent holds at a tracked path, where its pointer is asked first', () => {
    const part = new Uint8Array(2 * 1024 * 1024).fill(10);
    /* Recorded before the attributes tracked it: rule 13 keeps it a blob. */
    const parent = new ImmutableRevisionTree([['part.bin', part]]);
    const tree = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['part.bin', part],
    ]);

    const recorded = cleanLargeObjects(tree, { basis: largeObjectBasisOf('sha1', listing(parent)) });

    expect(sameRecord(recorded.tree, tree, 'part.bin')).toBe(true);
    expect(recorded.objects.size).toBe(0);
  });
});

describe('prepareLargeObjectHashes (X2 O7)', () => {
  const attributes = '*.bin filter=lfs diff=lfs merge=lfs -text\n';
  const fresh = (fill: number) => {
    const part = new Uint8Array(2 * 1024 * 1024).fill(fill);
    const large = new Uint8Array(512 * 1024).fill(fill);
    return {
      part,
      large,
      tree: new ImmutableRevisionTree([
        ['.gitattributes', attributes],
        ['part.bin', part],
        ['large.txt', large],
        ['small.txt', 'small\n'],
      ]),
    };
  };

  it('should digest a tracked file’s pointer and a large blob off the JS hasher, to the same answers', async () => {
    const { part, large, tree } = fresh(3);
    const expected = { pointer: lfsPointerFor(part).pointer, blob: blobOid(large, 'sha1') };
    /* The tree's own bytes, which the memos are keyed on. */
    const held = revisionTreeFiles(tree).get('large.txt')!.content;

    await prepareLargeObjectHashes(tree, { format: 'sha1', largeObjects: true });
    sha1Inputs.length = 0;
    sha256Inputs.length = 0;
    const recorded = cleanLargeObjects(tree).tree;

    expect(readLfsPointer(recorded.get('part.bin')!)).toStrictEqual(expected.pointer);
    expect(blobOid(held, 'sha1')).toBe(expected.blob);
    expect([...sha1Inputs, ...sha256Inputs].filter((length) => length >= large.byteLength)).toEqual([]);
  });

  it('should leave every digest to the JS hasher where WebCrypto is absent', async () => {
    const { part, tree } = fresh(4);

    await prepareLargeObjectHashes(tree, { format: 'sha1', largeObjects: true, subtle: false });
    sha256Inputs.length = 0;
    const recorded = cleanLargeObjects(tree).tree;

    expect(sha256Inputs).toEqual([part.byteLength]);
    expect(readLfsPointer(recorded.get('part.bin')!)?.size).toBe(part.byteLength);
  });

  it('should leave a file over the cap to the JS hasher, whose bytes WebCrypto would copy', async () => {
    const { part, tree } = fresh(6);
    const digested: number[] = [];
    const subtle: Pick<SubtleCrypto, 'digest'> = {
      digest: async (algorithm, data) => {
        digested.push((data as ArrayBufferView).byteLength);
        return crypto.subtle.digest(algorithm, data);
      },
    };

    await prepareLargeObjectHashes(tree, { format: 'sha1', largeObjects: true, subtle, maximumBytes: 1024 * 1024 });
    sha256Inputs.length = 0;
    cleanLargeObjects(tree);

    expect(digested.every((length) => length <= 1024 * 1024 + 64)).toBe(true);
    expect(digested).toHaveLength(1);
    expect(sha256Inputs).toEqual([part.byteLength]);
  });

  it('should leave a digest WebCrypto refuses to the JS hasher, to the same answers', async () => {
    const { part, large, tree } = fresh(7);
    const expected = { pointer: lfsPointerFor(part).pointer, blob: blobOid(Uint8Array.from(large), 'sha1') };
    const held = revisionTreeFiles(tree).get('large.txt')!.content;
    const refused: string[] = [];
    const subtle: Pick<SubtleCrypto, 'digest'> = {
      digest: async (algorithm) => {
        refused.push(typeof algorithm === 'string' ? algorithm : algorithm.name);
        throw new DOMException('The operation is not supported.', 'NotSupportedError');
      },
    };

    await prepareLargeObjectHashes(tree, { format: 'sha1', largeObjects: true, subtle });
    const recorded = cleanLargeObjects(tree).tree;

    expect(refused.toSorted()).toEqual(['SHA-1', 'SHA-256']);
    expect(readLfsPointer(recorded.get('part.bin')!)).toStrictEqual(expected.pointer);
    expect(blobOid(held, 'sha1')).toBe(expected.blob);
  });

  it('should keep the pointer a clean took while its digest was running', async () => {
    const { tree } = fresh(5);
    const digested = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const subtle: Pick<SubtleCrypto, 'digest'> = {
      digest: async (algorithm, data) => {
        reached.resolve();
        await digested.promise;
        return crypto.subtle.digest(algorithm, data);
      },
    };

    const preparing = prepareLargeObjectHashes(tree, { format: 'sha1', largeObjects: true, subtle });
    await reached.promise;
    const first = cleanLargeObjects(tree).tree;
    digested.resolve();
    await preparing;
    /* Another case folding, so the clean is not its cached answer: the pointer bytes are the memo's. */
    const second = cleanLargeObjects(tree, { ignoreCase: true }).tree;

    expect(sameRecord(first, second, 'part.bin')).toBe(true);
  });
});
