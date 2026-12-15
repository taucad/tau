import type { FieldProgram } from '#field-program.js';

/**
 * The authored location of a 1-based module position, through `sources`; undefined for a generated line, which a
 * host reports against the entry file with no line.
 * @public
 */
export function locateFieldSource(
  program: FieldProgram,
  position: Readonly<{ line: number; column: number }>,
): Readonly<{ file: string; line: number; column: number }> | undefined {
  const span = program.sources?.find(({ at, count }) => position.line >= at && position.line < at + count);
  return span ? { file: span.file, line: span.line + (position.line - span.at), column: position.column } : undefined;
}
