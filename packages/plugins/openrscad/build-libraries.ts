/**
 * Packs the OpenSCAD libraries that come with the kernel: `node build-libraries.ts <folder>` from this directory, where
 * the folder is a checkout of BOSL2 (<https://github.com/BelfrySCAD/BOSL2>) at the commit `src/openrscad-libraries.ts` names.
 *
 * Comments go, since only the engine reads the text, but each line stays where it was. Two parts of BOSL2 are left out
 * because Tau may not pass them on: `isosurface.scad`, whose tables come from a page without a licence, and the
 * `snap_pin` modules of `joiners.scad`, which are under a ShareAlike licence. Check a new version's comments for more.
 * `BOSL2`'s own licences are in `licenses/`.
 *
 * One line is changed: `vnf_polyhedron` first joins the points that lie within 1e-7 of each other. The two ends of a
 * thread meet to the last digit only, and the engine, unlike OpenSCAD, does not join them, so a cut would fail.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { gzipSync } from 'node:zlib';

const [folder] = process.argv.slice(2);
if (folder === undefined) {
  throw new TypeError('Usage: node build-libraries.ts <folder with BOSL2>');
}

const leftOut = new Set(['isosurface.scad']);

/**
 * OpenSCAD text without its comments.
 *
 * @param source - The text.
 * @returns The same lines with their comments and trailing space gone.
 */
const withoutComments = (source: string): string =>
  source
    .replaceAll('\r\n', '\n')
    .replaceAll(/"(?:\\[\s\S]|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, (found) =>
      found.startsWith('"') ? found : found.replaceAll(/[^\n]/gu, ''),
    )
    .replaceAll(/[\t ]+$/gmu, '');

const unwelded = 'polyhedron(vnf[0], vnf[1], convexity=convexity);';
const welded = 'let(merged=vnf_merge_points(vnf,1e-7)) polyhedron(merged[0], merged[1], convexity=convexity);';

const files: Record<string, string> = {};
for (const name of readdirSync(folder).toSorted()) {
  if (name.endsWith('.scad') && !leftOut.has(name)) {
    const text = withoutComments(readFileSync(join(folder, name), 'utf8'));
    if (/^module snap_pin/mu.test(text)) {
      throw new Error(`${name} holds snap_pin, which is under a ShareAlike licence: remove it first.`);
    }
    files[`BOSL2/${name}`] = text;
  }
}
const meshes = files['BOSL2/vnf.scad'];
if (meshes?.split(unwelded).length !== 2) {
  throw new Error(
    'vnf.scad no longer makes its polyhedron on one known line: look again at how its points are joined.',
  );
}
files['BOSL2/vnf.scad'] = meshes.replace(unwelded, welded);
const packed = gzipSync(JSON.stringify(files), { level: 9 }).toString('base64');
writeFileSync(
  new URL('src/libraries/bosl2.ts', import.meta.url),
  `/** BOSL2 without its comments, as gzipped JSON in base64. Written by \`build-libraries.ts\`. */\nexport const packed =\n  '${packed}';\n`,
);
console.log(`${Object.keys(files).length} files, ${packed.length} characters`);
