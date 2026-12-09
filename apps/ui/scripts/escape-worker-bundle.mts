/**
 * Rewrite the Cloudflare Workers staging bundle (`TAU_UI_TARGET=cloudflare`) as pure ASCII.
 *
 * V8 keeps a script's source in memory, and one character outside Latin-1 makes it store the whole source as UTF-16.
 * The UI Worker's bundle is ~33 MB with ~150 such bytes (regex literals and one licence comment, which esbuild prints
 * verbatim), so the source alone took ~65 MiB of the isolate's 128 MiB, and an isolate that had rendered one page
 * exceeded the limit and was replaced: nearly every request paid a cold start (measured 2026-12-09: heap 72.6 MiB
 * before evaluation, 129 MiB after one `/community` render; 40.4 and ~100 MiB once escaped).
 *
 * Each non-ASCII character becomes `\uXXXX` (a surrogate pair for astral ones). That escape means the same character
 * in string, template (cooked) and regex literals with or without the `u` flag, in identifiers and in comments. It
 * would change a raw template (`String.raw`) only, and the bundle has none that holds such a character.
 *
 * Usage: node apps/ui/scripts/escape-worker-bundle.mts <bundle.js>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

const hex = (codeUnit: number): string => `\\u${codeUnit.toString(16).toUpperCase().padStart(4, '0')}`;

/** The `\u` escape of one code point: a surrogate pair for an astral one. */
const escapeCodePoint = (codePoint: number): string => {
  if (codePoint <= 0xff_ff) {
    return hex(codePoint);
  }
  const offset = codePoint - 0x1_00_00;
  return hex(0xd8_00 + Math.floor(offset / 0x4_00)) + hex(0xdc_00 + (offset % 0x4_00));
};

/**
 * @param source - JavaScript source.
 * @returns The source with every non-ASCII character written as a `\u` escape, and how many were rewritten.
 */
export const escapeNonAscii = (source: string): { readonly source: string; readonly escaped: number } => {
  let escaped = 0;
  const result = source.replaceAll(/\P{ASCII}/gu, (character) => {
    escaped += 1;
    return escapeCodePoint(character.codePointAt(0) ?? 0);
  });
  return { source: result, escaped };
};

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const file = process.argv[2];
  if (file === undefined) {
    console.error('usage: escape-worker-bundle.mts <bundle.js>');
    process.exit(1);
  }
  const { source, escaped } = escapeNonAscii(readFileSync(file, 'utf8'));
  writeFileSync(file, source, 'ascii');
  console.log(`escape-worker-bundle: ${escaped} non-ASCII characters escaped in ${file}`);
}
