import { shareArtifactLimits } from '#artifact.js';
import type { ShareOpenedFile } from '#artifact.js';
import { ShareError } from '#provider.js';

/**
 * The part of Git a content address needs: objects, their names, and the walk from a version to its files.
 *
 * A version travels as its objects one after another, each in the form Git hashes, `<kind> <length>\0<body>`. The
 * reader computes every name itself and takes an object only by the name another checked object gave it, starting at
 * the version in the link. A sender can therefore leave something out, which is refused, but cannot change anything.
 */

/** The kinds of object Git has. @public */
export type GitObjectKind = 'commit' | 'tree' | 'blob' | 'tag';

/** One object, without its frame. @public */
export type GitObject = { readonly kind: GitObjectKind; readonly body: Uint8Array<ArrayBuffer> };

/** Objects by the name their bytes hash to. @public */
export type GitObjects = ReadonlyMap<string, GitObject>;

/** Where a version's files are. @public */
export type GitVersionPlan = {
  /** The commit and every tree read on the way, by name. */
  readonly trail: readonly string[];
  /** Each file of the folder: its path in the folder, and its blob's name. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly name: string }>;
};

// eslint-disable-next-line @typescript-eslint/naming-convention -- the platform's own option name.
const strictText = { fatal: true, ignoreBOM: true } as const;
/** The digits of a name, by the hash that made it. */
const nameDigits = { 'SHA-1': 40, 'SHA-256': 64 } as const;
type GitHash = keyof typeof nameDigits;
/** A frame's kind and length take fewer bytes than this. */
const frameHeaderMaxBytes = 32;
/** Folders one version may hold, so that folders holding nothing but folders end too. */
const maxFolders = shareArtifactLimits.maxEntries * 4;
const largeFilePrefix = 'version https://git-lfs.github.com/spec/v1\n';

/** The most bytes a version's objects may take on the way: its files, and room for the trees that name them. @public */
export const gitVersionMaxBytes = shareArtifactLimits.maxTotalBytes + 4 * 1024 * 1024;

const failInvalid = (message: string): never => {
  throw new ShareError('SHARE_ARTIFACT_INVALID', message);
};

const failMismatch = (): never => failInvalid('What arrived is not the version this link names.');

const toHex = (bytes: Uint8Array<ArrayBuffer>): string =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * One object in the form Git hashes.
 *
 * @param object - The object.
 * @returns `<kind> <length>\0<body>`.
 * @public
 */
export const frameGitObject = ({ kind, body }: GitObject): Uint8Array<ArrayBuffer> => {
  const header = new TextEncoder().encode(`${kind} ${String(body.byteLength)}\0`);
  const frame = new Uint8Array(header.byteLength + body.byteLength);
  frame.set(header);
  frame.set(body, header.byteLength);
  return frame;
};

/** The hash a version is named with: GitHub's names are SHA-1, Tau's are SHA-256. */
const hashOf = (version: string): GitHash => (version.length === nameDigits['SHA-256'] ? 'SHA-256' : 'SHA-1');

/**
 * Read a version's objects and name each by its own bytes, with the hash that names the version.
 *
 * @param bytes - Framed objects, one after another.
 * @param version - The version asked for.
 * @returns The objects, by the names computed here.
 * @throws {ShareError} `SHARE_ARTIFACT_INVALID` when the bytes are not whole objects.
 * @public
 */
export const readGitObjects = async (bytes: Uint8Array<ArrayBuffer>, version: string): Promise<GitObjects> => {
  const hash = hashOf(version);
  const objects = new Map<string, GitObject>();
  let at = 0;
  while (at < bytes.byteLength) {
    const header = new TextDecoder('latin1').decode(bytes.subarray(at, at + frameHeaderMaxBytes));
    const match = /^(?<kind>commit|tree|blob|tag) (?<length>0|[1-9]\d{0,9})\0/u.exec(header);
    if (!match) {
      return failMismatch();
    }
    const bodyAt = at + match[0].length;
    const end = bodyAt + Number(match.groups!['length']);
    if (end > bytes.byteLength) {
      return failMismatch();
    }
    // oxlint-disable-next-line no-await-in-loop -- one object at a time keeps one copy in the digest.
    const name = toHex(new Uint8Array(await crypto.subtle.digest(hash, bytes.subarray(at, end))));
    objects.set(name, { kind: match.groups!['kind'] as GitObjectKind, body: bytes.subarray(bodyAt, end) });
    at = end;
  }
  return objects;
};

type TreeEntry = { readonly mode: string; readonly segment: string; readonly name: string };

const readTree = (body: Uint8Array<ArrayBuffer>, hash: GitHash): readonly TreeEntry[] => {
  const nameBytes = nameDigits[hash] / 2;
  const entries: TreeEntry[] = [];
  let at = 0;
  while (at < body.byteLength) {
    const space = body.indexOf(0x20, at);
    const end = space === -1 ? -1 : body.indexOf(0, space);
    if (end === -1 || end + 1 + nameBytes > body.byteLength) {
      return failInvalid('This version has a damaged folder.');
    }
    let segment: string;
    try {
      segment = new TextDecoder('utf-8', strictText).decode(body.subarray(space + 1, end));
    } catch {
      return failInvalid('This version has a file name that cannot be read.');
    }
    entries.push({
      mode: new TextDecoder().decode(body.subarray(at, space)),
      segment,
      name: toHex(body.subarray(end + 1, end + 1 + nameBytes)),
    });
    at = end + 1 + nameBytes;
  }
  return entries;
};

/** What Tau keeps for itself in a project; only the saved parameter values travel with a share. */
const isPrivatePath = (path: string): boolean =>
  /^\.tau(?:\/|$)/u.test(path) && !/^\.tau(?:$|\/parameters(?:$|\/.*\.json$))/u.test(path);

/**
 * Walk from a version to the files of one folder, reading only objects that a checked object names.
 *
 * @param objects - The version's commit and trees; its blobs are not read.
 * @param target - The version, and the folder in it.
 * @param target.version - The commit's name.
 * @param target.root - The folder; `''` is the repository's root.
 * @returns The names on the way and the files found.
 * @throws {ShareError} When an object is missing, the folder is not there, or it holds what a share cannot.
 * @public
 */
export const planGitVersion = (
  objects: GitObjects,
  target: { readonly version: string; readonly root: string },
): GitVersionPlan => {
  const trail = new Set([target.version]);
  const hash = hashOf(target.version);
  const commit = objects.get(target.version);
  const head = commit?.kind === 'commit' ? new TextDecoder('latin1').decode(commit.body.subarray(0, 70)) : '';
  const top = /^tree (?<name>[0-9a-f]+)\n/u.exec(head)?.groups?.['name'];
  if (top?.length !== nameDigits[hash]) {
    return failMismatch();
  }
  const entriesOf = (name: string): readonly TreeEntry[] => {
    const object = objects.get(name);
    if (object?.kind !== 'tree') {
      return failMismatch();
    }
    trail.add(name);
    return readTree(object.body, hash);
  };
  let folder = top;
  for (const segment of target.root === '' ? [] : target.root.split('/')) {
    const next = entriesOf(folder).find((entry) => entry.segment === segment);
    if (next?.mode !== '40000') {
      return failInvalid('This version does not have the folder this link names.');
    }
    folder = next.name;
  }

  const files: Array<{ path: string; name: string }> = [];
  const waiting = [{ name: folder, prefix: '' }];
  let folders = 0;
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    folders += 1;
    for (const { mode, segment, name } of entriesOf(next.name)) {
      const path = `${next.prefix}${segment}`;
      if (isPrivatePath(path)) {
        continue;
      }
      if (mode === '40000') {
        waiting.push({ name, prefix: `${path}/` });
      } else if (mode.startsWith('100')) {
        files.push({ path, name });
      } else {
        failInvalid('This version holds links to other files or repositories, which cannot be opened from a link.');
      }
      if (files.length > shareArtifactLimits.maxEntries || folders + waiting.length > maxFolders) {
        throw new ShareError('SHARE_ARTIFACT_LIMIT', 'This version has too many files to open from a link.');
      }
    }
  }
  return { trail: [...trail], files };
};

/**
 * Take a version's files out of its objects.
 *
 * @param objects - The version's commit, trees and blobs, by the names computed from their bytes.
 * @param target - The version, and the folder in it.
 * @param target.version - The commit's name.
 * @param target.root - The folder; `''` is the repository's root.
 * @returns The folder's files, exactly as that version has them.
 * @throws {ShareError} When anything the version names is missing or cannot be shared.
 * @public
 */
export const openGitVersion = (
  objects: GitObjects,
  target: { readonly version: string; readonly root: string },
): readonly ShareOpenedFile[] =>
  planGitVersion(objects, target).files.map(({ path, name }) => {
    const blob = objects.get(name);
    if (blob?.kind !== 'blob') {
      return failMismatch();
    }
    if (new TextDecoder('latin1').decode(blob.body.subarray(0, largeFilePrefix.length)) === largeFilePrefix) {
      return failInvalid('This version keeps large files outside Git, which cannot be opened from a link yet.');
    }
    return { path, content: new Uint8Array(blob.body) };
  });
