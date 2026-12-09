/**
 * Git LFS pointers, as bytes (A24, S35).
 *
 * A pointer is three lines of ASCII and a SHA-256 of the content — the whole
 * format — so Tau writes its own rather than shelling out to `git lfs clean`
 * for every blob. Two things follow, and both are the reason:
 *
 * - **Identity is the same on every host.** A tree containing a large object
 *   hashes identically in the browser and on a disk host, because the pointer
 *   that goes into the tree is computed from the content by this module and not
 *   by whichever engine happens to be installed. A `git lfs` binary that is
 *   present on one host and absent on another cannot move a `treeId` (I4).
 * - **The bytes are still git-lfs's.** The pointer this writes is byte-identical
 *   to `git lfs clean`'s, and the object is stored at the path git-lfs reads, so
 *   `git lfs push`, `git lfs pull` and a stock clone all work with no Tau code.
 *
 * The transport half — the batch API, the upload before the ref push — is
 * git-lfs's own on disk hosts and Tau's own in the browser (S49, W11). Nothing
 * here knows about a remote.
 */

import type { ImmutableRevisionTree } from '#algorithms/index.js';
import { adoptRevisionTree, revisionTreeFiles } from '#algorithms/revision-tree.js';
import type { RevisionTreeFile } from '#algorithms/revision-tree.js';

import { bytesToHex, digestHex } from '#object-hash.js';
import type { ObjectFormat } from '#object-hash.js';
import { blobOid, createBlobHashing, hasBlobOid } from '#tree-id-memo.js';
import {
  generatedGitattributesContent,
  generatedGitattributesPath,
  generatedIgnorePath,
  hasGeneratedAttributesBlock,
  hasGeneratedBlock,
  isAttributesPath,
  isLargeObjectPath,
  largeObjectThresholdBytes,
  largeObjectVerdict,
  legacyBlockMatcher,
  repositoryLargeObjectMatcher,
} from '#workspace-config.js';

/** One large object, as a tree entry names it. @public */
export type LfsPointer = Readonly<{
  /** Lowercase hexadecimal SHA-256 of the content. */
  oid: string;
  /** Content length in bytes. */
  size: number;
}>;

const specVersion = 'https://git-lfs.github.com/spec/v1';
const textEncoder = new TextEncoder();
/** Fatal: a pointer is ASCII, so content that is not valid UTF-8 is not one. */
const textDecoder = new TextDecoder('utf-8', { fatal: true });
/** The attributes file is text a person may have hand-written; never fatal. */
const decoder = new TextDecoder();
/**
 * A pointer is three short lines; anything longer is content.
 *
 * @internal
 */
export const maximumPointerBytes = 1024;

/**
 * The pointer bytes for one blob's content.
 *
 * @param content - The blob's real bytes.
 * @returns The pointer, and the text a tree entry carries in its place.
 * @public
 *
 * @example <caption>What goes into the tree</caption>
 * ```typescript
 * import { lfsPointerFor } from '@taucad/revisions';
 *
 * const { pointer, bytes } = lfsPointerFor(new Uint8Array(new ArrayBuffer(5_000_000)));
 * pointer.size; // 5000000
 * bytes.byteLength; // 128-ish: three lines of ASCII
 * ```
 */
export const lfsPointerFor = (
  content: Uint8Array<ArrayBuffer>,
): Readonly<{ pointer: LfsPointer; bytes: Uint8Array<ArrayBuffer> }> => {
  const pointer: LfsPointer = Object.freeze({ oid: digestHex('sha256', content), size: content.byteLength });
  return pointerWith(pointer);
};

const pointerWith = (pointer: LfsPointer): Readonly<{ pointer: LfsPointer; bytes: Uint8Array<ArrayBuffer> }> =>
  Object.freeze({
    pointer,
    bytes: textEncoder.encode(`version ${specVersion}\noid sha256:${pointer.oid}\nsize ${String(pointer.size)}\n`),
  });

/*
 * The pointer `readLfsPointer` accepts is fixed text around a 64-digit oid and
 * a one- to nineteen-digit size: 126 to 144 bytes.
 */
const pointerBytesWith = (sizeDigits: number): number =>
  `version ${specVersion}\noid sha256:${'0'.repeat(64)}\nsize ${'0'.repeat(sizeDigits)}\n`.length;
const smallestPointerBytes = pointerBytesWith(1);
const largestPointerBytes = pointerBytesWith(19);

/**
 * Whether a file of this many bytes (126 to 144) could be a pointer
 * {@link readLfsPointer} accepts, so a scan for placeholders reads only such
 * files (charter D4, I3).
 *
 * @internal
 * @param size - The file's size in bytes.
 * @returns `false` when no pointer has that size.
 */
export const mayBeLfsPointerSize = (size: number): boolean =>
  size >= smallestPointerBytes && size <= largestPointerBytes;

/**
 * Read one blob's content as a pointer, or report that it is content.
 *
 * @param content - Bytes as the store holds them.
 * @returns The pointer, or `undefined` when these bytes are the real thing.
 * @public
 */
export const readLfsPointer = (content: Uint8Array<ArrayBuffer>): LfsPointer | undefined => {
  if (content.byteLength > maximumPointerBytes) {
    return undefined;
  }
  let text: string;
  try {
    text = textDecoder.decode(content);
  } catch {
    return undefined;
  }
  /* The spec's own order and spelling: `version` first, then the keys sorted,
   * one space each. A file that merely mentions the spec URL is not a pointer. */
  const match = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([\da-f]{64})\nsize (\d{1,19})\n$/u.exec(
    text,
  );
  if (match === null) {
    return undefined;
  }
  return Object.freeze({ oid: match[1]!, size: Number(match[2]) });
};

/**
 * Where one large object lives, relative to the store's LFS root.
 *
 * git-lfs's own layout (`lfs/objects/<first two>/<next two>/<oid>`), so an
 * object Tau wrote is an object `git lfs push` uploads.
 *
 * @param oid - The pointer's object id.
 * @returns The store-relative path, with `/` separators.
 * @public
 */
export const lfsObjectPath = (oid: string): string => `lfs/objects/${oid.slice(0, 2)}/${oid.slice(2, 4)}/${oid}`;

/**
 * What a cut's parent recorded at each path, for the clean to keep (rule 13):
 * the blob id each path holds, from the parent's tree objects alone (a
 * `listTree`), so no blob is read. Whether that blob was the content itself or
 * its pointer is answered by hashing the content both ways. A cut with no
 * parent has none.
 *
 * @public
 */
export type LargeObjectBasis = Readonly<{
  format: ObjectFormat;
  /** Each path's blob id in every parent that holds it, first parent first. */
  blobs: ReadonlyMap<string, readonly string[]>;
}>;

/**
 * A cut's basis from its parents' tree listings, first parent first: a merge
 * keeps content that any parent holds, in that parent's representation.
 *
 * @param format - The store's object format.
 * @param listings - Each parent's files, as `listTree` lists them, in parent order.
 * @returns The basis.
 * @public
 */
export const largeObjectBasisOf = (
  format: ObjectFormat,
  ...listings: ReadonlyArray<Iterable<Readonly<{ path: string; oid: string }>>>
): LargeObjectBasis => {
  const blobs = new Map<string, string[]>();
  for (const listing of listings) {
    for (const { path, oid } of listing) {
      const held = blobs.get(path);
      if (held === undefined) {
        blobs.set(path, [oid]);
      } else if (!held.includes(oid)) {
        held.push(oid);
      }
    }
  }
  return Object.freeze({ format, blobs });
};

/** How one cut is cleaned: its parent's representation, and the host's case folding. @public */
export type CleanLargeObjectsOptions = Readonly<{
  /** The parent's entries: unchanged content keeps their representation (rule 13). */
  basis?: LargeObjectBasis | undefined;
  /** `core.ignoreCase`, on a native host whose repository asks for it. */
  ignoreCase?: boolean | undefined;
}>;

/**
 * One tree as a store records it, and the objects that go beside it.
 *
 * The rule, in one place because both legs must reach the same tree (I4/I5),
 * and derived from the tree and its parent alone, as stock Git derives it
 * (D16):
 *
 * - content unchanged from the parent keeps the parent's representation — a
 *   blob stays a blob and a pointer stays a pointer, whatever the attributes
 *   now say — because Git cleans only what is added, and never renormalizes
 *   on its own (rule 13);
 * - new or changed content is a pointer exactly where the tree's own
 *   `.gitattributes` files put it on `filter=lfs`;
 * - when the root attributes file carries Tau's well-formed block and a new
 *   or changed file is in a family (whatever its case) or at or above
 *   {@link largeObjectThresholdBytes} with no attributes line speaking for it,
 *   the cut regenerates that block in place — the current families, the
 *   per-path lines it holds, and a line for each such file (P15). A cut that
 *   adds no line leaves the block as it is. Size and family alone never
 *   pointerise: a stock clone smudges what its attributes name;
 * - a tree with no Tau block is the person's: no line is added and no
 *   attributes file is written;
 * - bytes that already *are* a pointer are stored as themselves.
 *
 * Pure: the objects come back for the caller's own store to write. They are
 * the tree's own bytes, shared rather than copied — a store writes them out
 * and must never write *into* them. A change that can move what it records
 * bumps `compareRulesRevision` (`compare-record.ts`).
 *
 * @param tree - The captured tree, with every file's real bytes.
 * @param options - The parent's basis, and case folding.
 * @returns The tree to record, and the large objects by their oid (read-only).
 * @public
 */
export const cleanLargeObjects = (
  tree: ImmutableRevisionTree,
  options: CleanLargeObjectsOptions = {},
): Readonly<{ tree: ImmutableRevisionTree; objects: ReadonlyMap<string, Uint8Array<ArrayBuffer>> }> => {
  /* One cut is cleaned twice: once by the I5 gate, to know the tree id it is
   * about to compare, and once by the port writing that exact tree. Both SHA-256
   * every large object in it, which on a project with one 5 MiB part file was
   * the whole cost of a save (L4). Keyed on the tree, which is immutable, and
   * on what else decides, so the second answer is the first one. */
  const key = `${options.ignoreCase === true ? 'i' : 's'}`;
  const byBasis = cleanedTrees.get(tree);
  const basisKey = options.basis ?? noBasis;
  const cached = byBasis?.get(basisKey)?.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const reading = { ignoreCase: options.ignoreCase === true };
  /* The tree's own records, uncopied: every file this leaves alone is shared
   * with the cleaned tree, so its blob id stays memoised across cuts (E3). */
  const files = revisionTreeFiles(tree);
  const texts = new Map(
    [...files].flatMap(([path, { content }]) => (isAttributesPath(path) ? [[path, decoder.decode(content)]] : [])),
  );
  /* What a parent held at a path, when this content is that very thing (rule 13): the first parent that
   * holds it as a blob or as its pointer decides. Asked only where it decides. A path the attributes track
   * asks for its pointer first (X2 O6): where the first parent holds that, it decides, and the content is
   * never hashed as a blob. The answer is the same either way. */
  const kept = (
    path: string,
    content: Uint8Array<ArrayBuffer>,
    pointerFirst = false,
  ): 'pointer' | 'blob' | undefined => {
    const held = options.basis?.blobs.get(path);
    if (held === undefined) {
      return undefined;
    }
    const { format } = options.basis!;
    if (pointerFirst && held[0] === blobOid(pointerOf(content).bytes, format)) {
      return 'pointer';
    }
    const asBlob = blobOid(content, format);
    for (const oid of held) {
      if (oid === asBlob) {
        return 'blob';
      }
      if (oid === blobOid(pointerOf(content).bytes, format)) {
        return 'pointer';
      }
    }
    return undefined;
  };
  const existing = texts.get(generatedGitattributesPath);
  let attributes = existing;
  if (hasGeneratedAttributesBlock(existing)) {
    /* A line is owed for a new or changed file in a family (whatever its
     * case) or over the threshold that no attributes line speaks for. A path
     * the person turned off LFS for keeps their verdict. */
    const owed = (verdict: (path: string) => boolean | undefined): string[] =>
      [...files]
        .filter(
          ([path, { content }]) =>
            !isAttributesPath(path) &&
            (isLargeObjectPath(path) || content.byteLength >= largeObjectThresholdBytes) &&
            verdict(path) === undefined &&
            readLfsPointer(content) === undefined &&
            kept(path, content) === undefined,
        )
        .map(([path]) => path);
    /* Asked case-sensitively on every host, so the block Tau writes is the same
     * text on both legs: a case-variant file gets its own line even where
     * `core.ignoreCase` would fold it onto a family. */
    /* An older build's unescaped per-path line no longer names its path as Git
     * reads it, so new or changed content there is owed the escaped line too;
     * an unchanged entry keeps its representation through the basis. */
    const legacy = legacyBlockMatcher(existing);
    const legacyOwed =
      legacy !== undefined &&
      [...files].some(
        ([path, { content }]) =>
          !isAttributesPath(path) &&
          legacy(path) &&
          readLfsPointer(content) === undefined &&
          kept(path, content) === undefined,
      );
    if (legacyOwed || owed(largeObjectVerdict(texts)).length > 0) {
      /* Only now is the block rewritten: the current families first, then a line for what they still leave out. */
      const current = generatedGitattributesContent(existing);
      const untracked = owed(largeObjectVerdict(new Map([...texts, [generatedGitattributesPath, current]])));
      attributes = untracked.length === 0 ? current : generatedGitattributesContent(current, untracked);
      texts.set(generatedGitattributesPath, attributes);
    }
  }
  const matches = repositoryLargeObjectMatcher(texts, reading);
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const cleaned = new Map(files);
  for (const [path, file] of files) {
    if (isAttributesPath(path) || readLfsPointer(file.content) !== undefined) {
      continue;
    }
    /* Unchanged content keeps the parent's representation; anything else, the attributes'. Every hash is memoised. */
    const tracked = matches(path);
    const wanted = kept(path, file.content, tracked) ?? (tracked ? 'pointer' : 'blob');
    if (wanted === 'blob') {
      continue;
    }
    const { oid, bytes } = pointerOf(file.content);
    /* The tree's own bytes, not a copy: the result is cached for as long as
     * the tree lives, so a copy held every large export twice and cost a
     * whole copy per gate (review finding 7). Both stores only write them out. */
    objects.set(oid, file.content);
    cleaned.set(path, Object.freeze({ content: bytes, mode: file.mode }));
  }
  if (attributes !== undefined && attributes !== existing) {
    cleaned.set(
      generatedGitattributesPath,
      Object.freeze({
        content: attributesBytesOf(attributes),
        mode: files.get(generatedGitattributesPath)?.mode ?? '100644',
      }),
    );
  }
  const recorded = Object.freeze({
    tree: objects.size === 0 && attributes === existing ? tree : adoptRevisionTree(cleaned),
    objects,
  });
  const perBasis = byBasis ?? new WeakMap<LargeObjectBasis, Map<string, CleanedTree>>();
  const perKey = perBasis.get(basisKey) ?? new Map<string, CleanedTree>();
  perKey.set(key, recorded);
  perBasis.set(basisKey, perKey);
  cleanedTrees.set(tree, perBasis);
  return recorded;
};

type CleanedTree = Readonly<{ tree: ImmutableRevisionTree; objects: ReadonlyMap<string, Uint8Array<ArrayBuffer>> }>;
/* The basis key of a cut with no parent. */
const noBasis: LargeObjectBasis = Object.freeze({ format: 'sha1', blobs: new Map<string, readonly string[]>() });
/** Cleaned cuts, held only while their caller still holds the tree, by basis and case folding. */
const cleanedTrees = new WeakMap<ImmutableRevisionTree, WeakMap<LargeObjectBasis, Map<string, CleanedTree>>>();

/**
 * The pointer for one large file's bytes, computed once per shared buffer (E2).
 *
 * Keyed on the bytes a tree holds, which every later cut of an unchanged file
 * shares, so a 5 MiB export is SHA-256'd when it changes and never again. The
 * pointer bytes are shared too, so their blob id is memoised as well (E3).
 *
 * @param content - Bytes a tree holds, never written.
 * @returns The pointer's oid and its bytes, shared by every caller.
 */
const pointerOf = (content: Uint8Array<ArrayBuffer>): Readonly<{ oid: string; bytes: Uint8Array<ArrayBuffer> }> => {
  let held = pointers.get(content);
  if (held === undefined) {
    const { pointer, bytes } = lfsPointerFor(content);
    held = Object.freeze({ oid: pointer.oid, bytes });
    pointers.set(content, held);
  }
  return held;
};

const pointers = new WeakMap<Uint8Array<ArrayBuffer>, Readonly<{ oid: string; bytes: Uint8Array<ArrayBuffer> }>>();

/* A file at most this large is left to the JS hasher, as `createBlobHashing` leaves it. */
const inPlaceBytes = 64 * 1024;
/*
 * A file over this is left to the JS hasher too: WebCrypto digests a copy of its bytes (a blob id frames one
 * more), held beside the capture's own, where the JS hasher holds none. 64 MiB keeps the copies transient.
 */
const webCryptoMaximumBytes = 64 * 1024 * 1024;

/**
 * The digests a clean and a tree id will ask of a tree's large files, taken
 * ahead of them through WebCrypto (X2 O7): the pointer of each file the
 * attributes track, and the blob id of every other. They land in the memos
 * {@link cleanLargeObjects} and the tree id read, so those find them; where
 * WebCrypto is absent or refuses one, that digest is left to them, in JS.
 * The digests are the same either way. A file over 64 MiB is left to them
 * as well, so a digest's copy of its bytes stays bounded.
 *
 * @internal
 * @param tree - The captured tree.
 * @param options - The store's object format, whether it pointerises, case folding, and the digest to use.
 * @returns Once every digest it could take is memoised.
 */
export const prepareLargeObjectHashes = async (
  tree: ImmutableRevisionTree,
  options: Readonly<{
    format: ObjectFormat;
    largeObjects: boolean;
    ignoreCase?: boolean | undefined;
    subtle?: Pick<SubtleCrypto, 'digest'> | false | undefined;
    /** The largest file WebCrypto digests; 64 MiB unless a test asks for less. */
    maximumBytes?: number | undefined;
  }>,
): Promise<void> => {
  const maximumBytes = options.maximumBytes ?? webCryptoMaximumBytes;
  const subtle = options.subtle ?? (globalThis as { crypto?: Crypto }).crypto?.subtle ?? false;
  if (subtle === false) {
    return;
  }
  const files = revisionTreeFiles(tree);
  const tracks = options.largeObjects
    ? repositoryLargeObjectMatcher(
        new Map(
          [...files].flatMap(([path, { content }]) =>
            isAttributesPath(path) ? [[path, decoder.decode(content)] as const] : [],
          ),
        ),
        { ignoreCase: options.ignoreCase === true },
      )
    : () => false;
  const hashing = createBlobHashing(subtle);
  for (const [path, { content }] of files) {
    if (content.byteLength <= inPlaceBytes || content.byteLength > maximumBytes || isAttributesPath(path)) {
      continue;
    }
    if (!tracks(path)) {
      if (!hasBlobOid(content, options.format)) {
        // oxlint-disable-next-line no-await-in-loop -- one digest at a time, paced by the hashing.
        await hashing.blobOid(content, options.format);
      }
      continue;
    }
    if (pointers.has(content)) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one digest at a time, off this thread.
      const oid = bytesToHex(new Uint8Array(await subtle.digest('SHA-256', content)));
      /* A clean that took the pointer meanwhile keeps its bytes, and the blob id memoised on them. */
      if (!pointers.has(content)) {
        const { bytes } = pointerWith(Object.freeze({ oid, size: content.byteLength }));
        pointers.set(content, Object.freeze({ oid, bytes }));
      }
    } catch {
      /* A digest WebCrypto refuses is the clean's own, in JS. */
    }
  }
};

/*
 * The generated attributes block's last bytes, so an unchanged block keeps one
 * identity — and one memoised blob id — across cuts.
 *
 * ponytail: one slot; two projects alternating in one process re-hash a few
 * hundred bytes. A map keyed on the text if that ever shows up.
 */
let attributesBytes: Readonly<{ text: string; bytes: Uint8Array<ArrayBuffer> }> | undefined;
const attributesBytesOf = (text: string): Uint8Array<ArrayBuffer> => {
  if (attributesBytes?.text !== text) {
    attributesBytes = { text, bytes: textEncoder.encode(text) };
  }
  return attributesBytes.bytes;
};

/**
 * The captured tree with Tau's attributes file, where the tree owes one (A4).
 *
 * A tree owes the file when its root ignore file carries Tau's block and it
 * has no root attributes file: a project Tau created, before its first save,
 * or one an older build created without it (DEF-W22-1). Opening a project
 * writes nothing in the tracked tree (I4), so the file arrives with the first
 * revision that records something else, and the caller writes its live copy
 * in that same mint. A tree with no Tau ignore block is the person's (D16),
 * and one that already has the file keeps it as it is.
 *
 * @param tree - The captured tree.
 * @returns The tree with the generated attributes file, or `undefined` when nothing is owed.
 */
export const withOwedAttributes = (tree: ImmutableRevisionTree): ImmutableRevisionTree | undefined => {
  const files = revisionTreeFiles(tree);
  const ignore = files.get(generatedIgnorePath);
  if (
    files.has(generatedGitattributesPath) ||
    ignore === undefined ||
    !hasGeneratedBlock(decoder.decode(ignore.content))
  ) {
    return undefined;
  }
  const attributes: RevisionTreeFile = Object.freeze({
    content: attributesBytesOf(generatedGitattributesContent(undefined)),
    mode: '100644',
  });
  return adoptRevisionTree(new Map([...files, [generatedGitattributesPath, attributes]]));
};
