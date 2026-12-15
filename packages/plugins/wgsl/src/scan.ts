/** A 1-based position in a text, columns in UTF-16 code units (contract section 4.5). */
export type Position = Readonly<{ line: number; column: number }>;

/**
 * The text with every comment replaced by spaces, newlines kept, so offsets, lines and columns are unchanged.
 * Block comments nest, as WGSL's do.
 *
 * @param code - WGSL or WESL text.
 * @returns The text with comments blanked.
 */
export function blankComments(code: string): string {
  let out = '';
  let index = 0;
  while (index < code.length) {
    if (code.startsWith('//', index)) {
      while (index < code.length && code[index] !== '\n') {
        out += ' ';
        index += 1;
      }
      continue;
    }
    if (code.startsWith('/*', index)) {
      let depth = 0;
      do {
        if (code.startsWith('/*', index)) {
          depth += 1;
          out += '  ';
          index += 2;
        } else if (code.startsWith('*/', index)) {
          depth -= 1;
          out += '  ';
          index += 2;
        } else {
          out += code[index] === '\n' ? '\n' : ' ';
          index += 1;
        }
      } while (depth > 0 && index < code.length);
      continue;
    }
    out += code[index];
    index += 1;
  }
  return out;
}

/**
 * A locator for offsets of one text.
 *
 * @param code - The text.
 * @returns A function from a 0-based offset to its 1-based line and column.
 */
export function createLocator(code: string): (offset: number) => Position {
  const lineStarts = [0];
  for (const match of code.matchAll(/\n/gu)) {
    lineStarts.push(match.index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high + 1) / 2);
      if (lineStarts[middle]! <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return { line: low + 1, column: offset - lineStarts[low]! + 1 };
  };
}

/**
 * The brace depth before each offset of a comment-blanked text: 0 is module scope.
 *
 * @param blanked - Text with comments blanked.
 * @returns One depth per offset.
 */
export function braceDepths(blanked: string): Uint16Array {
  const depths = new Uint16Array(blanked.length + 1);
  let depth = 0;
  let from = 0;
  // Offsets are UTF-16 code units, as every other offset here: walk the braces, not the code points.
  for (const match of blanked.matchAll(/[{}]/gu)) {
    depths.fill(depth, from, match.index + 1);
    depth = match[0] === '{' ? depth + 1 : Math.max(0, depth - 1);
    from = match.index + 1;
  }
  depths.fill(depth, from);
  return depths;
}

const declaration = /\b(fn|struct|const|var|override|alias)\b\s*(?:<[^>]*>\s*)?([A-Za-z_]\w*)/gu;

/**
 * The names a module declares at module scope: functions, structs, constants, variables, overrides and aliases.
 *
 * @param blanked - Text with comments blanked.
 * @param depths - Its brace depths.
 * @returns Each name with the offset of its declaring keyword.
 */
export function moduleScopeNames(blanked: string, depths: Uint16Array): ReadonlyMap<string, number> {
  const names = new Map<string, number>();
  for (const match of blanked.matchAll(declaration)) {
    if (depths[match.index] === 0 && !names.has(match[2]!)) {
      names.set(match[2]!, match.index);
    }
  }
  return names;
}

const identifier = /[A-Za-z_]\w*/gu;

/** The first character of the run of word characters and dots that ends just before `offset`. */
const numberStart = (text: string, offset: number): string => {
  let start = offset;
  while (start > 0 && /[\w.]/u.test(text[start - 1]!)) {
    start -= 1;
  }
  return text[start] ?? '';
};

/**
 * Prefix every module-scope name, at its declaration and every use, with `prefix` (contract section 3: `m_`). A
 * member access (`a.name`) and a struct member declaration keep their names; a local or parameter that shadows a
 * module-scope name is renamed with it, which keeps its meaning. Lines and line count are unchanged.
 *
 * @param code - A linked, lowered module.
 * @param prefix - The prefix.
 * @returns The prefixed module and the renamed names.
 */
export function prefixModuleNames(
  code: string,
  prefix: string,
): Readonly<{ code: string; renamed: ReadonlyMap<string, string> }> {
  const blanked = blankComments(code);
  const depths = braceDepths(blanked);
  const names = moduleScopeNames(blanked, depths);
  const renamed = new Map([...names.keys()].map((name) => [name, `${prefix}${name}`]));
  const structBodies = [...blanked.matchAll(/\bstruct\s+\w+\s*\{/gu)].map((match) => {
    const start = match.index + match[0].length;
    let end = start;
    while (end < blanked.length && !(blanked[end] === '}' && depths[end] === depths[start])) {
      end += 1;
    }
    return [start, end] as const;
  });
  const inStructBody = (offset: number): boolean =>
    structBodies.some(([start, end]) => offset >= start && offset < end);
  let out = '';
  let last = 0;
  for (const match of blanked.matchAll(identifier)) {
    const name = match[0];
    const replacement = renamed.get(name);
    // A name inside a number (`1.0e5`, `2u`, `0x1f`) is not an identifier.
    if (
      replacement === undefined ||
      (/[\w.]/u.test(blanked[match.index - 1] ?? ' ') && /\d/u.test(numberStart(blanked, match.index)))
    ) {
      continue;
    }
    let before = match.index - 1;
    while (before >= 0 && /\s/u.test(blanked[before]!)) {
      before -= 1;
    }
    if (blanked[before] === '.') {
      continue;
    }
    if (inStructBody(match.index) && /^\s*:/u.test(blanked.slice(match.index + name.length))) {
      continue;
    }
    out += code.slice(last, match.index) + replacement;
    last = match.index + name.length;
  }
  out += code.slice(last);
  return { code: out, renamed };
}
