import type { TauElectricalPayload } from '#types.js';

/** Characters that must not appear raw in the canonical text: everything outside printable ASCII, and `<`, `>`, `&`. */
const unsafeCharacters = /[^\u0020-\u007E]|[<>&]/gu;

/**
 * Escape one string as ASCII-only JSON.
 *
 * @param value - The string.
 * @returns The quoted JSON string with every unsafe code unit written as `\uXXXX`.
 */
const escapeString = (value: string): string =>
  JSON.stringify(value).replaceAll(unsafeCharacters, (character) =>
    // Split by UTF-16 code unit, so an astral character becomes its surrogate pair.
    // oxlint-disable-next-line unicorn/prefer-code-point -- JSON escapes are UTF-16 code units, not code points.
    Array.from({ length: character.length }, (_, index) => character.charCodeAt(index))
      .map((unit) => `\\u${unit.toString(16).padStart(4, '0')}`)
      .join(''),
  );

/**
 * Serialize one JSON value canonically.
 *
 * @param value - A JSON-compatible value.
 * @param path - Its JSON path, for errors.
 * @returns The canonical text, or `undefined` for a value an object omits.
 */
const serializeValue = (value: unknown, path: string): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `Cannot serialize ${String(value)} at ${path}: electrical documents hold finite numbers only.`,
      );
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return escapeString(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown, index) => serializeValue(item, `${path}[${String(index)}]`) ?? 'null').join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .flatMap((key) => {
        const text = serializeValue((value as Record<string, unknown>)[key], `${path}.${key}`);
        return text === undefined ? [] : [`${escapeString(key)}:${text}`];
      });
    return `{${entries.join(',')}}`;
  }
  throw new TypeError(`Cannot serialize a ${typeof value} at ${path}: electrical documents hold JSON values only.`);
};

/**
 * Serialize a document in its canonical form: compact JSON with object keys sorted by UTF-16 code unit (RFC 8785
 * order), ASCII only, with `<`, `>`, `&` and every non-ASCII or control character written as `\uXXXX`. The GLB
 * bufferView and the SVG metadata block carry exactly this text, so equal documents give equal bytes, and serializing
 * the parsed text again returns the same text.
 *
 * @param payload - The document.
 * @returns The canonical text.
 * @throws TypeError when the document holds a non-finite number or a non-JSON value, which its type forbids.
 *
 * @public
 *
 * @example <caption>Serialize an empty document</caption>
 * ```typescript
 * import { serializeElectrical } from '@taucad/electrical';
 * import type { TauElectricalPayload } from '@taucad/electrical';
 *
 * const empty: TauElectricalPayload = {
 *   schemaVersion: 1,
 *   units: { length: 'mm', angle: 'deg' },
 *   boards: [],
 *   nets: [],
 *   components: [],
 *   pads: [],
 *   traces: [],
 *   vias: [],
 *   pours: [],
 *   markers: [],
 * };
 * console.log(serializeElectrical(empty).startsWith('{"boards":[]')); // true
 * ```
 */
export const serializeElectrical = (payload: TauElectricalPayload): string => serializeValue(payload, '$')!;
