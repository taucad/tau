/**
 * Builds Tau's local KiCad model pack: `node build-kicad-pack.ts` from this directory.
 *
 * For each entry of `src/engine/kicad-catalog.ts` it downloads the footprint as circuit JSON and its STEP
 * model from kicad-mod-cache.tscircuit.com (a mirror of the official KiCad footprint and
 * kicad-packages3D libraries), tessellates the STEP with occt-import-js, and writes one GLB per
 * model into `src/assets/kicad/`. GLBs keep KiCad's native frame (Z-up millimetres, footprint
 * origin), which is the frame circuit-json-to-gltf expects for `model_glb_url` and `model_step_url`.
 *
 * Two-terminal chip parts keep KiCad's footprint and take Tau's own body instead (`src/chip-bodies.ts`); those are
 * written on every run, without the network.
 *
 * Entries whose footprint and model are already in `src/assets/kicad/` are kept as they are; pass `--all` to rebuild
 * every entry (after a tessellation change). Every entry, built or kept, must then pass the pack check
 * (`src/kicad-pack-check.ts`): its model, in its own frame, sits on its own footprint's drills and pads. The build fails
 * naming each entry that does not. The mirror rate-limits bursts, so requests go one at a time, at most one
 * every three seconds, and a refused request (HTTP 429) waits and retries.
 *
 * The pack is versioned by `kicadPackVersion` in `src/kicad-pack.ts`; bump it whenever entries or
 * the tessellation change so cached renders are invalidated.
 */

// oxlint-disable-next-line typescript/triple-slash-reference -- occt-import-js ships no declarations; reuse the brep kernel's.
/// <reference path='../brep/src/types/occt-import-js.d.ts' />
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import { Document, NodeIO, VertexLayout } from '@gltf-transform/core';
import type { Material } from '@gltf-transform/core';
import { dedup, flatten, join, weld } from '@gltf-transform/functions';
import { srgbToLinear } from '@taucad/geometry-core';
import occtImportJs from 'occt-import-js';
import type { OcctImportJs, RgbColor } from 'occt-import-js';

import { chipBody } from '#chip-bodies.js';
import type { ChipPart } from '#chip-bodies.js';
import { kicadCatalog as kicadPack } from '#engine/kicad-catalog.js';
import { packEntryFailure } from '#kicad-pack-check.js';
import { kicadFootprintCacheUrl, packFootprintElements } from '#kicad-pack.js';
import type { KicadPackEntry } from '#kicad-pack.js';
import { kicadPalette } from '#engine/presentation-materials.js';

/** The least time between two requests to the mirror. Milliseconds. */
const requestSpacing = 3000;
/** The first wait after the mirror refuses a request; each further refusal waits one more of it. Milliseconds. */
const retryWait = 60_000;
const maxAttempts = 5;
/** When the last request went out. Milliseconds since the epoch. */
let lastRequest = 0;

/**
 * Fetches one URL from the mirror, spaced from the previous request and retried with a growing wait on HTTP 429.
 *
 * @param url - The mirror URL.
 * @param attempt - Which attempt this is, from 1.
 * @returns The successful response.
 */
const fetchOk = async (url: string, attempt = 1): Promise<Response> => {
  await sleep(Math.max(0, lastRequest + requestSpacing - Date.now()));
  lastRequest = Date.now();
  const response = await fetch(url);
  if (response.status === 429 && attempt < maxAttempts) {
    console.warn(`${url}: HTTP 429, retrying in ${(retryWait * attempt) / 1000} s`);
    await sleep(retryWait * attempt);
    return fetchOk(url, attempt + 1);
  }
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  return response;
};

const stepToGlb = async (
  occt: OcctImportJs,
  step: Uint8Array<ArrayBuffer>,
): Promise<{ glb: Uint8Array<ArrayBuffer>; triangles: number }> => {
  // oxlint-disable-next-line eslint/new-cap -- occt-import-js names its methods in PascalCase.
  const result = occt.ReadStepFile(step, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.002,
    angularDeflection: 0.25,
  });
  if (!result.success) {
    throw new Error('occt-import-js could not read the STEP file');
  }
  const document = new Document();
  const buffer = document.createBuffer();
  const mesh = document.createMesh();
  const materials = new Map<string, Material>();
  // The occt-import-js reader returns STEP colours as linear RGB (OCCT's Quantity_TOC_RGB), which is what glTF stores. The
  // converter copies the factor through, and the kernel's presentation pass decodes it back to the sRGB of KiCad's
  // named palette (`presentation-materials.ts`).
  const materialFor = (color: RgbColor | undefined): Material => {
    const key = color ? color.map((value) => value.toFixed(3)).join(',') : 'default';
    let material = materials.get(key);
    if (!material) {
      material = document
        .createMaterial()
        .setBaseColorFactor(color ? [...color, 1] : [0.6, 0.6, 0.6, 1])
        .setMetallicFactor(0)
        .setRoughnessFactor(0.6);
      materials.set(key, material);
    }
    return material;
  };
  let triangles = 0;
  for (const part of result.meshes) {
    const positions = part.attributes.position.array;
    const normals = part.attributes.normal?.array;
    const indices = part.index.array;
    const faces =
      part.brep_faces.length > 0 ? part.brep_faces : [{ first: 0, last: indices.length / 3 - 1, color: part.color }];
    for (const face of faces) {
      const slice = indices.slice(face.first * 3, (face.last + 1) * 3);
      const used = [...new Set(slice)];
      const remap = new Map(used.map((vertex, index) => [vertex, index]));
      const position = new Float32Array(used.length * 3);
      const normal = new Float32Array(used.length * 3);
      for (const [index, vertex] of used.entries()) {
        for (let axis = 0; axis < 3; axis++) {
          position[index * 3 + axis] = positions[vertex * 3 + axis] ?? 0;
          normal[index * 3 + axis] = normals?.[vertex * 3 + axis] ?? 0;
        }
      }
      const primitive = document
        .createPrimitive()
        .setMaterial(materialFor(face.color ?? part.color))
        .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(position).setBuffer(buffer))
        .setIndices(
          document
            .createAccessor()
            .setType('SCALAR')
            .setArray(new Uint32Array(slice.map((vertex) => remap.get(vertex) ?? 0)))
            .setBuffer(buffer),
        );
      if (normals) {
        primitive.setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(normal).setBuffer(buffer));
      }
      mesh.addPrimitive(primitive);
      triangles += slice.length / 3;
    }
  }
  document.createScene().addChild(document.createNode().setMesh(mesh));
  await document.transform(dedup(), flatten(), join(), weld());
  // The converter's GLB reader ignores `byteStride`, so attributes must not be interleaved.
  const glb = await new NodeIO().setVertexLayout(VertexLayout.SEPARATE).writeBinary(document);
  return { glb, triangles };
};

/**
 * Writes one of Tau's own bodies as a GLB, coloured as KiCad's STEP models are: its palette, stored linear.
 *
 * @param parts - The body's coloured parts.
 * @returns The GLB.
 */
const chipToGlb = async (parts: readonly ChipPart[]): Promise<Uint8Array<ArrayBuffer>> => {
  const document = new Document();
  const buffer = document.createBuffer();
  const mesh = document.createMesh();
  for (const { color, mesh: part } of parts) {
    const [r, g, b] = kicadPalette[color];
    const attribute = (values: readonly number[]) =>
      document.createAccessor().setType('VEC3').setArray(new Float32Array(values)).setBuffer(buffer);
    mesh.addPrimitive(
      document
        .createPrimitive()
        .setMaterial(
          document
            .createMaterial()
            .setBaseColorFactor([srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), 1])
            .setMetallicFactor(0)
            .setRoughnessFactor(0.6),
        )
        .setAttribute('POSITION', attribute(part.positions))
        .setAttribute('NORMAL', attribute(part.normals))
        .setIndices(
          document.createAccessor().setType('SCALAR').setArray(new Uint16Array(part.indices)).setBuffer(buffer),
        ),
    );
  }
  document.createScene().addChild(document.createNode().setMesh(mesh));
  // Joins the two metal ends, which share a material.
  await document.transform(dedup(), join());
  return new NodeIO().setVertexLayout(VertexLayout.SEPARATE).writeBinary(document);
};

/**
 * Downloads one entry's footprint and STEP, and writes its footprint JSON and GLB. An entry whose body Tau models needs
 * no STEP.
 *
 * @param occt - The STEP reader.
 * @param entry - The pack entry to build.
 */
const buildEntry = async (occt: OcctImportJs, entry: KicadPackEntry): Promise<void> => {
  const footprintResponse = await fetchOk(`${kicadFootprintCacheUrl}/${entry.name}.circuit.json`);
  const footprint = (await footprintResponse.json()) as unknown[];
  writeFileSync(entry.footprint, `${JSON.stringify(packFootprintElements(footprint))}\n`);
  if (chipBody(entry.name)) {
    return;
  }
  const stepResponse = await fetchOk(`${kicadFootprintCacheUrl}/${entry.name}.step`);
  const step = new Uint8Array(await stepResponse.arrayBuffer());
  const { glb, triangles } = await stepToGlb(occt, step);
  writeFileSync(entry.model, glb);
  const digest = createHash('sha256').update(glb).digest('hex').slice(0, 12);
  console.log(`${entry.name}: ${triangles} triangles, ${glb.byteLength} bytes, sha256 ${digest}`);
};

const occt = await occtImportJs();
const rebuildAll = process.argv.includes('--all');
for (const entry of kicadPack) {
  const chip = chipBody(entry.name);
  if (rebuildAll || !existsSync(entry.footprint) || (!chip && !existsSync(entry.model))) {
    // One entry at a time keeps requests under the mirror's rate limit and the STEP reader's heap small.
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential by design, see above.
    await buildEntry(occt, entry);
  }
  if (chip) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a few milliseconds each.
    writeFileSync(entry.model, await chipToGlb(chip));
  }
}

// The pack check (part-alignment audit A4): a model off its own footprint would be placed off every part it serves.
const io = new NodeIO();
const failures: string[] = [];
for (const entry of kicadPack) {
  const footprint = JSON.parse(readFileSync(entry.footprint, 'utf8')) as unknown[];
  // oxlint-disable-next-line eslint/no-await-in-loop -- one model at a time keeps the heap small.
  const failure = packEntryFailure(entry.name, footprint, await io.readBinary(readFileSync(entry.model)));
  if (failure) {
    failures.push(failure);
  }
}
if (failures.length > 0) {
  throw new Error(`Pack models off their own footprint:\n${failures.join('\n')}`);
}
console.log(`${kicadPack.length} entries sit on their own footprints.`);
