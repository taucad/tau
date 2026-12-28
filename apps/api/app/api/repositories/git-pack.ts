/* oxlint-disable no-bitwise -- pack records are bit fields. */
import { createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';
import { frameGitObject } from '@taucad/share/git-objects';
import type { GitObject, GitObjectKind } from '@taucad/share/git-objects';

/**
 * One request of Git's protocol, version 2: a shallow fetch, and its answer read whole into memory.
 *
 * It is the smallest client that can ask for one version. It keeps no repository, asks for no history, and leaves
 * every check of what arrived to the names: an object is filed under the hash of its own bytes.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const textOf = (bytes: Bytes): string => new TextDecoder('latin1').decode(bytes);
const numberAt = (bytes: Bytes, at: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at);

/** What was received is not a Git answer, or passes the limit on expanded bytes. */
export class GitPackError extends Error {
  public readonly kind: 'damaged' | 'refused' | 'too-large';

  public constructor(kind: GitPackError['kind'], message: string) {
    super(message);
    this.name = 'GitPackError';
    this.kind = kind;
  }
}

const damaged = (): never => {
  throw new GitPackError('damaged', 'The answer is not a Git pack.');
};

const line = (text: string): string => `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, '0')}${text}`;

/**
 * The body of a fetch for named objects, without history.
 *
 * @param names - The objects to ask for.
 * @param withoutFiles - Ask for commits and trees only.
 * @returns The request body for `git-upload-pack`.
 */
export const gitFetchBody = (names: readonly string[], withoutFiles: boolean): string =>
  [
    line('command=fetch\n'),
    line('object-format=sha1\n'),
    '0001',
    line('no-progress\n'),
    line('ofs-delta\n'),
    line('deepen 1\n'),
    ...(withoutFiles ? [line('filter blob:none\n')] : []),
    ...names.map((name) => line(`want ${name}\n`)),
    line('done\n'),
    '0000',
  ].join('');

/** The pack inside a fetch's answer: the first band of its `packfile` section. */
const packOf = (bytes: Bytes): Bytes => {
  const parts: Bytes[] = [];
  let isPack = false;
  let at = 0;
  while (at + 4 <= bytes.length) {
    const digits = textOf(bytes.subarray(at, at + 4));
    const length = /^[0-9a-f]{4}$/u.test(digits) ? Number.parseInt(digits, 16) : damaged();
    if (length < 4) {
      at += 4;
      continue;
    }
    const content = bytes.subarray(at + 4, at + length);
    if (content.length !== length - 4) {
      return damaged();
    }
    at += length;
    if (!isPack) {
      const text = textOf(content);
      if (text.startsWith('ERR ')) {
        throw new GitPackError('refused', 'The repository does not have this version.');
      }
      isPack = text === 'packfile\n';
    } else if (content[0] === 1) {
      parts.push(content.subarray(1));
    } else if (content[0] === 3) {
      throw new GitPackError('refused', 'The repository stopped answering.');
    }
  }
  return parts.length === 0 ? damaged() : new Uint8Array(Buffer.concat(parts));
};

/** A reader of the variable-length numbers packs and deltas use. */
const reader = (bytes: Bytes, start: number) => {
  let at = start;
  const byte = (): number => (at < bytes.length ? bytes[at++]! : damaged());
  return {
    byte,
    take: (length: number): Bytes => {
      if (at + length > bytes.length) {
        return damaged();
      }
      at += length;
      return bytes.subarray(at - length, at);
    },
    /** Seven bits a byte, the lowest first, after `held` bits already read. */
    size: (first: number, held: number): number => {
      let value = first;
      let scale = 2 ** held;
      let next: number;
      do {
        next = byte();
        value += (next & 0x7f) * scale;
        scale *= 128;
      } while ((next & 0x80) !== 0 && scale < 2 ** 46);
      return (next & 0x80) === 0 ? value : damaged();
    },
    /** How far back a delta's base starts. */
    distance: (): number => {
      let next = byte();
      let value = next & 0x7f;
      while ((next & 0x80) !== 0 && value < 2 ** 46) {
        next = byte();
        value = (value + 1) * 128 + (next & 0x7f);
      }
      return value;
    },
    position: (): number => at,
    skip: (length: number): void => {
      at += length;
    },
  };
};

const applyDelta = (delta: Bytes, base: Bytes, spend: (bytes: number) => void): Bytes => {
  const from = reader(delta, 0);
  if (from.size(0, 0) !== base.byteLength) {
    return damaged();
  }
  const length = from.size(0, 0);
  spend(length);
  const target = new Uint8Array(length);
  let written = 0;
  while (from.position() < delta.length) {
    const step = from.byte();
    let part: Bytes;
    if ((step & 0x80) === 0) {
      part = step === 0 ? damaged() : from.take(step);
    } else {
      let offset = 0;
      let size = 0;
      for (let bit = 0; bit < 4; bit += 1) {
        offset += (step & (1 << bit)) === 0 ? 0 : from.byte() * 256 ** bit;
      }
      for (let bit = 0; bit < 3; bit += 1) {
        size += (step & (0x10 << bit)) === 0 ? 0 : from.byte() * 256 ** bit;
      }
      size ||= 0x1_00_00;
      part = offset + size > base.byteLength ? damaged() : base.subarray(offset, offset + size);
    }
    if (written + part.byteLength > length) {
      return damaged();
    }
    target.set(part, written);
    written += part.byteLength;
  }
  return written === length ? target : damaged();
};

const kinds: Readonly<Record<number, GitObjectKind>> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };
/** What `inflateSync` answers with `info`: the bytes, and how many it read to make them. */
type Inflated = { readonly buffer: Bytes; readonly engine: { readonly bytesWritten: number } };
const objectsPerTurn = 200;

/**
 * Read every object of a fetch's answer.
 *
 * @param answer - The body `git-upload-pack` sent.
 * @param maxBytes - The most bytes its objects may expand to.
 * @returns The objects, by the names their bytes hash to.
 * @throws {GitPackError} When the answer is a refusal, is damaged or expands past the limit.
 */
export const readGitAnswer = async (answer: Bytes, maxBytes: number): Promise<Map<string, GitObject>> => {
  const pack = packOf(answer);
  if (pack.length < 32 || textOf(pack.subarray(0, 4)) !== 'PACK' || numberAt(pack, 4) !== 2) {
    return damaged();
  }
  let left = maxBytes;
  const spend = (bytes: number): void => {
    left -= bytes;
    if (left < 0) {
      throw new GitPackError('too-large', 'The version expands past the limit.');
    }
  };
  const byPlace = new Map<number, GitObject>();
  const byName = new Map<string, GitObject>();
  const from = reader(pack, 12);
  for (let index = numberAt(pack, 8); index > 0; index -= 1) {
    const place = from.position();
    const first = from.byte();
    const code = (first >> 4) & 0x07;
    const size = (first & 0x80) === 0 ? first & 0x0f : from.size(first & 0x0f, 4);
    const base =
      code === 6
        ? byPlace.get(place - from.distance())
        : code === 7
          ? byName.get(Buffer.from(from.take(20)).toString('hex'))
          : undefined;
    const kind = base?.kind ?? kinds[code];
    if (kind === undefined) {
      return damaged();
    }
    spend(size);
    let content: Bytes;
    try {
      const options = { info: true, maxOutputLength: Math.max(size, 1) };
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- Node's types leave out what `info` answers.
      const inflated = inflateSync(pack.subarray(from.position()), options) as unknown as Inflated;
      content = new Uint8Array(inflated.buffer);
      from.skip(inflated.engine.bytesWritten);
    } catch {
      return damaged();
    }
    if (content.length !== size) {
      return damaged();
    }
    const object: GitObject = { kind, body: base ? applyDelta(content, base.body, spend) : content };
    byPlace.set(place, object);
    byName.set(createHash('sha1').update(frameGitObject(object)).digest('hex'), object);
    if (index % objectsPerTurn === 0) {
      // oxlint-disable-next-line no-await-in-loop -- a large answer must not hold up other requests.
      await nextTurn();
    }
  }
  return byName;
};
