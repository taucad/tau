/**
 * A checkout's comparison from the trust table's rows (STO-25 E1b-3, the pure part): the tree id its files would
 * record, from the ids their rows hold and without reading a byte, and whether a checkout's answered row still
 * answers, with no tree built at all.
 *
 * Both are pure. The comparison in `revision-effects.ts` wires them (a later step): it takes the row path only where
 * the view has `trustedEntries`, measures what {@link treeIdFromEntries} names, and keeps what it answers with
 * `keepAnswered`. Neither is reached by any entry point until then.
 *
 * **One rule with the capture.** The tree id equals what a capture and the clean step reach over the same files
 * (`captureOpened`, then `recordedTree` and the checkout's tree-id memo): the same files left out (a temporary
 * sibling, a path the registry does not version, an ignored path, at any depth), each file's mode as the capture
 * gives it where the provider has none (the head's, else `100644`), and each large object as `cleanLargeObjects`
 * records it, decided from the ids alone (ruling 3): a small path's entry is the row's `blobOid`, a large path's the
 * blob of the LFS pointer built from its `sha256` and size. Where the ids cannot decide, it names the path instead of
 * guessing (ruling 20). A change to either rule moves both, and bumps `compareRulesRevision`.
 *
 * **What the wiring asserts (ruling 26).** The row path is taken only where the provider has no `getFileMode` (OPFS):
 * rows carry no mode, so a provider that reports one would answer a mode change no row records. The answered row's
 * `rules` fingerprint covers everything here that is not a row: the object format, the large-object policy
 * (`describePort().largeObjects`), `ignoreCase`, `compareRulesRevision` and the registry policy, as `compareRules`
 * digests them; a host's own opaque policy keeps no answered row. Its `entries` digest
 * ({@link answeredEntriesDigest}) is taken over the trust answer the tree id was computed from, once every path in it
 * is trusted (ruling 25).
 */
import type { AnsweredRow, FileMode, MeasuredFile, RowIds, TrustAnswer, TrustedEntry } from '@taucad/filesystem';
import { treeIdSchema } from '@taucad/project-core/checkout-id';
import { assertRootedPath } from '@taucad/utils/path';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import type { RevisionId } from '@taucad/project-core/revision-id';

import type { LargeObjectBasis } from '#lfs.js';
import { mayBeLfsPointerSize, readLfsPointer } from '#lfs.js';
import { digestHex } from '#object-hash.js';
import type { ObjectFormat } from '#object-hash.js';
import { parseTemporarySibling } from '#revision-temporary-sibling.js';
import { blobOid, createTreeIdMemo } from '#tree-id-memo.js';
import type { TreeEntryId, TreeIdMemo, TreeObject } from '#tree-id-memo.js';
import type { RevisionTreeListing, RevisionTreeListingExcept } from '#revision-port.js';
import {
  generatedGitattributesContent,
  generatedGitattributesPath,
  hasGeneratedAttributesBlock,
  isAttributesPath,
  isLargeObjectPath,
  largeObjectThresholdBytes,
  largeObjectVerdict,
  legacyBlockMatcher,
  repositoryLargeObjectMatcher,
} from '#workspace-config.js';

const textEncoder = new TextEncoder();
/* The attributes file is text a person may have hand-written; never fatal, as the clean step reads it. */
const textDecoder = new TextDecoder();

/**
 * What decides a checkout's tree beyond its files' ids: the store's object format, what a capture leaves out, the
 * modes it inherits, and, for a store that pointerises large objects, the clean step's inputs.
 *
 * @internal
 */
export type EntryTreeRules = Readonly<{
  /** The store's recorded object hash. A row's `blobOid` is a SHA-1 blob id, so it answers only a `sha1` store. */
  format: ObjectFormat;
  /**
   * Whether a capture leaves this path out: unversioned or ignored, as its walk asks of each directory and file. It
   * is asked of every ancestor directory too, as a walk that never descends into one does; a temporary sibling is
   * always left out.
   */
  exclude?: (path: string) => boolean;
  /** The mode a capture gives a path when the provider reports none: the head's; `100644` when this is `undefined`. */
  inheritedMode?: (path: string) => FileMode | undefined;
  /** Present exactly when the store pointerises large objects (`describePort().largeObjects`). */
  largeObjects?: Readonly<{
    /** The head's representation of each path (rule 13), as `largeObjectBasisFor` lists it; none for a first cut. */
    basis?: LargeObjectBasis | undefined;
    /** `core.ignoreCase`, as the store's attributes reading asks. */
    ignoreCase?: boolean | undefined;
  }>;
}>;

/**
 * The files to derive a tree id from: the trust rule's answer, what a measure found since, and the bytes the caller
 * already holds for some paths (an attributes file, or a large path that may hold a pointer).
 *
 * @internal
 */
export type EntryTreeInput = Readonly<{
  answer: TrustAnswer;
  /** Measures of paths the answer did not trust; one with no `stat` holds no file. They override the answer. */
  measured?: readonly MeasuredFile[];
  /** Bytes the caller holds for some files, as they are now: never written. */
  held?: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}>;

/**
 * The tree id, or what stands between the caller and it: paths whose ids must be measured (a measure returns both,
 * ruling 20) and paths whose bytes must be read and passed as `held` (an attributes file in a pointerising store, a
 * large path the size of a pointer, any file of a store whose format no row id is in).
 *
 * @internal
 */
export type EntryTreeId =
  | Readonly<{ treeId: TreeId; mustMeasure?: undefined; mustRead?: undefined }>
  | Readonly<{
      treeId?: undefined;
      mustMeasure: readonly string[];
      mustRead: readonly string[];
    }>;

/* One file as the derivation sees it. */
type EntryFile = Readonly<{
  size: number;
  ids: Partial<RowIds> | undefined;
  held: Uint8Array<ArrayBuffer> | undefined;
}>;

/* `undefined` is "the ids cannot tell": the path is named for a measure or a read instead. */
type Unknown = undefined;

/*
 * What an id or a verdict needs that the caller has not given: a measure (both ids, ruling 20) or the bytes. A need
 * asked speculatively is noted on a scratch and kept only where it decides the tree.
 */
type Needs = Readonly<{ measure: Set<string>; read: Set<string> }>;
const scratch = (): Needs => ({ measure: new Set(), read: new Set() });
const commit = (from: Needs, to: Needs): void => {
  for (const path of from.measure) {
    to.measure.add(path);
  }
  for (const path of from.read) {
    to.read.add(path);
  }
};
const unanswered = (needs: Needs): EntryTreeId => ({
  mustMeasure: [...needs.measure].toSorted(),
  mustRead: [...needs.read].toSorted(),
});

/**
 * The pointer bytes `lfsPointerFor` writes for content with this SHA-256 and size, built without the content.
 *
 * @param sha256 - Lowercase hexadecimal SHA-256 of the content.
 * @param size - Content length in bytes.
 * @returns The pointer's bytes.
 * @internal
 */
export const lfsPointerBytesOf = (sha256: string, size: number): Uint8Array<ArrayBuffer> =>
  textEncoder.encode(`version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${String(size)}\n`);

const sha1Pattern = /^[0-9a-f]{40}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

/* A view path of a file as a tree names it: relative, `/`-separated, with no empty, `.` or `..` segment. */
/* A path the capture's tree can hold (`assertRootedPath`), naming a file, never the root. */
const isTreePath = (path: string): boolean => {
  try {
    return path !== '' && assertRootedPath(path) === path;
  } catch {
    return false;
  }
};

/** The capture's own bound on the bytes one tree holds (`captureRevisionTree`'s `maximumTotalBytes` default). */
const maximumTotalBytes = 1024 * 1024 * 1024;

/* The files a capture would hold, by path, and the untrusted paths it would hold that only a measure can tell. */
const filesOf = (input: EntryTreeInput, rules: EntryTreeRules, needs: Needs): Map<string, EntryFile> => {
  const leftOut = (path: string): boolean =>
    parseTemporarySibling(path) !== undefined || rules.exclude?.(path) === true;
  /* As a walk that never descends into a directory it leaves out. */
  const excluded = (path: string): boolean => {
    for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
      if (leftOut(path.slice(0, at))) {
        return true;
      }
    }
    return leftOut(path);
  };
  const files = new Map<string, EntryFile>();
  const add = (path: string, size: number, ids: Partial<RowIds> | undefined): void => {
    if (!isTreePath(path)) {
      /* A path no capture holds as named: only a measure, and then the capture, can say what is there. */
      files.delete(path);
      needs.measure.add(path);
      return;
    }
    if (!excluded(path)) {
      files.set(path, { size, ids, held: input.held?.get(path) });
    }
  };
  for (const entry of input.answer.trusted) {
    add(entry.path, entry.size, entry.ids);
  }
  const measured = new Set<string>();
  for (const file of input.measured ?? []) {
    measured.add(file.path);
    files.delete(file.path);
    if (file.stat !== undefined) {
      add(file.path, file.stat.size, file.ids);
    }
  }
  for (const { path } of input.answer.untrusted) {
    if (!measured.has(path) && !excluded(path)) {
      needs.measure.add(path);
      files.delete(path);
      /* Every verdict reads the attributes: an untrusted attributes file is read with its measure, in the same answer. */
      if (rules.largeObjects !== undefined && isAttributesPath(path) && input.held?.has(path) !== true) {
        needs.read.add(path);
      }
    }
  }
  /* A file and a directory of one name: no disk holds both, so the rows are stale there and the paths are measured. */
  const directories = new Set<string>();
  for (const path of files.keys()) {
    for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
      directories.add(path.slice(0, at));
    }
  }
  const clashes = [...files.keys()].filter((path) => directories.has(path));
  /* Deleting the key being visited is safe in a Map's iteration. */
  for (const path of files.keys()) {
    if (clashes.some((clash) => path === clash || path.startsWith(`${clash}/`))) {
      needs.measure.add(path);
      files.delete(path);
    }
  }
  /* The capture refuses a tree over its bound: so does this, rather than answer a tree no capture reaches. */
  let total = 0;
  for (const { size } of files.values()) {
    total += size;
  }
  if (total > maximumTotalBytes) {
    throw new RangeError(`Revision tree capture exceeds maximumTotalBytes (${String(maximumTotalBytes)}).`);
  }
  return files;
};

/* The ids one file's entry can be built from, in the store's format, each `undefined` with its need noted. */
const idsOf = (format: ObjectFormat) => {
  /* The blob id of the file's own content: the row's, else the held bytes'. A row's blobOid is SHA-1, so a store in
   * another format takes the bytes. */
  const content = (path: string, file: EntryFile, need: Needs): string | Unknown => {
    if (format === 'sha1' && file.ids?.blobOid !== undefined && sha1Pattern.test(file.ids.blobOid)) {
      return file.ids.blobOid;
    }
    if (file.held !== undefined) {
      return blobOid(file.held, format);
    }
    (format === 'sha1' ? need.measure : need.read).add(path);
    return undefined;
  };
  /* The blob id of the file's LFS pointer, from its SHA-256 and size. */
  const pointer = (path: string, file: EntryFile, need: Needs): string | Unknown => {
    const rowSha256 = file.ids?.sha256;
    const sha256 =
      rowSha256 !== undefined && sha256Pattern.test(rowSha256)
        ? rowSha256
        : file.held === undefined
          ? undefined
          : digestHex('sha256', file.held);
    if (sha256 === undefined) {
      need.measure.add(path);
      return undefined;
    }
    return blobOid(lfsPointerBytesOf(sha256, file.size), format);
  };
  /* Whether the file's bytes are an LFS pointer, stored as themselves: only a pointer-sized file can be. */
  const isPointer = (path: string, file: EntryFile, need: Needs): boolean | Unknown => {
    if (!mayBeLfsPointerSize(file.size)) {
      return false;
    }
    if (file.held !== undefined) {
      return readLfsPointer(file.held) !== undefined;
    }
    need.read.add(path);
    return undefined;
  };
  return { content, pointer, isPointer };
};

type LargeObjectRules = NonNullable<EntryTreeRules['largeObjects']>;

/*
 * `cleanLargeObjects`'s rule over ids, three-valued: what each file is recorded as, and the root attributes text the
 * cut records. `undefined` wherever the ids cannot tell, with what would tell noted.
 */
const largeObjectRule = (
  files: ReadonlyMap<string, EntryFile>,
  options: Readonly<{
    format: ObjectFormat;
    largeObjects: LargeObjectRules;
    needs: Needs;
  }>,
) => {
  const { largeObjects, needs } = options;
  const ids = idsOf(options.format);
  /* What the parent held at a path, when this content is that very thing (the first held id either way of storing it
   * matches): `none` when neither. */
  const kept = (path: string, file: EntryFile, need: Needs): 'pointer' | 'blob' | 'none' | Unknown => {
    const held = largeObjects.basis?.blobs.get(path);
    if (held === undefined) {
      return 'none';
    }
    const local = scratch();
    const asBlob = ids.content(path, file, local);
    const asPointer = ids.pointer(path, file, local);
    for (const oid of held) {
      if (asBlob !== undefined && oid === asBlob) {
        return 'blob';
      }
      if (asPointer !== undefined && oid === asPointer) {
        return 'pointer';
      }
      if (asBlob === undefined || asPointer === undefined) {
        commit(local, need);
        /* Whether it is a pointer may decide next: a measure reads a file this small whole anyway. */
        ids.isPointer(path, file, need);
        return undefined;
      }
    }
    return 'none';
  };
  /* Whether the file is new or changed content a block may owe a line: not a pointer, and not what the parent held. */
  const newContent = (path: string, file: EntryFile): boolean | Unknown => {
    const local = scratch();
    const pointer = ids.isPointer(path, file, local);
    if (pointer === true) {
      return false;
    }
    const representation = kept(path, file, local);
    if (representation === 'blob' || representation === 'pointer') {
      return false;
    }
    if (representation === undefined || pointer === undefined) {
      commit(local, needs);
      return undefined;
    }
    return true;
  };
  /* The new or changed files the attributes owe a line, by this verdict, and those the ids cannot yet tell. */
  const owed = (verdict: (path: string) => boolean | undefined): Readonly<{ paths: string[]; unknown: string[] }> => {
    const paths: string[] = [];
    const unknown: string[] = [];
    for (const [path, file] of files) {
      if (
        !isAttributesPath(path) &&
        (isLargeObjectPath(path) || file.size >= largeObjectThresholdBytes) &&
        verdict(path) === undefined
      ) {
        const changed = newContent(path, file);
        if (changed !== false) {
          (changed === true ? paths : unknown).push(path);
        }
      }
    }
    return { paths, unknown };
  };
  /* Whether new or changed content sits under an older build's unescaped per-path line. */
  const legacyOwed = (existing: string | undefined): boolean | Unknown => {
    const legacy = legacyBlockMatcher(existing);
    let answer: boolean | Unknown = false;
    for (const [path, file] of legacy === undefined ? [] : files) {
      if (isAttributesPath(path) || legacy?.(path) !== true) {
        continue;
      }
      const changed = newContent(path, file);
      if (changed === true) {
        return true;
      }
      answer = changed === undefined ? undefined : answer;
    }
    return answer;
  };
  /*
   * The root attributes text the cut records: the block regenerated where a line is owed. Not `settled` while the ids
   * cannot tell what is owed; the text then lines what is owed so far, so the ids each such file needs under it are
   * named in the same answer (a file the ids cannot tell about is named already).
   */
  const attributesOf = (
    texts: ReadonlyMap<string, string>,
  ): Readonly<{ text: string | undefined; settled: boolean }> => {
    const existing = texts.get(generatedGitattributesPath);
    if (!hasGeneratedAttributesBlock(existing)) {
      return { text: existing, settled: true };
    }
    const legacy = legacyOwed(existing);
    const owedNow = legacy === true ? { paths: [], unknown: [] } : owed(largeObjectVerdict(texts));
    const settled = legacy !== undefined && owedNow.unknown.length === 0;
    if (legacy === false && owedNow.paths.length + owedNow.unknown.length === 0) {
      return { text: existing, settled };
    }
    const current = generatedGitattributesContent(existing);
    const untracked = owed(largeObjectVerdict(new Map([...texts, [generatedGitattributesPath, current]])));
    return {
      text: untracked.paths.length === 0 ? current : generatedGitattributesContent(current, untracked.paths),
      settled: settled && untracked.unknown.length === 0,
    };
  };
  return { kept, attributesOf, ids };
};

/* The attributes files' texts, from the bytes held: every verdict reads them, so each one not held is to be read. */
const attributeTexts = (files: ReadonlyMap<string, EntryFile>, needs: Needs): Map<string, string> => {
  const texts = new Map<string, string>();
  for (const [path, file] of files) {
    if (isAttributesPath(path)) {
      if (file.held === undefined) {
        needs.read.add(path);
      } else {
        texts.set(path, textDecoder.decode(file.held));
      }
    }
  }
  return texts;
};

/* Every file's tree entry in a store that pointerises, or `undefined` once anything is unknown. */
const largeObjectEntries = (
  files: ReadonlyMap<string, EntryFile>,
  options: Readonly<{ rules: EntryTreeRules; largeObjects: LargeObjectRules; needs: Needs }>,
): Map<string, TreeEntryId> | Unknown => {
  const { rules, largeObjects, needs } = options;
  const { format } = rules;
  const texts = attributeTexts(files, needs);
  const rule = largeObjectRule(files, { format, largeObjects, needs });
  const existing = texts.get(generatedGitattributesPath);
  /* Every verdict reads every attributes file. Until they are held, or while the block is undecided, the walk below
   * still runs under the attributes as they stand, to name in this one answer what each file's id needs. */
  const recorded = needs.read.size > 0 ? undefined : rule.attributesOf(texts);
  const attributes = recorded === undefined ? existing : recorded.text;
  const settled = recorded?.settled === true;
  if (attributes !== undefined) {
    texts.set(generatedGitattributesPath, attributes);
  }
  const matches = repositoryLargeObjectMatcher(texts, { ignoreCase: largeObjects.ignoreCase === true });
  /* One file's entry id: an attributes file as it is, or as the cut regenerates it; any other as it is wanted. */
  const entryOid = (path: string, file: EntryFile): string | Unknown => {
    if (path === generatedGitattributesPath && attributes !== existing) {
      return blobOid(textEncoder.encode(attributes ?? ''), format);
    }
    if (isAttributesPath(path)) {
      /* One not held is named to be read already, and its bytes give its id. */
      return file.held === undefined ? undefined : rule.ids.content(path, file, needs);
    }
    const representation = rule.kept(path, file, needs);
    const wanted = representation === 'none' ? (matches(path) ? 'pointer' : 'blob') : representation;
    if (wanted === undefined) {
      return undefined;
    }
    /* Content that is a pointer is stored as itself, its own blob: only a pointer wanted needs to know. */
    const pointer = wanted === 'pointer' ? rule.ids.isPointer(path, file, needs) : false;
    if (pointer === undefined) {
      return undefined;
    }
    return wanted === 'blob' || pointer ? rule.ids.content(path, file, needs) : rule.ids.pointer(path, file, needs);
  };
  const entries = new Map<string, TreeEntryId>();
  for (const [path, file] of files) {
    const oid = entryOid(path, file);
    if (oid !== undefined) {
      entries.set(path, { mode: rules.inheritedMode?.(path) ?? '100644', oid });
    }
  }
  return settled ? entries : undefined;
};

/**
 * The tree id a checkout's files would record, from their rows' ids, reading no bytes the caller does not hold
 * (STO-25 E1b-3). Every answered path must be a file now: the trust rule's trusted entries, plus each measure. Asked
 * again once what it names is measured and read, it answers or names more; it never guesses.
 *
 * @param input - The trust rule's answer, measures since, and bytes already held.
 * @param rules - The store's format, what a capture leaves out, inherited modes and the clean step's inputs.
 * @param memo - The checkout's tree-id memo, so an unchanged directory is not digested again.
 * @returns The tree id, or the paths to measure and to read before it can be answered.
 * @internal
 */
export const treeIdFromEntries = (
  input: EntryTreeInput,
  rules: EntryTreeRules,
  memo: TreeIdMemo = createTreeIdMemo(),
): EntryTreeId => {
  const needs: Needs = scratch();
  const files = filesOf(input, rules, needs);
  let entries: Map<string, TreeEntryId> | Unknown;
  if (rules.largeObjects === undefined) {
    const ids = idsOf(rules.format);
    entries = new Map();
    for (const [path, file] of files) {
      const oid = ids.content(path, file, needs);
      if (oid !== undefined) {
        entries.set(path, {
          mode: rules.inheritedMode?.(path) ?? '100644',
          oid,
        });
      }
    }
  } else {
    entries = largeObjectEntries(files, {
      rules,
      largeObjects: rules.largeObjects,
      needs,
    });
  }
  if (entries === undefined || needs.measure.size > 0 || needs.read.size > 0) {
    return unanswered(needs);
  }
  return {
    treeId: treeIdSchema.parse(memo.treeIdOfEntries(entries, rules.format)),
  };
};

/**
 * What a checkout is now, for an answered row to be held against: its id, head, the revision rules' fingerprint
 * (ruling 3), its ignore context, and the trust rule's answer for its root.
 *
 * @internal
 */
export type AnsweredNow = Readonly<{
  checkoutId: CheckoutId;
  head: RevisionId | undefined;
  rules: string;
  /** The ignore context; `undefined` where the port has none to compare, and then no answered row holds. */
  ignores: string | undefined;
  answer: TrustAnswer;
}>;

/**
 * The digest of the entries a tree id was computed from (ruling 25): SHA-256 over each trusted entry's path, size,
 * mtime and ids, and each untrusted `no-ids` path with its reason, sorted by path. A measure can record new content at
 * the same root version (ruling 19 stands, its premise does not), so the version alone cannot say an answered row's
 * entries are the current ones; this can. A `no-ids` path is in it too, so a row that gains ids, or one that loses
 * them, moves it without relying on how the rule orders its reasons.
 *
 * @param answer - The trust answer, as the rule reports it or as {@link answerAfterMeasures} completes it.
 * @returns Lowercase hexadecimal SHA-256.
 * @internal
 */
export const answeredEntriesDigest = (answer: Pick<TrustAnswer, 'trusted' | 'untrusted'>): string =>
  digestHex(
    'sha256',
    textEncoder.encode(
      JSON.stringify(
        [
          ...answer.trusted.map(({ path, size, mtimeMs, ids }): readonly unknown[] => [
            path,
            size,
            mtimeMs,
            ids.blobOid ?? null,
            ids.sha256 ?? null,
          ]),
          ...answer.untrusted.flatMap(
            ({ path, reason }): Array<readonly unknown[]> => (reason === 'no-ids' ? [[path, reason]] : []),
          ),
        ].toSorted(([left], [right]) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)),
      ),
    ),
  );

/**
 * The trust answer as it stands once its measures are recorded, which is what a later answer reports when nothing
 * moved: each recorded measure of a file a trusted entry at the answer's version (ruling 19), each measured path out of
 * the untrusted list. `undefined` when a measure was refused or found no file, or a path is still distrusted for a
 * reason other than `no-ids`: then no answered row can be kept from it.
 *
 * @param answer - The trust rule's answer the comparison started from.
 * @param measured - The measures it took.
 * @returns The completed answer, or `undefined`.
 * @internal
 */
export const answerAfterMeasures = (
  answer: TrustAnswer,
  measured: readonly MeasuredFile[],
): TrustAnswer | undefined => {
  const byPath = new Map(measured.map((file) => [file.path, file]));
  const trusted: TrustedEntry[] = answer.trusted.filter(({ path }) => !byPath.has(path));
  for (const file of measured) {
    if (!file.recorded || file.stat === undefined) {
      return undefined;
    }
    trusted.push({ path: file.path, ...file.stat, version: answer.version, ids: file.ids });
  }
  const untrusted = answer.untrusted.filter(({ path }) => !byPath.has(path));
  if (untrusted.some(({ reason }) => reason !== 'no-ids')) {
    return undefined;
  }
  return { ...answer, trusted, untrusted };
};

/* A tree id a comparison answered: a git tree object id, never the empty sentinel a stopped comparison returns. */
const answeredTreeId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * Whether a checkout's answered row still answers its comparison, so the comparison reads nothing and builds no tree
 * (STO-25 E1b-3): the same checkout, epoch, head, rules fingerprint and ignore context; the root's version still the
 * row's, so no row is newer (a measure does not raise it, ruling 19); and the stat compare clean, every path trusted
 * but for a current row that only lacks ids. A row from another epoch, a moved head, other rules, a newer row or any
 * path the rule distrusts does not hold.
 *
 * @param row - The checkout's answered row, as the table parsed it, or `undefined` when it has none.
 * @param now - The checkout as it is now.
 * @returns Whether the row's tree id is the comparison's answer.
 * @internal
 */
export const answeredHolds = (row: AnsweredRow | undefined, now: AnsweredNow): row is AnsweredRow => {
  if (row === undefined || !answeredTreeId.test(row.treeId)) {
    return false;
  }
  const { answer } = now;
  return (
    now.ignores !== undefined &&
    row.checkoutId === now.checkoutId &&
    row.epoch === answer.epoch &&
    row.head === now.head &&
    row.rules === now.rules &&
    row.ignores === now.ignores &&
    answer.version === row.version &&
    answer.trusted.every((entry) => entry.version <= row.version) &&
    answer.untrusted.every(({ reason }) => reason === 'no-ids') &&
    row.entries === answeredEntriesDigest(answer)
  );
};

/**
 * A guess at the head's files from the trust answer, only to recognise the head's subtrees equal to it (HL-M, ruling
 * 30): each trusted row as a `100644` file, its entry the row's `blobOid`, or the blob of the LFS pointer built from its
 * `sha256` where the store pointerises and the path looks large. A subtree whose id the head shares holds exactly
 * these entries, by hash equality; any other wrong guess only costs the tree objects read under it. `undefined` for a
 * store in any format but `sha1`, which no row id is in.
 *
 * @param answer - The trust rule's answer.
 * @param rules - The store's format, whether it pointerises, and paths to leave out of the guess.
 * @returns The candidate's entries by path, or `undefined` for no pruning.
 * @internal
 */
export const candidateEntries = (
  answer: Pick<TrustAnswer, 'trusted'>,
  rules: Readonly<{ format: ObjectFormat; largeObjects: boolean; exclude?: (path: string) => boolean }>,
): Map<string, TreeEntryId> | undefined => {
  if (rules.format !== 'sha1') {
    return undefined;
  }
  const entries = new Map<string, TreeEntryId>();
  for (const { path, size, ids } of answer.trusted) {
    const { sha256 } = ids;
    const pointer =
      rules.largeObjects &&
      !isAttributesPath(path) &&
      (isLargeObjectPath(path) || size >= largeObjectThresholdBytes) &&
      sha256 !== undefined &&
      sha256Pattern.test(sha256)
        ? sha256
        : undefined;
    const oid = pointer === undefined ? ids.blobOid : blobOid(lfsPointerBytesOf(pointer, size), 'sha1');
    if (oid !== undefined && sha1Pattern.test(oid) && isTreePath(path) && rules.exclude?.(path) !== true) {
      entries.set(path, { mode: '100644', oid });
    }
  }
  return entries;
};

/**
 * Every tree's id in a tree object graph by its directory path, `''` for the root: what `listTreeExcept` prunes by.
 *
 * @param root - The root tree object.
 * @returns Tree ids by directory path.
 * @internal
 */
export const subtreeIdsOf = (root: TreeObject): Map<string, string> => {
  const known = new Map<string, string>();
  const visit = (tree: TreeObject, prefix: string): void => {
    known.set(prefix, tree.oid);
    for (const entry of tree.entries) {
      if (entry.type === 'tree') {
        visit(entry.tree, prefix === '' ? entry.name : `${prefix}/${entry.name}`);
      }
    }
  };
  visit(root, '');
  return known;
};

/**
 * The head's exact listing from a pruned one: what `listTreeExcept` read, and the candidate's own entries under each
 * directory whose id the head shares. Path, blob id and mode only; no size.
 *
 * @param candidate - The entries the subtree ids were taken from.
 * @param listed - What the pruned listing read and which directories it found equal.
 * @returns The head's files by path, as `listTree` lists them.
 * @internal
 */
export const mergedListing = (
  candidate: ReadonlyMap<string, TreeEntryId>,
  listed: Pick<RevisionTreeListingExcept, 'entries' | 'same'>,
): Map<string, RevisionTreeListing> => {
  const listing = new Map(listed.entries.map((entry) => [entry.path, entry]));
  const same = new Set(listed.same);
  const shared = (path: string): boolean => {
    for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
      if (same.has(path.slice(0, at))) {
        return true;
      }
    }
    return same.has('');
  };
  /* Only checkout files, as `listTree` lists them: a candidate's symlink or gitlink under an equal tree is not one. */
  for (const [path, { oid, mode }] of candidate) {
    if (shared(path) && (mode === '100644' || mode === '100755')) {
      listing.set(path, { path, oid, mode });
    }
  }
  return listing;
};
