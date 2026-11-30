/**
 * The cold open (charter D8): a project's heads read from the hosted store's
 * catalogue, never through `upload-pack` and never as whole packs.
 *
 * 1. One catalogue request names the refs of the families the sync policy
 *    asks for (heads and tags by default; chats only when asked; ops never),
 *    each head's listing, and every live pack with its stored `.idx`.
 * 2. Each pack's `.idx` is read whole and checked against its trailer; the
 *    pack itself is read only by Range ({@link openRemotePack}).
 * 3. Each head's commit, its trees level by level, and the blobs its listing
 *    names are read in coalesced waves — the listed blobs while the trees are
 *    walked, each batch while the one before it is kept — and kept in local
 *    packs of at most the repack ceiling, indexed from what was written (no
 *    `indexPack`), each whole entry with the deflated bytes it was read as.
 *    What is known before any of it is read — the tips, each listing's trees
 *    (their ids hashed from its entries) and blobs, and their delta bases —
 *    is read ahead under a byte budget, so those waves wait on no round trip
 *    of their own.
 * 4. Older history stays on the server: the heads' commits are the store's
 *    shallow boundary, the store reads history through by Range while the
 *    catalogue's links last, and a later fetch brings what is new.
 *
 * Anything that is not a whole, current catalogue — a 404 where the hosted
 * store is not served this way, an incomplete catalogue, a link that fails —
 * answers `undefined`, and the caller fetches over smart HTTP as before.
 *
 * @module
 */

import { workerTimings } from '@taucad/filesystem';
import type { ComputeWorker } from '#compute-worker/compute-worker.js';
import { frameObject } from '#git-objects.js';
import { concatBytes, hexToBytes } from '#object-hash.js';
import type { ObjectSource, ObjectStore } from '#object-store/object-store.js';
import { openRemotePack } from '#object-store/remote-pack.js';
import type { ReadAhead, RemotePack, RemotePackCounters } from '#object-store/remote-pack.js';
import { readTreeEntries } from '#object-store/tree-codec.js';
import type { CopiedObject, StoredObject } from '#pack-reader/pack-reader.js';

/** The ref families a catalogue answers; ops are never among them. */
export type CatalogueFamily = 'heads' | 'tags' | 'chats';

const familyPrefixes: Readonly<Record<CatalogueFamily, string>> = {
  heads: 'refs/heads/',
  tags: 'refs/tags/',
  chats: 'refs/tau/chats/',
};

type Link = Readonly<{ href: string; bytes: number }>;

/** The hosted store's catalogue, as `GET /v1/projects/:id/git/catalogue` answers it (format 1). */
export type Catalogue = Readonly<{
  format: 1;
  generation: number;
  refs: ReadonlyArray<Readonly<{ ref: string; oid: string; peeled?: string }>>;
  listings: ReadonlyArray<Readonly<{ commit: string }> & Link>;
  packs: ReadonlyArray<Readonly<{ key: string; bytes: number; index: Link; pack: Link }>>;
  complete: boolean;
  expiresAt: number;
}>;

/** One file of a head listing. */
export type ListingEntry = Readonly<{
  mode: string;
  oid: string;
  /** `undefined` for a submodule. */
  size: number | undefined;
  /** The LFS object a pointer blob names. */
  lfs?: Readonly<{ oid: string; size: number }>;
  path: string;
}>;

/** A head listing: the commit, its tree and every file under it. */
export type HeadListing = Readonly<{ commit: string; tree: string; entries: readonly ListingEntry[] }>;

const unescapePath = (escaped: string): string =>
  escaped.replaceAll(/\\([\\tnr])/gu, (_match, code: string) => ({ t: '\t', n: '\n', r: '\r' })[code] ?? '\\');

/**
 * Read a head listing's text (format 1, already gunzipped).
 *
 * @param text - The listing.
 * @returns Its commit, tree and entries.
 * @throws TypeError when the text is not a format-1 listing.
 */
export const parseHeadListing = (text: string): HeadListing => {
  const [header = '', ...lines] = text.split('\n');
  const [magic, format, commit = '', tree = ''] = header.split('\t');
  if (magic !== 'tau-head-listing' || format !== '1') {
    throw new TypeError('The head listing is not one this client reads.');
  }
  const entries = lines
    .filter((line) => line !== '')
    .map((line): ListingEntry => {
      const fields = line.split('\t');
      if (fields.length !== 6) {
        throw new TypeError('A head listing line does not have six fields.');
      }
      const [mode, oid, size, lfsOid, lfsSize, path] = fields as [string, string, string, string, string, string];
      return {
        mode,
        oid,
        size: size === '-' ? undefined : Number(size),
        ...(lfsOid === '' ? {} : { lfs: { oid: lfsOid, size: Number(lfsSize) } }),
        path: unescapePath(path),
      };
    });
  return { commit, tree, entries };
};

/** What a cold open cost, for the S1 gates. */
export type ColdOpenReport = Readonly<{
  /** The catalogue request: always 1. */
  catalogueReads: number;
  /** Stored `.idx` files read whole. */
  indexReads: number;
  /** Head listings read. */
  listingReads: number;
  /** Objects kept in local packs. */
  imported: number;
  /** Local packs written. */
  packsWritten: number;
  /** Range reads of packs, summed over packs. */
  ranges: RemotePackCounters;
  /** The most trees, commits and tags held with their bytes while they waited to be kept: at most one batch. */
  staged: Readonly<{ objects: number; bytes: number }>;
  /**
   * Listings whose trees were hashed to the root tree they name (their trees
   * read ahead), and those that hashed to another or did not hash (their trees
   * read as the walk reaches them).
   */
  listingTrees: Readonly<{ matched: number; missed: number }>;
}>;

/** A cold open that took: the refs it brought, and what it cost. */
export type ColdOpenResult = Readonly<{
  refs: ReadonlyMap<string, string>;
  listings: readonly HeadListing[];
  /**
   * The commits brought without their history: the store's shallow
   * boundary, which the caller records so that the store never claims a
   * history it does not hold.
   */
  shallow: readonly string[];
  report: ColdOpenReport;
}>;

/** How to reach the catalogue and the files it links. */
export type ColdOpenOptions = Readonly<{
  /** The catalogue's URL, without its query. */
  catalogueUrl: string;
  /** The families to ask for; heads and tags by default. */
  families?: readonly CatalogueFamily[];
  /** The API's fetch: the session cookie goes with it. */
  fetch: typeof globalThis.fetch;
  /** The files host's fetch: links carry their own signature, so no credential goes with it. */
  filesFetch?: typeof globalThis.fetch;
  store: ObjectStore;
  compute: ComputeWorker;
  /** Object bytes read per wave; 16 MiB by default. */
  batchBytes?: number;
  /** Objects read per wave, whatever their size; 2048 by default. */
  batchObjects?: number;
  /**
   * Stored bytes read ahead of the walk: the tips, each listing's trees and
   * blobs, and their delta bases, held until the open ends; 32 MiB by
   * default, 0 for none.
   */
  readAheadBytes?: number;
  signal?: AbortSignal;
}>;

const isCatalogue = (value: unknown): value is Catalogue => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<Catalogue>;
  return (
    candidate.format === 1 &&
    Array.isArray(candidate.refs) &&
    Array.isArray(candidate.listings) &&
    Array.isArray(candidate.packs) &&
    typeof candidate.complete === 'boolean'
  );
};

/* Every remote pack read as one source: each object from the first pack that holds it. */
const sourceOver = (
  packs: readonly RemotePack[],
): ObjectSource & Readonly<{ readMany: (oids: Iterable<string>) => Promise<Map<string, CopiedObject>> }> =>
  Object.freeze({
    readMany: async (oids: Iterable<string>): Promise<Map<string, CopiedObject>> => {
      const found = new Map<string, CopiedObject>();
      let missing = [...new Set(oids)];
      for (const pack of packs) {
        if (missing.length === 0) {
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- one pack's waves at a time keeps the held ranges bounded.
        for (const [oid, object] of await pack.readMany(missing)) {
          found.set(oid, object);
        }
        missing = missing.filter((oid) => !found.has(oid));
      }
      return found;
    },
  });

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/* A directory of a listing: its files' entries and its subdirectories. */
type ListedDirectory = {
  files: Array<Readonly<{ name: string; mode: string; oid: string }>>;
  dirs: Map<string, ListedDirectory>;
};

/* Git's entry order: byte-wise by name, a directory sorting as `name/`. */
const byGitOrder = (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): number => {
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    if (left[at] !== right[at]) {
      return left[at]! - right[at]!;
    }
  }
  return left.length - right.length;
};

/*
 * The ids of a listing's trees, hashed from its entries as git writes them,
 * shallowest first: what the walk will ask for, known before any tree is
 * read. Best effort: `undefined` for a listing that does not hash to the root
 * tree it names (a mode not spelled as stored, an id that is not hex), whose
 * trees are then read as the walk reaches them. Every tree read is still
 * checked against its id.
 */
const listedTrees = async (listing: HeadListing, compute: ComputeWorker): Promise<string[] | undefined> => {
  try {
    const root: ListedDirectory = { files: [], dirs: new Map() };
    for (const entry of listing.entries) {
      const segments = entry.path.split('/');
      let directory = root;
      for (const segment of segments.slice(0, -1)) {
        let child = directory.dirs.get(segment);
        if (child === undefined) {
          child = { files: [], dirs: new Map() };
          directory.dirs.set(segment, child);
        }
        directory = child;
      }
      directory.files.push({ name: segments.at(-1)!, mode: entry.mode, oid: entry.oid });
    }
    const levels: string[][] = [];
    const hash = async (directory: ListedDirectory, depth: number): Promise<string> => {
      const directories = await Promise.all(
        [...directory.dirs].map(async ([name, child]) => ({
          name,
          mode: '40000',
          oid: await hash(child, depth + 1),
          key: textEncoder.encode(`${name}/`),
        })),
      );
      const entries = [
        ...directory.files.map((file) => ({ ...file, key: textEncoder.encode(file.name) })),
        ...directories,
      ].sort((left, right) => byGitOrder(left.key, right.key));
      const body = concatBytes(
        ...entries.map((entry) =>
          concatBytes(textEncoder.encode(`${entry.mode} ${entry.name}\0`), hexToBytes(entry.oid)),
        ),
      );
      const oid = await compute.sha1(frameObject('tree', body));
      (levels[depth] ??= []).push(oid);
      return oid;
    };
    return (await hash(root, 0)) === listing.tree ? levels.flat() : undefined;
  } catch {
    return undefined;
  }
};

/* The tree under a commit's body. */
const treeOf = (commit: StoredObject): string | undefined =>
  /^tree ([\da-f]{40})$/mu.exec(textDecoder.decode(commit.data))?.[1];

/* The parents a commit's header names. */
const parentsOf = (commit: StoredObject): string[] => {
  const [header = ''] = textDecoder.decode(commit.data).split('\n\n', 1);
  return [...header.matchAll(/^parent ([\da-f]{40})$/gmu)].map((match) => match[1]!);
};

/* The object a tag's body names. */
const taggedOf = (tag: StoredObject): string | undefined =>
  /^object ([\da-f]{40})$/mu.exec(textDecoder.decode(tag.data))?.[1];

/* A tree's entries, from bytes already read. */
const entriesOf = async (
  oid: string,
  tree: StoredObject,
): Promise<ReadonlyArray<Readonly<{ type: string; oid: string }>>> =>
  (await readTreeEntries({ read: async () => tree }, oid)) ?? [];

/*
 * Ids in batches of at most `batchBytes` by their known size and at most
 * `batchObjects` ids: a size nothing knows still counts against the second.
 */
const batchesOf = (
  oids: readonly string[],
  sizeOf: (oid: string) => number,
  limits: Readonly<{ batchBytes: number; batchObjects: number }>,
): string[][] => {
  const batches: string[][] = [];
  let bytes = 0;
  for (const oid of oids) {
    const size = sizeOf(oid);
    const last = batches.at(-1);
    if (last === undefined || bytes + size > limits.batchBytes || last.length >= limits.batchObjects) {
      batches.push([oid]);
      bytes = size;
    } else {
      last.push(oid);
      bytes += size;
    }
  }
  return batches;
};

/*
 * Objects read but not kept yet, each with the ids it names (a tree's
 * subtrees, a commit's tree and parents, a tag's object). Blobs are kept as
 * they are read; everything else waits here, so that nothing is kept before
 * what it names: then a held tree or commit proves its closure is held, and a
 * walk that stops at one — this import's retry, a fetch that drops a held tip
 * from its wants — never stops short of a missing object.
 *
 * At most one batch's objects and bytes wait here with their bytes: past that
 * bound an object waits by its id and what it names alone, and is read again
 * when it is kept, so a walk of a long history holds its ids, as its `seen`
 * set does, and never its bytes.
 */
type Stage = Readonly<{
  entries: Map<string, { object: CopiedObject | undefined; names: readonly string[] }>;
  held: { objects: number; bytes: number };
  peak: { objects: number; bytes: number };
}>;

/* How an import reads, keeps and bounds what it reads. */
type Importer = Readonly<{
  store: ObjectStore;
  compute: ComputeWorker;
  /* Reads every one of `oids`, each checked against its id, or throws. */
  readAll: (oids: readonly string[]) => Promise<Map<string, CopiedObject>>;
  /* A whole entry's deflated body is kept as it is: it inflated to the checked object. */
  keep: (objects: ReadonlyMap<string, CopiedObject>) => Promise<void>;
  sizeOf: (oid: string) => number;
  /* Fetch `oids` and their bases ahead of the reads that want them, in order while the budget lasts. */
  readAhead: (oids: readonly string[]) => ReadAhead;
  /* Listings whose trees hashed to their root, and those that did not. */
  listingTrees: { matched: number; missed: number };
  limits: Readonly<{ batchBytes: number; batchObjects: number }>;
  stage: Stage;
  /* Set once either side of an import running side by side fails: the other reads and keeps nothing more. */
  halt: { stopped: boolean };
}>;

/* The side of an import that stopped because the other side failed; the other side's failure is what is told. */
class ImportStopped extends Error {
  public constructor() {
    super('The import stopped: a step beside it failed.');
    this.name = 'ImportStopped';
  }
}

/* Throw when the import has stopped, before a batch or a level is read or kept. */
const checkGoing = (importer: Importer): void => {
  if (importer.halt.stopped) {
    throw new ImportStopped();
  }
};

/* Stage one object, with its bytes while they fit the bound and by its id past it. */
const stageObject = (
  importer: Importer,
  oid: string,
  staged: Readonly<{ object: CopiedObject; names: readonly string[] }>,
): void => {
  const { stage, limits } = importer;
  const { names } = staged;
  if (stage.entries.has(oid)) {
    return;
  }
  /*
   * Held with the deflated body it was read as, so it is kept as those bytes and not deflated again: a read hands
   * that body over as its own bytes, never a view that pins the Range read behind it. Both count against the bound.
   */
  const { type, data, compressed } = staged.object;
  const object: CopiedObject = compressed === undefined ? { type, data } : { type, data, compressed };
  const bytes = data.byteLength + (compressed?.byteLength ?? 0);
  const fits = stage.held.objects < limits.batchObjects && stage.held.bytes + bytes <= limits.batchBytes;
  stage.entries.set(oid, { object: fits ? object : undefined, names });
  if (fits) {
    stage.held.objects += 1;
    stage.held.bytes += bytes;
    stage.peak.objects = Math.max(stage.peak.objects, stage.held.objects);
    stage.peak.bytes = Math.max(stage.peak.bytes, stage.held.bytes);
  }
};

/* Read `oids` a bounded batch at a time, and hand each batch on before the next is read. */
const readBatches = async (
  oids: readonly string[],
  importer: Importer,
  each: (objects: ReadonlyMap<string, CopiedObject>) => Promise<void>,
): Promise<void> => {
  for (const batch of batchesOf(oids, importer.sizeOf, importer.limits)) {
    checkGoing(importer);
    // oxlint-disable-next-line no-await-in-loop -- one batch held at a time.
    const objects = await importer.readAll(batch);
    // oxlint-disable-next-line no-await-in-loop -- handed on before the next batch is read.
    await each(objects);
  }
};

/*
 * Read `oids` a bounded batch at a time and keep each batch, the next batch
 * read while the last one is kept: at most two batches are held, one landing
 * and one being kept, and batches are kept in order, one at a time.
 */
const keepBatches = async (oids: readonly string[], importer: Importer): Promise<void> => {
  /* The keep in flight never rejects: its failure is held here, handled from the moment it starts, and thrown at the
   * next await of it, so a keep that fails while the next batch is read is never an unhandled rejection. */
  let keeping: Promise<void> | undefined;
  let keepFailed: Readonly<{ error: unknown }> | undefined;
  const keepHeld = async (objects: ReadonlyMap<string, CopiedObject>): Promise<void> => {
    try {
      await importer.keep(objects);
    } catch (error) {
      keepFailed ??= { error };
    }
  };
  const kept = async (): Promise<void> => {
    await keeping;
    if (keepFailed !== undefined) {
      throw keepFailed.error;
    }
  };
  try {
    for (const batch of batchesOf(oids, importer.sizeOf, importer.limits)) {
      checkGoing(importer);
      // oxlint-disable-next-line no-await-in-loop -- one batch read while the batch before it is kept.
      const objects = await importer.readAll(batch);
      // oxlint-disable-next-line no-await-in-loop -- a batch is kept only once the one before it is.
      await kept();
      checkGoing(importer);
      keeping = keepHeld(objects);
    }
    await kept();
  } catch (error) {
    /* A read that failed while a batch was being kept waits for that keep: nothing runs on after the import. */
    await keeping;
    throw error;
  }
};

/*
 * Both run side by side; the first to fail stops the other before its next
 * batch or level, both settle, and that first failure is thrown.
 */
const bothSettled = async (
  importer: Importer,
  left: () => Promise<void>,
  right: () => Promise<void>,
): Promise<void> => {
  let failed: Readonly<{ error: unknown }> | undefined;
  const side = async (run: () => Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof ImportStopped)) {
        failed ??= { error };
      }
      importer.halt.stopped = true;
    }
  };
  await Promise.all([side(left), side(right)]);
  if (failed !== undefined) {
    throw failed.error;
  }
};

/*
 * The staged ids, each after the staged ones it names: depth first from each
 * id not reached yet. Ids are hashes of what they name, so there is no cycle.
 */
const stagedOrder = (staged: Stage['entries']): string[] => {
  const order: string[] = [];
  const visited = new Set<string>();
  const stack: Array<{ oid: string; next: number }> = [];
  for (const root of staged.keys()) {
    if (!visited.has(root)) {
      visited.add(root);
      stack.push({ oid: root, next: 0 });
    }
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const child = staged.get(top.oid)?.names[top.next];
      top.next += 1;
      if (child === undefined) {
        stack.pop();
        order.push(top.oid);
      } else if (staged.has(child) && !visited.has(child)) {
        visited.add(child);
        stack.push({ oid: child, next: 0 });
      }
    }
  }
  return order;
};

/*
 * Keep what was staged, everything an object names before the object, in
 * bounded batches; an object staged by its id alone is read again first.
 */
const keepStaged = async (importer: Importer): Promise<void> => {
  const { entries, held } = importer.stage;
  for (const batch of batchesOf(stagedOrder(entries), importer.sizeOf, importer.limits)) {
    const unread = batch.filter((oid) => entries.get(oid)?.object === undefined);
    // oxlint-disable-next-line no-await-in-loop -- one batch read again at a time.
    const reread = unread.length === 0 ? new Map<string, CopiedObject>() : await importer.readAll(unread);
    const objects = new Map(batch.map((oid) => [oid, entries.get(oid)?.object ?? reread.get(oid)!]));
    // oxlint-disable-next-line no-await-in-loop -- a batch is kept only after the batches it names.
    await importer.keep(objects);
    for (const oid of batch) {
      const entry = entries.get(oid)!;
      if (entry.object !== undefined) {
        held.objects -= 1;
        held.bytes -= entry.object.data.byteLength + (entry.object.compressed?.byteLength ?? 0);
      }
      entries.delete(oid);
    }
  }
};

/* The ids of `oids` the store does not hold yet. */
const unheld = async (store: ObjectStore, oids: Iterable<string>): Promise<string[]> => {
  const unique = [...new Set(oids)];
  const held = await store.heldOf(unique);
  return unique.filter((oid) => !held.has(oid));
};

/*
 * The trees under `roots` a level at a time, each level read in bounded
 * batches and staged, then the blobs, kept. A tree the store already holds is
 * not walked: trees are kept only through {@link keepStaged}, after every blob
 * and subtree they name, so a held tree's subtree is held.
 *
 * Where the listings name every blob (each walked commit has one), the
 * blobs name nothing and wait on no tree, so they are read and kept while the
 * trees are walked: the walk's waves are the latency of one level after
 * another, and the blobs' batches would otherwise wait for all of them.
 * Otherwise the blobs follow the walk, listed and found together.
 */
const importTrees = async (
  roots: Iterable<string>,
  importer: Importer,
  walk: Readonly<{ walked: boolean; listed: readonly string[] }>,
): Promise<void> => {
  const seen = new Set<string>();
  const walkedBlobs = new Set<string>();
  const walkTrees = async (): Promise<void> => {
    let level = await unheld(importer.store, roots);
    while (level.length > 0) {
      const next: string[] = [];
      for (const oid of level) {
        seen.add(oid);
      }
      // oxlint-disable-next-line no-await-in-loop -- a level's subtrees are known only once the level is read.
      await readBatches(level, importer, async (trees) => {
        await Promise.all(
          [...trees].map(async ([oid, tree]) => {
            const entries = await entriesOf(oid, tree);
            const subtrees = entries.filter((entry) => entry.type === 'tree').map((entry) => entry.oid);
            stageObject(importer, oid, { object: tree, names: subtrees });
            for (const entry of entries) {
              if (entry.type === 'tree' && !seen.has(entry.oid)) {
                seen.add(entry.oid);
                next.push(entry.oid);
              } else if (entry.type === 'blob' && walk.walked) {
                walkedBlobs.add(entry.oid);
              }
            }
          }),
        );
      });
      // oxlint-disable-next-line no-await-in-loop -- the next level is what this one named and the store lacks.
      level = await unheld(importer.store, next);
    }
  };
  if (walk.walked) {
    /* Blobs the walk finds share delta chains with the listed ones: read together, they share their bases' reads. */
    await walkTrees();
    await keepBatches(await unheld(importer.store, [...walk.listed, ...walkedBlobs]), importer);
    return;
  }
  const keepListed = async (): Promise<void> => {
    await keepBatches(await unheld(importer.store, walk.listed), importer);
  };
  await bothSettled(importer, walkTrees, keepListed);
};

/* {@link importHeads} once its read-ahead is asked for. */
const importHeadsAhead = async (
  listings: readonly HeadListing[],
  importer: Importer,
  known: Readonly<{ tips: readonly string[]; listed: readonly string[] }>,
): Promise<string[]> => {
  const { tips } = known;
  const tipObjects = new Map<string, CopiedObject>();
  await readBatches([...new Set(tips)], importer, async (objects) => {
    for (const [oid, object] of objects) {
      tipObjects.set(oid, object);
    }
  });
  for (const [oid, object] of tipObjects) {
    const named = object.type === 'commit' ? treeOf(object) : object.type === 'tag' ? taggedOf(object) : undefined;
    /* A tip tree is staged by the walk below, as a root. */
    if (object.type !== 'tree') {
      stageObject(importer, oid, { object, names: named === undefined ? [] : [named] });
    }
  }
  /*
   * Every tip commit is walked, a tag's peeled commit with a branch's: it is
   * kept, advertised as a `have` and read once the links lapse, so its tree
   * and blobs must be held with it.
   */
  const walked = [...tipObjects].filter(([, object]) => object.type === 'commit').map(([oid]) => oid);
  const tipTrees = [...tipObjects].filter(([, object]) => object.type === 'tree').map(([oid]) => oid);
  const listedCommits = new Set(listings.map((listing) => listing.commit));
  const roots = [...walked.flatMap((commit) => treeOf(tipObjects.get(commit)!) ?? []), ...tipTrees];
  await importTrees(roots, importer, {
    walked: tipTrees.length > 0 || walked.some((commit) => !listedCommits.has(commit)),
    listed: known.listed,
  });
  await keepStaged(importer);
  return walked;
};

/*
 * The tips (each ref's object and the commit a tag peels to), read and
 * staged; then the trees of every tip commit — a branch's and the one a tag
 * peels to alike — and every tip tree; then the blobs: the listings' where
 * every walked commit has one, else the trees' as well. The tips are kept
 * last, after everything they name. Answers the commits brought without their
 * history.
 */
const importHeads = async (
  references: Catalogue['refs'],
  listings: readonly HeadListing[],
  importer: Importer,
): Promise<string[]> => {
  const tips = references.flatMap((entry) => [entry.oid, ...(entry.peeled === undefined ? [] : [entry.peeled])]);
  const listed = listings.flatMap((listing) =>
    listing.entries.filter((entry) => entry.size !== undefined).map((entry) => entry.oid),
  );
  /*
   * Everything named before anything is read — the tips, each listing's trees and its blobs — is asked for in one
   * wave, so the tips, the walk's levels and the blob batches find their bytes held or landing.
   */
  const trees = await Promise.all(
    listings.map(async (listing) => {
      const hashed = await listedTrees(listing, importer.compute);
      if (hashed === undefined) {
        importer.listingTrees.missed += 1;
        return [listing.tree];
      }
      importer.listingTrees.matched += 1;
      return hashed;
    }),
  );
  const ahead = importer.readAhead(await unheld(importer.store, [...tips, ...trees.flat(), ...listed]));
  try {
    return await importHeadsAhead(listings, importer, { tips, listed });
  } finally {
    /* Nothing it started runs on after the import, and nothing it held is kept past it. */
    await ahead.release();
  }
};

/* A catalogue opened: its refs in the asked-for families, its packs by Range and its listings. */
type OpenedCatalogue = Readonly<{
  catalogue: Catalogue;
  references: Catalogue['refs'];
  packs: readonly RemotePack[];
  listings: readonly HeadListing[];
  indexReads: number;
  listingReads: number;
}>;

/* Read the catalogue, each pack's index and each listing; `undefined` for anything not whole and current. */
const openCatalogue = async (options: ColdOpenOptions): Promise<OpenedCatalogue | undefined> => {
  const { compute, signal } = options;
  const filesFetch = options.filesFetch ?? options.fetch;
  const families = options.families ?? ['heads', 'tags'];
  const answered = await options.fetch(`${options.catalogueUrl}?refs=${families.join(',')}`, {
    credentials: 'include',
    headers: { accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!answered.ok) {
    await answered.body?.cancel();
    return undefined;
  }
  const catalogue: unknown = await answered.json();
  if (!isCatalogue(catalogue) || !catalogue.complete) {
    return undefined;
  }
  const prefixes = families.map((family) => familyPrefixes[family]);
  const references = catalogue.refs.filter((entry) => prefixes.some((prefix) => entry.ref.startsWith(prefix)));
  const getBytes = async (
    href: string,
    range?: readonly [number, number],
    ended?: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    /* The caller's signal, and a read-ahead's own when it ends a read nothing waits for. */
    const both = ended === undefined ? signal : signal === undefined ? ended : AbortSignal.any([signal, ended]);
    const response = await filesFetch(href, {
      credentials: 'omit',
      /*
       * A Range read skips the HTTP cache: Chrome holds one cache entry lock per URL, so parallel ranges of one pack
       * link waited on each other (10 in parallel: 2,057 ms, against 230 ms uncached; speed phase SP0). A cold open reads
       * each range once, so the cache bought nothing here.
       */
      ...(range === undefined
        ? {}
        : { cache: 'no-store', headers: { range: `bytes=${String(range[0])}-${String(range[1] - 1)}` } }),
      ...(both === undefined ? {} : { signal: both }),
    });
    if (response.status !== (range === undefined ? 200 : 206)) {
      await response.body?.cancel();
      throw new Error(`A files link answered ${String(response.status)}.`);
    }
    return new Uint8Array(await response.arrayBuffer());
  };
  let indexReads = 0;
  let listingReads = 0;
  return attempted(signal, async () => {
    const [packs, listings] = await Promise.all([
      Promise.all(
        catalogue.packs.map(async (pack) => {
          indexReads += 1;
          return openRemotePack({
            name: pack.key.slice(pack.key.lastIndexOf('/') + 1, -'.pack'.length),
            size: pack.bytes,
            index: await getBytes(pack.index.href),
            fetchRange: async (offset, length, ended) => getBytes(pack.pack.href, [offset, offset + length], ended),
            compute,
          });
        }),
      ),
      Promise.all(
        catalogue.listings.map(async (listing) => {
          listingReads += 1;
          const gzipped = await getBytes(listing.href);
          const text = await new Response(
            new Blob([gzipped]).stream().pipeThrough(new DecompressionStream('gzip')),
          ).text();
          const parsed = parseHeadListing(text);
          if (parsed.commit !== listing.commit) {
            throw new TypeError(`The listing for ${listing.commit} lists ${parsed.commit}.`);
          }
          return parsed;
        }),
      ),
    ]);
    return { catalogue, references, packs, listings, indexReads, listingReads };
  });
};

/* The read-ahead budget asked for, or the default. */
const readAheadBytesOf = (options: ColdOpenOptions): number => options.readAheadBytes ?? 32 * 1024 * 1024;

/* What reads the opened catalogue's packs into the store, and what that cost. */
const importerOver = (
  opened: OpenedCatalogue,
  options: ColdOpenOptions,
): Readonly<{ importer: Importer; source: ObjectSource; report: () => ColdOpenReport }> => {
  const { packs, listings } = opened;
  const source = sourceOver(packs);
  const listedSizes = new Map(
    listings.flatMap((listing) =>
      listing.entries.flatMap((entry) => (entry.size === undefined ? [] : [[entry.oid, entry.size] as const])),
    ),
  );
  let imported = 0;
  let packsWritten = 0;
  const importer: Importer = {
    store: options.store,
    compute: options.compute,
    listingTrees: { matched: 0, missed: 0 },
    readAll: async (oids) => {
      const found = await source.readMany(oids);
      const missing = oids.filter((oid) => !found.has(oid));
      if (missing.length > 0) {
        throw new TypeError(`The catalogue's packs do not hold ${missing.slice(0, 3).join(', ')}.`);
      }
      return found;
    },
    keep: async (objects) => {
      const written = await workerTimings.span('import.keep', async () =>
        options.store.importObjects([...objects].map(([oid, object]) => ({ oid, ...object }))),
      );
      packsWritten += written.length;
      imported += objects.size;
    },
    /* The listing's size where it names one, else the stored entry's (a delta's own, not its target's). */
    sizeOf: (oid) => listedSizes.get(oid) ?? Math.max(0, ...packs.map((pack) => pack.entryBytes(oid) ?? 0)),
    readAhead: (oids) => {
      /*
       * Each id from the first pack that holds it, as a read takes it. The budget is spent here, in the order asked
       * across every pack (tips and trees before blobs), so no pack's blobs take what another's trees need; what is
       * left goes to the bases, shared.
       */
      const budget = { bytes: readAheadBytesOf(options) };
      const byPack = packs.map((): string[] => []);
      let taken = 0;
      for (const oid of new Set(oids)) {
        const at = packs.findIndex((pack) => pack.entryBytes(oid) !== undefined);
        const bytes = at === -1 ? 0 : packs[at]!.entryBytes(oid)!;
        if (taken + bytes > budget.bytes) {
          break;
        }
        taken += bytes;
        byPack[at]?.push(oid);
      }
      const reads = packs.flatMap((pack, at) =>
        byPack[at]!.length === 0 ? [] : [pack.readAhead(byPack[at]!, budget)],
      );
      return {
        release: async () => {
          await Promise.all(reads.map(async (read) => read.release()));
        },
      };
    },
    limits: { batchBytes: options.batchBytes ?? 16 * 1024 * 1024, batchObjects: options.batchObjects ?? 2048 },
    stage: { entries: new Map(), held: { objects: 0, bytes: 0 }, peak: { objects: 0, bytes: 0 } },
    halt: { stopped: false },
  };
  const report = (): ColdOpenReport => {
    const ranges: RemotePackCounters = {
      rangeRequests: 0,
      bytesFetched: 0,
      waves: 0,
      aheadHeldBytes: 0,
      aheadPeakBytes: 0,
    };
    for (const pack of packs) {
      ranges.rangeRequests += pack.counters.rangeRequests;
      ranges.bytesFetched += pack.counters.bytesFetched;
      ranges.waves += pack.counters.waves;
      ranges.aheadHeldBytes += pack.counters.aheadHeldBytes;
      /* Summed over packs: at least the most held at once. */
      ranges.aheadPeakBytes += pack.counters.aheadPeakBytes;
    }
    const { indexReads, listingReads } = opened;
    const staged = { ...importer.stage.peak };
    const listingTrees = { ...importer.listingTrees };
    return { catalogueReads: 1, indexReads, listingReads, imported, packsWritten, ranges, staged, listingTrees };
  };
  return { importer, source, report };
};

/* Run a step, answering `undefined` for its failure unless the caller aborted. */
async function attempted<Result>(
  signal: AbortSignal | undefined,
  run: () => Promise<Result>,
): Promise<Result | undefined> {
  try {
    return await run();
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    return undefined;
  }
}

/**
 * Open a project's heads from its catalogue.
 *
 * @param options - Where the catalogue is, the store to fill and its compute.
 * @returns The refs it brought, its shallow boundary and what it cost, or `undefined` to fetch over smart HTTP instead.
 * @throws RangeError when `readAheadBytes` is not a finite count of bytes.
 */
export const coldOpenFromCatalogue = async (options: ColdOpenOptions): Promise<ColdOpenResult | undefined> => {
  const readAheadBytes = readAheadBytesOf(options);
  if (!Number.isFinite(readAheadBytes) || readAheadBytes < 0) {
    throw new RangeError(`readAheadBytes must be a finite count of bytes, not ${String(readAheadBytes)}.`);
  }
  const opened = await openCatalogue(options);
  if (opened === undefined) {
    return undefined;
  }
  const { importer, source, report } = importerOver(opened, options);
  const shallow = await attempted(options.signal, async () =>
    importHeads(opened.references, opened.listings, importer),
  );
  if (shallow === undefined) {
    return undefined;
  }
  /* History stays on the server, read through while the links last. */
  const linksExpireAt = opened.catalogue.expiresAt * 1000;
  options.store.attachSource({
    readMany: async (oids) => {
      if (Date.now() >= linksExpireAt) {
        return new Map();
      }
      try {
        const read = await source.readMany(oids);
        /* Bodies alone: what is read through is held in a cache that counts bodies, never deflated bytes. */
        return new Map([...read].map(([oid, object]) => [oid, { type: object.type, data: object.data }]));
      } catch {
        /* A lapsed or refused link reads as absent: the caller reports the object missing. */
        return new Map();
      }
    },
  });
  return {
    refs: new Map(opened.references.map((entry) => [entry.ref, entry.oid])),
    listings: opened.listings,
    shallow,
    report: report(),
  };
};

/**
 * Import from the catalogue every object `wants` reach that the store lacks,
 * object by object (`rev-list --objects <wants> --not <held>`): what a fetch
 * takes when `upload-pack` answers past the pack ceiling. History is walked
 * down to the commits the store already holds, so nothing is left shallow.
 *
 * @param options - Where the catalogue is, the store to fill, and the objects wanted.
 * @returns What it cost, or `undefined` when the catalogue cannot serve it.
 */
export const importReachableFromCatalogue = async (
  options: ColdOpenOptions & Readonly<{ wants: readonly string[] }>,
): Promise<ColdOpenReport | undefined> => {
  const opened = await openCatalogue(options);
  if (opened === undefined) {
    return undefined;
  }
  const { importer, report } = importerOver(opened, options);
  const { store } = options;
  const took = await attempted(options.signal, async () => {
    const seen = new Set<string>();
    const roots: string[] = [];
    /* Commits and tags wait until their trees, blobs and parents are kept: a held commit's closure is held. */
    let frontier = await unheld(store, options.wants);
    while (frontier.length > 0) {
      for (const oid of frontier) {
        seen.add(oid);
      }
      const next: string[] = [];
      // oxlint-disable-next-line no-await-in-loop -- a generation's parents are known only once it is read.
      await readBatches(frontier, importer, async (objects) => {
        for (const [oid, object] of objects) {
          switch (object.type) {
            case 'commit': {
              const tree = treeOf(object);
              const parents = parentsOf(object);
              roots.push(...[tree ?? []].flat());
              next.push(...parents);
              stageObject(importer, oid, { object, names: [...[tree ?? []].flat(), ...parents] });
              break;
            }
            case 'tag': {
              const tagged = taggedOf(object);
              next.push(...[tagged ?? []].flat());
              stageObject(importer, oid, { object, names: [tagged ?? []].flat() });
              break;
            }
            case 'tree': {
              /* A tag of a tree: walked, and staged, as a root. */
              roots.push(oid);
              break;
            }
            default: {
              /* A tagged blob names nothing. */
              stageObject(importer, oid, { object, names: [] });
            }
          }
        }
      });
      // oxlint-disable-next-line no-await-in-loop -- the walk stops at what the store holds.
      frontier = await unheld(
        store,
        next.filter((oid) => !seen.has(oid)),
      );
    }
    await importTrees(roots, importer, { walked: true, listed: [] });
    await keepStaged(importer);
    return true;
  });
  return took === undefined ? undefined : report();
};
