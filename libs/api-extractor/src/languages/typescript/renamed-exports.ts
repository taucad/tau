/**
 * Declaration bundlers rename a declaration to `Name_2` when the module also exports a value named `Name`.
 * `@taulabs/replicad` 1.2.1-taulabs.2 exports each class and many functions through a routing proxy, so its bundled
 * declarations read `export declare const Sketch: typeof Sketch_2;` (or `typeof drawModule.Drawing` through a
 * namespace) beside `export declare type Sketch = Sketch_2;` and an unexported `declare class Sketch_2`. The checker
 * then sees `Sketch` as a constant whose type carries only static members, and the class's members drop out of the
 * corpus.
 *
 * {@link unwrapRenamedExports} restores the declaration under its exported name. The const and type alias lines are
 * blanked rather than removed, so every other declaration keeps its source line.
 */

/** `Name_2`: a name the bundler may have renamed. */
const renamedPattern = /\b[\w$]+_\d+\b/gu;

/**
 * A comment, a string literal or other text. A comment follows the rename, so JSDoc names the declaration by its
 * exported name; a string literal (`"Foo_2"` as a literal type) keeps its text.
 */
const tokenPattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^/"']+|\//gu;

/** `export declare const Name: typeof <target>;`: a value re-export. */
const constPattern = /^export declare const (?<name>[\w$]+): typeof (?<target>[\w$.]+);$/u;

/** `export declare type Name<…> = Name_2<…>;`: the type side of a renamed declaration. */
const aliasPattern = /^export declare type (?<name>[\w$]+)(?:<.*>)? = (?<target>[\w$]+)(?:<.*>)?;$/u;

/**
 * The declarations of `source` under their exported names, for every value that re-exports a declaration the bundler
 * renamed (`Name` for `Name_2`). A file with no such value comes back unchanged.
 *
 * @param source - A bundled declaration file.
 * @returns The text with `Name_2` renamed to `Name`, exported, and its re-export lines blanked.
 * @internal
 */
export function unwrapRenamedExports(source: string): string {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const consts = new Map<string, string>();
  for (const line of lines) {
    const match = constPattern.exec(line);
    if (match) {
      consts.set(match.groups!['name']!, match.groups!['target']!);
    }
  }

  // The exported name of each renamed declaration: `Sketch` for `Sketch_2`, when `Sketch` is a value re-export.
  const renames = new Map<string, string>();
  const addRename = (name: string, target: string): void => {
    if (target.startsWith(`${name}_`) && /^\d+$/u.test(target.slice(name.length + 1)) && consts.has(name)) {
      renames.set(target, name);
    }
  };
  for (const [name, target] of consts) {
    addRename(name, target);
  }
  for (const line of lines) {
    const match = aliasPattern.exec(line);
    if (match) {
      addRename(match.groups!['name']!, match.groups!['target']!);
    }
  }
  if (renames.size === 0) {
    return source;
  }

  const exported = new Set(renames.values());
  const rename = (identifier: string): string => renames.get(identifier) ?? identifier;
  return lines
    .map((line) => {
      const name = (constPattern.exec(line) ?? aliasPattern.exec(line))?.groups?.['name'];
      return name !== undefined && exported.has(name) ? '' : line;
    })
    .join('\n')
    .replaceAll(tokenPattern, (token) =>
      token.startsWith('"') || token.startsWith("'") ? token : token.replaceAll(renamedPattern, rename),
    )
    .replaceAll(
      /^declare (?<keyword>abstract class|class|function|const|interface|enum) (?<name>[\w$]+)\b/gmu,
      (declaration, _keyword: string, name: string) => (exported.has(name) ? `export ${declaration}` : declaration),
    );
}
