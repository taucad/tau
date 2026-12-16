import type { FieldSourceSpan } from '@taucad/field-core';
import { RecordResolver, link } from 'wesl';

import { tauLibrary } from '#library/tau-library.js';
import type { Position } from '#scan.js';

/** A located problem in an authored file (a rooted project path). */
export type LocatedProblem = Readonly<{ message: string; file: string; position?: Position }>;

/** The linked module and where its lines came from. */
export type LinkedModule = Readonly<{ code: string; sources: readonly FieldSourceSpan[] }>;

/** A linked module and the rooted paths of the authored files wesl read for it, the entry first. */
export type LinkResult = Readonly<{ linked: LinkedModule; files: readonly string[] }>;

/** The module key wesl reports for a file: `./a/b.wgsl` and `./a/b.wesl` both read as `./a/b`. */
const moduleKey = (path: string): string => path.replace(/\.w[ge]sl$/u, '');

const library = {
  name: 'tau',
  edition: '2026_pre',
  modules: Object.fromEntries(Object.entries(tauLibrary).map(([name, text]) => [`./${name}.wesl`, text])),
};

/**
 * The authored file and position of a linker error, read from `weslLocation` or from the `file:line:column` that
 * starts a parse error's message.
 */
const locateLinkError = (error: unknown, files: ReadonlyMap<string, string>, entry: string): LocatedProblem => {
  const message = error instanceof Error ? error.message : String(error);
  const located = (error as { weslLocation?: { file?: string; line?: number; column?: number } } | undefined)
    ?.weslLocation;
  const head = /^(\.\/[^\s:]+):(\d+):(\d+)\s+error:\s*/u.exec(message);
  const file = located?.file ?? head?.[1];
  const line = located?.line ?? (head ? Number(head[2]) : undefined);
  const column = located?.column ?? (head ? Number(head[3]) : undefined);
  const firstLine = (head ? message.slice(head[0].length) : message).split('\n')[0]!.replace(/\s+undefined$/u, '');
  const authored = file === undefined ? undefined : files.get(moduleKey(file));
  return {
    message: firstLine.replace(/ in file: \S+$/u, ''),
    file: authored ?? entry,
    ...(authored !== undefined && line !== undefined && column !== undefined ? { position: { line, column } } : {}),
  };
};

/**
 * Link an entry file against the project's other `.wgsl`/`.wesl` files and the `tau` library (contract section 4),
 * and map every line of the result to its authored file. Library lines have no span: an error there is reported
 * against the entry with no line.
 *
 * @param input - The entry's rooted path, and every candidate file's rooted path and text (the entry included);
 *   paths of the others are relative to the entry's folder for `package::` imports.
 * @returns The linked module and the files it read (the entry and its import closure; wesl parses a candidate only
 *   when an import reaches it), or the linker's located problem.
 */
export async function linkModel(
  input: Readonly<{ entry: string; files: ReadonlyMap<string, string> }>,
): Promise<LinkResult | Readonly<{ problem: LocatedProblem }>> {
  const folder = input.entry.includes('/') ? input.entry.slice(0, input.entry.lastIndexOf('/') + 1) : '';
  const relative = (path: string): string => `./${path.slice(folder.length)}`;
  const weslSource = Object.fromEntries([...input.files].map(([path, text]) => [relative(path), text]));
  // The linker reads `x.wesl` before `x.wgsl` for `package::x`; a map keeps the last entry, so `.wesl` goes last.
  const byKey = new Map(
    [...input.files.keys()]
      .toSorted((left, right) => Number(left.endsWith('.wesl')) - Number(right.endsWith('.wesl')))
      .map((path) => [moduleKey(relative(path)), path]),
  );
  const project = new RecordResolver(weslSource);
  const read = new Set<string>();
  const resolver = {
    resolveModule: (modulePath: string) => {
      const ast = project.resolveModule(modulePath);
      const file = ast && byKey.get(`./${modulePath.split('::').slice(1).join('/')}`);
      if (file !== undefined) {
        read.add(file);
      }
      return ast;
    },
  };
  let result: Awaited<ReturnType<typeof link>>;
  try {
    result = await link({ resolver, rootModuleName: relative(input.entry), libs: [library] });
  } catch (error) {
    return { problem: locateLinkError(error, byKey, input.entry) };
  }
  const code = result.dest;
  const sources: Array<{ file: string; at: number; line: number; count: number }> = [];
  let start = 0;
  let index = 0;
  while (start <= code.length) {
    const end = code.indexOf('\n', start);
    const text = code.slice(start, end === -1 ? code.length : end);
    index += 1;
    if (text.trim() !== '') {
      const at = result.sourceMap.destToSrc(start + (text.length - text.trimStart().length));
      const file = byKey.get(moduleKey(String(at.src.path ?? '')));
      if (file !== undefined) {
        const line = at.src.text.slice(0, at.position).split('\n').length;
        const last = sources.at(-1);
        if (last?.file === file && last.at + last.count === index && last.line + last.count === line) {
          last.count += 1;
        } else {
          sources.push({ file, at: index, line, count: 1 });
        }
      }
    }
    if (end === -1) {
      break;
    }
    start = end + 1;
  }
  return { linked: { code, sources }, files: [input.entry, ...[...read].filter((file) => file !== input.entry)] };
}

/**
 * The authored file and line of a 1-based line of the linked module (contract section 5, rule 7).
 *
 * @param sources - The module's spans.
 * @param line - A module line.
 * @returns The authored file and line, or `undefined` for a line with no span.
 */
export function mapModuleLine(
  sources: readonly FieldSourceSpan[],
  line: number,
): Readonly<{ file: string; line: number }> | undefined {
  const span = sources.find(({ at, count }) => line >= at && line < at + count);
  return span ? { file: span.file, line: span.line + (line - span.at) } : undefined;
}
