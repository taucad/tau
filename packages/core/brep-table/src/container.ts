/* oxlint-disable no-bitwise -- The prefix is four little-endian u32 words. */
/**
 * The container of face-table-v1.md § 2 and rule V1: the 16-byte prefix, the JSON header and the body. Shared by the
 * face table (`TFT1`) and the parametric artifact (`TPA0`), whose reader validates its own header.
 */

import {
  faceTableFormat,
  faceTableLimits,
  faceTableMagic,
  magicTft0,
  parametricLimits,
  prefixBytes,
  prefixVersion,
} from '#constants.js';
import { headerShapeProblems, isObject } from '#header.js';
import type { FaceTableHeader } from '#header.js';
import type { TableIssue } from '#issues.js';

/**
 * A container whose prefix passed rule V1: the parsed header, not yet checked against a format.
 *
 * @public
 */
export type Container = Readonly<{
  /** Prefix word 0. */
  magic: number;
  /** The JSON header as parsed. */
  header: Record<string, unknown>;
  /** Byte offset of the body from the first byte of the container. */
  bodyOffset: number;
  /** The whole container. */
  bytes: Uint8Array<ArrayBuffer>;
}>;

const textDecoder = new TextDecoder('utf-8', { fatal: true });

const magicText = (magic: number): string =>
  String.fromCodePoint(magic & 0xff, (magic >>> 8) & 0xff, (magic >>> 16) & 0xff, magic >>> 24);

/**
 * Whether a magic is a known container family (`TFT`, `TPA`) followed by an ASCII digit.
 *
 * @param magic - Prefix word 0.
 * @returns True for `TFT0` to `TFT9` and `TPA0` to `TPA9`.
 */
const isKnownFamily = (magic: number): boolean => {
  const text = magicText(magic);
  return /^(?:TFT|TPA)\d$/v.test(text);
};

const v1 = (code: TableIssue['code'], message: string): TableIssue => ({ code, rule: 1, message });

/**
 * Reads the prefix and the JSON header of a container (rule V1). Both magics, `TFT1` and `TPA0`, pass; the caller
 * checks the format its header must carry. A failure here ends validation.
 *
 * @param bytes - The container bytes.
 * @returns The container, or the V1 issues (at most one) and any V3 issue on the container's size.
 * @public
 */
export function readContainer(
  bytes: Uint8Array<ArrayBuffer>,
): Readonly<{ container: Container | undefined; issues: TableIssue[] }> {
  if (bytes.byteLength < prefixBytes) {
    return { container: undefined, issues: [v1('TABLE_MAGIC_INVALID', 'shorter than the 16-byte prefix')] };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== faceTableMagic.table && magic !== faceTableMagic.artifact) {
    const known = magic === magicTft0 || isKnownFamily(magic);
    return {
      container: undefined,
      issues: [
        known
          ? v1('TABLE_VERSION_UNSUPPORTED', `magic ${magicText(magic)} is not a version this reader reads`)
          : v1('TABLE_MAGIC_INVALID', `magic 0x${magic.toString(16).padStart(8, '0')}`),
      ],
    };
  }
  const version = view.getUint32(4, true);
  if (version !== prefixVersion) {
    return { container: undefined, issues: [v1('TABLE_VERSION_UNSUPPORTED', `prefix version ${version}`)] };
  }
  const headerBytes = view.getUint32(8, true);
  const bodyOffset = view.getUint32(12, true);
  if (headerBytes > faceTableLimits.headerBytes) {
    return {
      container: undefined,
      issues: [{ code: 'TABLE_LIMIT_EXCEEDED', rule: 3, message: `header of ${headerBytes} bytes` }],
    };
  }
  if (bodyOffset !== prefixBytes + headerBytes || bodyOffset % 8 !== 0 || bodyOffset > bytes.byteLength) {
    return {
      container: undefined,
      issues: [v1('TABLE_HEADER_INVALID', `bodyOffset ${bodyOffset} with headerBytes ${headerBytes}`)],
    };
  }
  const parsed = parseHeader(bytes.subarray(prefixBytes, bodyOffset));
  if (typeof parsed === 'string') {
    return { container: undefined, issues: [v1('TABLE_HEADER_INVALID', parsed)] };
  }
  const issues: TableIssue[] = [];
  // A parametric artifact may add its program sections to the table's limit (parametric-v0.md § 9).
  const limit =
    faceTableLimits.tableBytes + (magic === faceTableMagic.artifact ? parametricLimits.programSectionBytes : 0);
  if (bytes.byteLength > limit) {
    issues.push({ code: 'TABLE_LIMIT_EXCEEDED', rule: 3, message: `container of ${bytes.byteLength} bytes` });
  }
  return { container: { magic, header: parsed, bodyOffset, bytes }, issues };
}

/**
 * Parses the header text: UTF-8 JSON, one object, padded with spaces only.
 *
 * @param text - The header bytes including padding.
 * @returns The object, or a message.
 */
const parseHeader = (text: Uint8Array<ArrayBuffer>): Record<string, unknown> | string => {
  let end = text.byteLength;
  while (end > 0 && text[end - 1] === 0x20) {
    end--;
  }
  let decoded: string;
  try {
    decoded = textDecoder.decode(text.subarray(0, end));
  } catch {
    return 'the header is not UTF-8';
  }
  if (!decoded.endsWith('}')) {
    return 'the header is not one JSON object padded with spaces';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch (error) {
    return `the header does not parse: ${(error as Error).message}`;
  }
  return isObject(parsed) ? parsed : 'the header is not one JSON object';
};

/**
 * Checks that a `TFT1` container's header is a face table header that later rules can read: the `format` tag, then
 * the shape of § 3 (unknown keys refused).
 *
 * @param container - A container from {@link readContainer}.
 * @returns The header, or one V1 issue.
 */
export function faceTableHeaderOf(container: Container): FaceTableHeader | TableIssue {
  if (container.magic !== faceTableMagic.table) {
    return v1('TABLE_MAGIC_INVALID', 'magic TPA0: a parametric artifact; its reader validates the table inside it');
  }
  const { format } = container.header;
  if (format !== faceTableFormat) {
    return typeof format === 'string' && format.startsWith('tau.face-table/')
      ? v1('TABLE_VERSION_UNSUPPORTED', `format ${format}`)
      : v1('TABLE_HEADER_INVALID', `format ${JSON.stringify(format)}`);
  }
  const problems = headerShapeProblems(container.header);
  if (problems.length > 0) {
    return v1('TABLE_HEADER_INVALID', problems.join('; '));
  }
  return container.header as FaceTableHeader;
}
