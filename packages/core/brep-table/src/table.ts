/**
 * A decoded face table: the header and typed views over the bytes, with no copies (face-table-v1.md §§ 2 to 5).
 */

import type { PartSection, SectionName } from '#constants.js';
import type { FaceTableHeader, SectionEntry } from '#header.js';
import { partWords } from '#records.js';
import type { PartWords } from '#records.js';

/**
 * A decoded face table. Views share the table's bytes, so a host's program write through `words` or `floats` is a
 * write to the table (then call `recomputeDerived`).
 *
 * @public
 */
export type FaceTable = Readonly<{
  header: FaceTableHeader;
  /** The whole container. */
  bytes: Uint8Array<ArrayBuffer>;
  /** Byte offset of the body in `bytes`. */
  bodyOffset: number;
  /** The `surface` GPU block, uploaded unchanged (face-table-v1.md § 2). */
  surfaceBlock: Uint32Array<ArrayBuffer>;
  /** The `lines` GPU block, when the table has edges. */
  linesBlock: Uint32Array<ArrayBuffer> | undefined;
  /**
   * A section as 32-bit words; empty when the section is absent. `part` is −1 for a top-level section.
   *
   * @param part - The part index, or −1.
   * @param section - The section name.
   */
  words(part: number, section: SectionName): Uint32Array<ArrayBuffer>;
  /**
   * The same bytes as `f32`.
   *
   * @param part - The part index, or −1.
   * @param section - The section name.
   */
  floats(part: number, section: SectionName): Float32Array<ArrayBuffer>;
}>;

const keyOf = (name: string, part: number): string => `${name}@${part}`;

/**
 * Builds views over a table whose directory rule V2 accepted. Copies the bytes once when they are not 4-byte aligned
 * in their buffer, so every view is a plain typed array.
 *
 * @param bytes - The container bytes.
 * @param header - The parsed header.
 * @param bodyOffset - The body's byte offset.
 * @returns The table.
 */
export function createFaceTable(
  bytes: Uint8Array<ArrayBuffer>,
  header: FaceTableHeader,
  bodyOffset: number,
): FaceTable {
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes);
  const entries = new Map<string, SectionEntry>();
  for (const entry of header.sections) {
    entries.set(keyOf(entry.name, entry.part), entry);
  }
  const start = aligned.byteOffset + bodyOffset;
  const words = (part: number, section: SectionName): Uint32Array<ArrayBuffer> => {
    const entry = entries.get(keyOf(section, part));
    return entry
      ? new Uint32Array(aligned.buffer, start + entry.offset, Math.floor(entry.length / 4))
      : new Uint32Array(0);
  };
  const floats = (part: number, section: SectionName): Float32Array<ArrayBuffer> => {
    const view = words(part, section);
    return new Float32Array(view.buffer, view.byteOffset, view.length);
  };
  const block = (range: Readonly<{ offset: number; length: number }>): Uint32Array<ArrayBuffer> =>
    new Uint32Array(aligned.buffer, start + range.offset, Math.floor(range.length / 4));
  return {
    header,
    bytes: aligned,
    bodyOffset,
    surfaceBlock: block(header.blocks.surface),
    linesBlock: header.blocks.lines ? block(header.blocks.lines) : undefined,
    words,
    floats,
  };
}

/**
 * Typed views of one part's surface-block sections.
 *
 * @param table - The table.
 * @param part - The part index.
 * @returns The views the record helpers read.
 * @public
 */
export function partWordsOf(table: FaceTable, part: number): PartWords {
  const section = (name: PartSection): Uint32Array => table.words(part, name);
  const floats = (name: PartSection): Float32Array => table.floats(part, name);
  return partWords({
    faces: section('faces'),
    faceBoxes: floats('faceBoxes'),
    loopBoxes: floats('loopBoxes'),
    surfaces: section('surfaces'),
    loops: section('loops'),
    curves: section('curves'),
    trimPoles: floats('trimPoles'),
  });
}
