/* oxlint-disable no-bitwise -- A curve header packs its type and degree. */
/**
 * The same solid as a kernel may list it another time: its faces in another order, loops that start at another corner
 * and run the other way, plane frames turned inside their planes, and corners on straight edges.
 */
import { curveType, faceKind, recordWords } from '#constants.js';
import type { Transform } from '#input.js';
import { surfaceRecordLength } from '#records.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import { bitsOfFloat } from '#words.js';
import { writeFaceTable } from '#writer.js';

/** What to list otherwise. */
export type Relisting = Readonly<{
  /** Faces last to first. */
  faces?: boolean;
  /** Loops from another corner, the other way round. */
  loops?: boolean;
  /** Plane frames turned by this angle about their normal. */
  turn?: number;
  /** A corner in the middle of every line. */
  split?: boolean;
}>;

/**
 * List a table's faces another way.
 * @param table - The table.
 * @param how - What changes.
 * @returns A table that draws the same.
 */
export function relisted(
  table: FaceTable,
  { faces: isReversed, loops: isTurnedRound, turn = 0, split }: Relisting,
): FaceTable {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const parts = table.header.parts.map((part, partIndex) => {
    const words = partWordsOf(table, partIndex);
    const count = words.faces.length / recordWords.face;
    const order = Array.from({ length: count }, (_, face) => (isReversed ? count - 1 - face : face));
    const out = {
      faces: [] as number[],
      surfaces: [] as number[],
      loops: [] as number[],
      curves: [] as number[],
      poles: [] as number[],
    };
    for (const [ordinal, face] of order.entries()) {
      const at = face * recordWords.face;
      const kind = words.faces[at]!;
      const isTurned = kind === faceKind.plane && turn !== 0;
      const uv = (u: number, v: number): [number, number] => (isTurned ? [c * u + s * v, c * v - s * u] : [u, v]);
      const record = words.faces[at + 1]!;
      const surface = [...words.surfaces.subarray(record, record + surfaceRecordLength(kind, words.surfaces, record)!)];
      const f = words.surfaceFloats.subarray(record, record + 12);
      if (isTurned) {
        for (let row = 0; row < 3; row++) {
          surface[3 + row] = bitsOfFloat(c * f[3 + row]! + s * f[6 + row]!);
          surface[6 + row] = bitsOfFloat(c * f[6 + row]! - s * f[3 + row]!);
        }
      }
      const head = [...words.faces.subarray(at, at + recordWords.face)];
      [head[1], head[2], head[5]] = [out.surfaces.length, out.loops.length / recordWords.loop, ordinal];
      if (isTurned) {
        const [u0, u1, v0, v1] = [7, 8, 9, 10].map((word) => words.faceFloats[at + word]!) as [
          number,
          number,
          number,
          number,
        ];
        const corners = [uv(u0, v0), uv(u0, v1), uv(u1, v0), uv(u1, v1)];
        const [us, vs] = [corners.map(([u]) => u), corners.map(([, v]) => v)];
        for (const [word, value] of [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)].entries()) {
          head[7 + word] = bitsOfFloat(value);
        }
      }
      out.faces.push(...head);
      out.surfaces.push(...surface);
      const first = words.faces[at + 2]!;
      for (let loop = first; loop < first + words.faces[at + 3]!; loop++) {
        const from = words.loops[loop * 4]!;
        const curves: Array<Readonly<{ words: number[]; poles?: number[] }>> = [];
        for (let curve = from; curve < from + words.loops[loop * 4 + 1]!; curve++) {
          const own = [...words.curves.subarray(curve * 8, curve * 8 + 8)];
          const g = words.curveFloats.subarray(curve * 8, curve * 8 + 8);
          const type = own[0]! & 0xff;
          if (type === curveType.line) {
            const ends = [uv(g[1]!, g[2]!), uv(g[3]!, g[4]!)];
            const [a, b] = (isTurnedRound ? ends.toReversed() : ends) as [[number, number], [number, number]];
            const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            const line = (...values: number[]): number[] => [0, ...values.map((value) => bitsOfFloat(value)), 0, 0, 0];
            const pieces = split ? [line(...a, ...middle), line(...middle, ...b)] : [line(...a, ...b)];
            curves.push(...(isTurnedRound ? pieces.toReversed() : pieces).map((piece) => ({ words: piece })));
          } else if (type === curveType.arc) {
            const [u, v] = uv(g[1]!, g[2]!);
            const start = g[4]! - (isTurned ? turn : 0);
            const [angle, sweep] = isTurnedRound ? [start + g[5]!, -g[5]!] : [start, g[5]!];
            curves.push({
              words: [1, bitsOfFloat(u), bitsOfFloat(v), own[3]!, bitsOfFloat(angle), bitsOfFloat(sweep), 0, 0],
            });
          } else {
            const degree = (own[0]! >>> 8) & 15;
            const pole = own[1]! * 3;
            const poles = Array.from({ length: degree + 1 }, (_, index) => {
              const [u, v, w] = [0, 1, 2].map((word) => words.trimPoles[pole + index * 3 + word]!) as [
                number,
                number,
                number,
              ];
              return [...uv(u, v), w];
            });
            curves.push({ words: own, poles: (isTurnedRound ? poles.toReversed() : poles).flat() });
          }
        }
        if (isTurnedRound) {
          curves.reverse();
          curves.push(curves.shift()!);
        }
        out.loops.push(out.curves.length / 8, curves.length, words.loops[loop * 4 + 2]!, 0);
        for (const { words: own, poles } of curves) {
          if (poles) {
            own[1] = out.poles.length / 3;
            out.poles.push(...poles);
          }
          out.curves.push(...own);
        }
      }
    }
    return {
      name: part.name,
      componentId: part.componentId,
      selector: part.selector,
      closed: part.closed,
      material: part.material,
      tolerance: { surfaceFit: 0, trimApproximation: 0 },
      sections: {
        faces: Uint32Array.from(out.faces),
        surfaces: Uint32Array.from(out.surfaces),
        loops: Uint32Array.from(out.loops),
        curves: Uint32Array.from(out.curves),
        trimPoles: Float32Array.from(out.poles),
      },
    };
  });
  const placed = table.floats(-1, 'instances');
  const written = writeFaceTable({
    build: table.header.build,
    parts,
    instances: table.header.instances.map((instance, index) => ({
      ...instance,
      transform: [...placed.subarray(index * 16 + 4, index * 16 + 16)] as unknown as Transform,
    })),
    materials: Array.from({ length: table.words(-1, 'materials').length / 8 }, () => ({
      authored: false,
      colour: [0.7, 0.7, 0.7],
      opacity: 1,
      roughness: 0.5,
      metallic: 0,
    })),
  });
  if (!written.ok) {
    throw new Error(JSON.stringify(written.issues.slice(0, 3)));
  }
  const read = readFaceTable(written.value);
  if (!read.ok) {
    throw new Error(JSON.stringify(read.issues.slice(0, 3)));
  }
  return read.value;
}
