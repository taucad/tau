/**
 * The OpenSCAD libraries that come with the kernel, so that `include <BOSL2/std.scad>` works in a project that does not
 * hold them. A project's own copy comes first.
 *
 * BOSL2 2.0.747 (commit afe82db884ee4409aa76ecfcfbbf54d446964af1) is by Revar Desmera and others, BSD 2-Clause; its
 * convex hull comes from scad-utils by Oskar Linde, MIT. See `licenses/` and `build-libraries.ts`.
 */

/** Part of the kernel's version: a library's update makes other shapes. */
export const librariesVersion = 'bosl2.747-1';

/**
 * Whether a path as a model writes it names a file of a library.
 *
 * @param path - The path between the brackets of `include` or `use`.
 * @returns Whether to look for it in {@link readLibraries}.
 */
export const isLibraryPath = (path: string): boolean => path.startsWith('BOSL2/');

let libraries: Promise<ReadonlyMap<string, string>> | undefined;

/**
 * Every library file by its path. Loaded and unpacked once, when a model first needs one.
 *
 * @returns The files.
 */
export const readLibraries = async (): Promise<ReadonlyMap<string, string>> => {
  libraries ??= (async () => {
    const { packed } = await import('#libraries/bosl2.js');
    // oxlint-disable-next-line no-restricted-globals -- one native call, for a string that this package wrote itself
    const stream = new Blob([Uint8Array.from(atob(packed), (character) => character.codePointAt(0) ?? 0)])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    const files = (await new Response(stream).json()) as Readonly<Record<string, string>>;
    return new Map(Object.entries(files));
  })();
  return libraries;
};
