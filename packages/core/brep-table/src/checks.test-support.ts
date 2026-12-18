/**
 * Checks shared by the fixture tests: reading gzipped tables, sampling faces against their boxes, and casting stored
 * kernel rays through the reference intersector.
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { recordWords } from '#constants.js';
import { faceRegion, recomputeDerived } from '#derived.js';
import { intersectRay } from '#intersect.js';
import { evaluateSurface, readSurface } from '#surface.js';
import type { Vector3 } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';

/**
 * Reads a gzipped table and validates it.
 *
 * @param path - The `.tft1.gz` file.
 * @param strict - Recompute derived boxes too.
 * @returns The table.
 */
export function readGzippedTable(path: string, strict = false): FaceTable {
  const bytes = new Uint8Array(gunzipSync(readFileSync(path)));
  const read = readFaceTable(bytes, { strict });
  if (!read.ok) {
    throw new Error(`${path}: ${read.issues.map((issue) => `${issue.code} ${issue.message}`).join('; ')}`);
  }
  return read.value;
}

/** A sampled point outside its face box. */
export type BoxViolation = Readonly<{ part: number; face: number; u: number; v: number; point: Vector3 }>;

/**
 * Samples every face on a grid over its parameter region and returns the points outside the face's written box.
 *
 * @param table - The table.
 * @param steps - Grid intervals in each direction.
 * @returns The violations and the number of points sampled.
 */
export function boxViolations(table: FaceTable, steps = 8): { violations: BoxViolation[]; sampled: number } {
  const violations: BoxViolation[] = [];
  let sampled = 0;
  for (let part = 0; part < table.header.parts.length; part++) {
    const words = partWordsOf(table, part);
    const faceCount = words.faces.length / recordWords.face;
    for (let face = 0; face < faceCount; face++) {
      const surface = readSurface(words, face);
      if (!surface) {
        continue;
      }
      const [u0, u1, v0, v1] = faceRegion(words, face);
      const box = words.faceBoxes.subarray(face * recordWords.faceBox, (face + 1) * recordWords.faceBox);
      const slack = 1e-6 * Math.max(1, ...[...box].map((value) => Math.abs(value)));
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps; j++) {
          const u = u0 + ((u1 - u0) * i) / steps;
          const v = v0 + ((v1 - v0) * j) / steps;
          const point = evaluateSurface(surface, u, v);
          if (!point) {
            continue;
          }
          sampled++;
          const inside = point.every((value, axis) => value >= box[axis]! - slack && value <= box[axis + 3]! + slack);
          if (!inside) {
            violations.push({ part, face, u, v, point });
          }
        }
      }
    }
  }
  return { violations, sampled };
}

/**
 * Clears every face box, recomputes all of them with {@link recomputeDerived} (what a host does after a program wrote a
 * face, T5 and AR9), then samples every face against its recomputed box.
 *
 * @param table - The table; its boxes are rewritten in place.
 * @param steps - Grid intervals in each direction.
 * @returns The violations and the number of points sampled.
 */
export function recomputedBoxViolations(table: FaceTable, steps = 8): { violations: BoxViolation[]; sampled: number } {
  const faces: Array<[number, number]> = [];
  for (let part = 0; part < table.header.parts.length; part++) {
    const boxes = table.floats(part, 'faceBoxes');
    boxes.fill(0);
    for (let face = 0; face * recordWords.faceBox < boxes.length; face++) {
      faces.push([part, face]);
    }
  }
  recomputeDerived(table, faces);
  return boxViolations(table, steps);
}

/** One kernel ray: origin, direction, `tMax`, and the kernel's nearest hit. */
export type KernelRay = Readonly<{
  origin: Vector3;
  direction: Vector3;
  tMax: number;
  hit: Readonly<{ t: number; point: Vector3; part: number; face: number }> | undefined;
}>;

/**
 * Reads the compact ray fixture of `src/fixtures/rays` (one array a ray, see its `columns`).
 *
 * @param path - The JSON file.
 * @returns The structure it was cast against and the rays.
 */
export function readCompactRays(path: string): { structure: string; rays: KernelRay[] } {
  const data = JSON.parse(readFileSync(path, 'utf8')) as { structure: string; rays: number[][] };
  return {
    structure: data.structure,
    rays: data.rays.map((row) => ({
      origin: [row[0]!, row[1]!, row[2]!],
      direction: [row[3]!, row[4]!, row[5]!],
      tMax: row[6]!,
      hit:
        row.length > 7
          ? { t: row[7]!, point: [row[8]!, row[9]!, row[10]!], part: row[11]!, face: row[12]! }
          : undefined,
    })),
  };
}

/**
 * Reads the kernel lane's ray file (`<id>.rays.json`, one object a ray).
 *
 * @param path - The JSON file.
 * @returns The structure it was cast against and the rays.
 */
export function readKernelRays(path: string): { structure: string; rays: KernelRay[] } {
  type Row = {
    origin: Vector3;
    direction: Vector3;
    tMax: number;
    // oxlint-disable-next-line typescript/no-restricted-types -- The kernel lane's JSON writes `null` for a miss.
    hit: { t: number; point: Vector3; part: number; face: { ordinal: number } } | null;
  };
  const data = JSON.parse(readFileSync(path, 'utf8')) as { structure: string; rays: Row[] };
  return {
    structure: data.structure,
    rays: data.rays.map((row) => ({
      origin: row.origin,
      direction: row.direction,
      tMax: row.tMax,
      hit: row.hit ? { t: row.hit.t, point: row.hit.point, part: row.hit.part, face: row.hit.face.ordinal } : undefined,
    })),
  };
}

/** The outcome of casting stored rays. */
export type RayComparison = Readonly<{
  rays: number;
  hits: number;
  /** Rays where one side hits and the other does not, or the points differ by more than the tolerance. */
  disagreements: number;
  /** Hits whose face ordinal differs from the kernel's. */
  faceMismatches: number;
  /** The largest point distance between agreeing hits, in mm. */
  worst: number;
}>;

/**
 * Casts each stored ray through {@link intersectRay} and compares with the kernel's hit.
 *
 * @param table - The table.
 * @param rays - The stored rays.
 * @param tolerance - Largest accepted point distance, in mm.
 * @returns The comparison.
 */
export function compareRays(table: FaceTable, rays: readonly KernelRay[], tolerance = 0.01): RayComparison {
  let hits = 0;
  let disagreements = 0;
  let faceMismatches = 0;
  let worst = 0;
  for (const ray of rays) {
    const hit = intersectRay(table, ray.origin, ray.direction, { tMax: ray.tMax });
    if (!hit || !ray.hit) {
      disagreements += hit === undefined && ray.hit === undefined ? 0 : 1;
      continue;
    }
    hits++;
    const distance = Math.hypot(
      hit.point[0] - ray.hit.point[0],
      hit.point[1] - ray.hit.point[1],
      hit.point[2] - ray.hit.point[2],
    );
    if (distance > tolerance) {
      disagreements++;
      continue;
    }
    worst = Math.max(worst, distance);
    if (hit.part !== ray.hit.part || hit.face !== ray.hit.face) {
      faceMismatches++;
    }
  }
  return { rays: rays.length, hits, disagreements, faceMismatches, worst };
}
