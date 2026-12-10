/**
 * Project-file references: 3D models and footprints that sit in the project rather than on a host.
 *
 * A reference is a root-relative path (`/models/part.step`, what an `import url from './part.glb'` evaluates to) or a
 * relative one (`./part.obj`). Both resolve against the project root, as upstream's `resolveStaticFileImport` resolves
 * them against `platform.projectBaseUrl`; Tau sets no base URL, so the handle keeps the reference exactly as authored.
 * The kernel reads the bytes from the runtime filesystem, and its `resolve` lists every referenced file as a build
 * dependency so editing one re-renders the board.
 */

import { resolveRootedPath } from '@taucad/runtime/kernel';

/** Reads one project file's bytes, or `undefined` when the project has no such file. */
export type ReadProjectFile = (path: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;

/** The extensions of files a reference may name: tscircuit's static assets. */
const referenceExtensions = ['glb', 'gltf', 'obj', 'stl', 'step', 'stp', 'kicad_mod'];

const referenceInSource = new RegExp(
  String.raw`(["'\x60])(\.?/(?!/)[^"'\x60\\\n?#]*\.(?:${referenceExtensions.join('|')}))(?:[?#][^"'\x60\\\n]*)?\1`,
  'giu',
);

/**
 * The canonical project path a reference names, or `undefined` when it is not a project-file reference (a URL, a
 * `data:` URL, a footprinter string) or would leave the project.
 * @param reference - A model or footprint reference as authored.
 * @returns The root-relative project path, without query or fragment.
 */
export const projectPathOfReference = (reference: string): string | undefined => {
  const match = /^\.?\/(?!\/)([^?#]*)/u.exec(reference);
  if (!match?.[1]) {
    return undefined;
  }
  try {
    return resolveRootedPath(decodeURIComponent(match[1])) || undefined;
  } catch {
    return undefined;
  }
};

/**
 * The project files a bundle names as string literals (`cadModel={{ objUrl: './part.obj' }}`), so the kernel can
 * list them as dependencies. Only literal spellings are seen; a path built at run time is not.
 * @param code - Bundled module code.
 * @returns Canonical project paths, sorted and without duplicates.
 */
export const projectReferencesIn = (code: string): string[] => {
  const paths = new Set<string>();
  for (const match of code.matchAll(referenceInSource)) {
    const path = projectPathOfReference(match[2] ?? '');
    if (path) {
      paths.add(path);
    }
  }
  return [...paths].sort();
};

/**
 * A {@link ReadProjectFile} over the runtime filesystem.
 * @param filesystem - The kernel runtime's rooted filesystem.
 * @returns A reader that answers `undefined` for a missing file.
 */
export const projectFileReader =
  (filesystem: {
    exists(path: string): Promise<boolean>;
    readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  }): ReadProjectFile =>
  async (path) =>
    (await filesystem.exists(path)) ? filesystem.readFile(path) : undefined;
