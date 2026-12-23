/**
 * The evaluated grids of Bézier-set faces (BRep WGSL blueprint, work package W41): how many cells a patch is evaluated
 * at, chosen on the host from the control net, before anything is allocated.
 *
 * The bound is on the same-parameter error: the distance between the surface at `(u, v)` and the grid's triangle at the
 * same `(u, v)`. That is the distance that matters twice, for the depth and for where a trim is drawn (the trim test
 * reads the interpolated `(u, v)`). For a linear interpolant over a right triangle with legs `hu` and `hv` it is at most
 * `(hu² Muu + 2 hu hv Muv + hv² Mvv) / 8`, with `M` the largest second derivatives over the patch (Filip, Magedson and
 * Markot, 1986). {@link faceBends} bounds those from the poles, for polynomial and rational patches.
 */

import { faceKind } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';

import { brepGridCells, brepGridLevels } from '#graphics/three/materials/brep-table-wgsl.js';

/**
 * The chord a grid is chosen for, in millimetres of the scene: the largest same-parameter error it may leave. It is
 * `1e-4 × the part's box diagonal` at the largest scale it is drawn at, held between {@link brepGridChordFloor} and
 * {@link brepGridChordCeiling}.
 */
export const brepGridChordFraction = 1e-4;

/** The smallest chord a grid is chosen for, in millimetres. */
export const brepGridChordFloor = 1e-3;

/**
 * The largest chord a grid is chosen for, in millimetres, whatever the part's size. The depth error along a ray is about
 * the chord over the sine of the angle between the ray and the surface, so 0.005 mm keeps it within A2's 0.05 mm for
 * every ray more than 5.7° off the surface. No fixed grid holds a line along the ray at a silhouette (rays less than 4°
 * off the surface are measured up to 0.23 mm out), so A2 leaves those pixels out (PA-4 § 3). The distance to the surface
 * is within the chord at every angle.
 */
export const brepGridChordCeiling = 5e-3;

/** The most sub-patches a patch is split into along each direction. */
export const brepGridMaxSplit = 64;

/**
 * The most triangles the grids of a table may draw; a table over it is refused with `TABLE_OVER_BUDGET`, and the mesh
 * view stays. It is over twice the largest example's (a worm gear of 83,230 patches draws 3.6 million).
 */
export const brepGridMaxTriangles = 2 ** 23;

/**
 * The most Bézier poles of a table whose bounds are tightened by quartering each patch first ({@link faceBends}). That
 * costs about ten times the plain bound a pole, so a table of many patches goes without.
 */
const refinedPoles = 32_768;

/**
 * The most poles one step of a plan reads: some tenths of a millisecond of code the browser has compiled, and a few
 * milliseconds of code it runs for the first time. A rational or a refined net costs about ten times as much a pole.
 */
const polesPerStep = 8192;
const costlyPolesPerStep = 256;

/** Runs a computation cut into steps to its end at once. */
export const finishSteps = <Result>(steps: Generator<void, Result, void>): Result => {
  let step = steps.next();
  while (step.done !== true) {
    step = steps.next();
  }
  return step.value;
};

/** Bounds of a face's second derivatives over all its patches, in millimetres: along `u`, along `v`, and mixed. */
export type BrepGridBend = Readonly<{
  alongU: number;
  alongV: number;
  mixed: number;
}>;

/**
 * The grid of one Bézier-set face, the same for each of its patches, so their shared edges are evaluated at the same
 * parameters.
 *
 * @public
 */
export type BrepGridSplit = Readonly<{
  /** Cells one grid instance draws along `u` and `v`: a level of `brepGridLevels`. */
  cells: readonly [number, number];
  /** Sub-patches along `u` and `v`, each in `[1, brepGridMaxSplit]`. */
  su: number;
  sv: number;
  /** The bound of the same-parameter error this grid leaves, in millimetres. Over the chord only at the split's cap. */
  error: number;
}>;

/** Scratch: one column of poles and its differences along `u` (six numbers a pole, at most 14 poles). */
const column = new Float64Array(14 * 6);

/** Scratch: one patch's poles, moved to its own middle and still homogeneous. */
const centred = new Float64Array(14 * 14 * 4);

/** Whether every weight of the scanned patches was 1, and the largest squared differences found. */
type NetScan = {
  polynomial: boolean;
  alongU: number;
  alongV: number;
  mixed: number;
};

/**
 * The largest second differences of consecutive polynomial patches, squared. One pass over the poles with nothing
 * allocated: this is the loop a table of many patches spends its time in.
 */
// oxlint-disable-next-line max-params -- The record's floats, where its patches start and how many, and their degrees.
const scanNets = (floats: Float32Array, first: number, patches: number, degreeU: number, degreeV: number): NetScan => {
  const rowWords = 4 * (degreeU + 1);
  const patchWords = 4 + rowWords * (degreeV + 1);
  let polynomial = true;
  let alongU = 0;
  let alongV = 0;
  let mixed = 0;
  // Kept from the pole before along v, and always set at j = 0 or 1 before they are read.
  let px = 0;
  let py = 0;
  let pz = 0;
  let vx = 0;
  let vy = 0;
  let vz = 0;
  let ux = 0;
  let uy = 0;
  let uz = 0;
  for (let patch = 0, base = first; patch < patches; patch++, base += patchWords) {
    for (let i = 0; i <= degreeU; i++) {
      let at = base + i * 4;
      for (let j = 0, k = 0; j <= degreeV; j++, at += rowWords, k += 6) {
        const x = floats[at]!;
        const y = floats[at + 1]!;
        const z = floats[at + 2]!;
        if (floats[at + 3]! !== 1) {
          polynomial = false;
        }
        if (j > 0) {
          const dx = x - px;
          const dy = y - py;
          const dz = z - pz;
          if (j > 1) {
            const bendV1 = (dx - vx) ** 2 + (dy - vy) ** 2 + (dz - vz) ** 2;
            if (bendV1 > alongV) {
              alongV = bendV1;
            }
          }
          vx = dx;
          vy = dy;
          vz = dz;
        }
        px = x;
        py = y;
        pz = z;
        if (i > 0) {
          const dx = x - column[k]!;
          const dy = y - column[k + 1]!;
          const dz = z - column[k + 2]!;
          if (j > 0) {
            const twist2 = (dx - ux) ** 2 + (dy - uy) ** 2 + (dz - uz) ** 2;
            if (twist2 > mixed) {
              mixed = twist2;
            }
          }
          if (i > 1) {
            const bendU3 = (dx - column[k + 3]!) ** 2 + (dy - column[k + 4]!) ** 2 + (dz - column[k + 5]!) ** 2;
            if (bendU3 > alongU) {
              alongU = bendU3;
            }
          }
          ux = dx;
          uy = dy;
          uz = dz;
          column[k + 3] = dx;
          column[k + 4] = dy;
          column[k + 5] = dz;
        }
        column[k] = x;
        column[k + 1] = y;
        column[k + 2] = z;
      }
    }
  }
  return { polynomial, alongU, alongV, mixed };
};

/**
 * {@link scanNets} for patches of degree 3 along `v`: a column's four poles stay in registers, so each pole is read
 * once. The tables of many thousand patches are sweeps, which are cubic along their path, and the general loop takes
 * longer than a frame on them.
 */
// oxlint-disable-next-line max-params -- The record's floats, where its patches start and how many, and the `u` degree.
const scanCubicNets = (floats: Float32Array, first: number, patches: number, degreeU: number): NetScan => {
  const row = 4 * (degreeU + 1);
  const patchWords = 4 + row * 4;
  let polynomial = true;
  let alongU = 0;
  let alongV = 0;
  let mixed = 0;
  // Kept from the column before: its first pole (p), its differences along v (a, b, c), the first row's difference along
  // u (d), and the mixed differences (e, f, g). A patch's first column sets the first two before the second reads them,
  // its second column the rest before the third.
  let px = 0;
  let py = 0;
  let pz = 0;
  let ax = 0;
  let ay = 0;
  let az = 0;
  let bx = 0;
  let by = 0;
  let bz = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let dx = 0;
  let dy = 0;
  let dz = 0;
  let ex = 0;
  let ey = 0;
  let ez = 0;
  let fx = 0;
  let fy = 0;
  let fz = 0;
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (let patch = 0, base = first; patch < patches; patch++, base += patchWords) {
    for (let i = 0, r0 = base; i <= degreeU; i++, r0 += 4) {
      const r1 = r0 + row;
      const r2 = r1 + row;
      const r3 = r2 + row;
      const x0 = floats[r0]!;
      const y0 = floats[r0 + 1]!;
      const z0 = floats[r0 + 2]!;
      const x1 = floats[r1]!;
      const y1 = floats[r1 + 1]!;
      const z1 = floats[r1 + 2]!;
      const x2 = floats[r2]!;
      const y2 = floats[r2 + 1]!;
      const z2 = floats[r2 + 2]!;
      if (floats[r0 + 3]! !== 1 || floats[r1 + 3]! !== 1 || floats[r2 + 3]! !== 1 || floats[r3 + 3]! !== 1) {
        polynomial = false;
      }
      const nax = x1 - x0;
      const nay = y1 - y0;
      const naz = z1 - z0;
      const nbx = x2 - x1;
      const nby = y2 - y1;
      const nbz = z2 - z1;
      const ncx = floats[r3]! - x2;
      const ncy = floats[r3 + 1]! - y2;
      const ncz = floats[r3 + 2]! - z2;
      const bendV4 = (nbx - nax) ** 2 + (nby - nay) ** 2 + (nbz - naz) ** 2;
      if (bendV4 > alongV) {
        alongV = bendV4;
      }
      const bendV5 = (ncx - nbx) ** 2 + (ncy - nby) ** 2 + (ncz - nbz) ** 2;
      if (bendV5 > alongV) {
        alongV = bendV5;
      }
      if (i > 0) {
        const nex = nax - ax;
        const ney = nay - ay;
        const nez = naz - az;
        const nfx = nbx - bx;
        const nfy = nby - by;
        const nfz = nbz - bz;
        const ngx = ncx - cx;
        const ngy = ncy - cy;
        const ngz = ncz - cz;
        const twist6 = nex * nex + ney * ney + nez * nez;
        if (twist6 > mixed) {
          mixed = twist6;
        }
        const twist7 = nfx * nfx + nfy * nfy + nfz * nfz;
        if (twist7 > mixed) {
          mixed = twist7;
        }
        const twist8 = ngx * ngx + ngy * ngy + ngz * ngz;
        if (twist8 > mixed) {
          mixed = twist8;
        }
        const ndx = x0 - px;
        const ndy = y0 - py;
        const ndz = z0 - pz;
        if (i > 1) {
          // The second difference along u in the first row, then carried up the rows by the mixed ones.
          const sx = ndx - dx;
          const sy = ndy - dy;
          const sz = ndz - dz;
          const tx = sx + nex - ex;
          const ty = sy + ney - ey;
          const tz = sz + nez - ez;
          const ux = tx + nfx - fx;
          const uy = ty + nfy - fy;
          const uz = tz + nfz - fz;
          const vx = ux + ngx - gx;
          const vy = uy + ngy - gy;
          const vz = uz + ngz - gz;
          const bendU9 = sx * sx + sy * sy + sz * sz;
          if (bendU9 > alongU) {
            alongU = bendU9;
          }
          const bendU10 = tx * tx + ty * ty + tz * tz;
          if (bendU10 > alongU) {
            alongU = bendU10;
          }
          const bendU11 = ux * ux + uy * uy + uz * uz;
          if (bendU11 > alongU) {
            alongU = bendU11;
          }
          const bendU12 = vx * vx + vy * vy + vz * vz;
          if (bendU12 > alongU) {
            alongU = bendU12;
          }
        }
        dx = ndx;
        dy = ndy;
        dz = ndz;
        ex = nex;
        ey = ney;
        ez = nez;
        fx = nfx;
        fy = nfy;
        fz = nfz;
        gx = ngx;
        gy = ngy;
        gz = ngz;
      }
      px = x0;
      py = y0;
      pz = z0;
      ax = nax;
      ay = nay;
      az = naz;
      bx = nbx;
      by = nby;
      bz = nbz;
      cx = ncx;
      cy = ncy;
      cz = ncz;
    }
  }
  return { polynomial, alongU, alongV, mixed };
};

/** The largest length of the points' `order`-th difference, and of the weights', over a centred homogeneous net. */
const largestDifference = (
  degreeU: number,
  degreeV: number,
  order: readonly [number, number],
): readonly [number, number] => {
  const [orderU, orderV] = order;
  const columns = degreeU + 1;
  let point = 0;
  let weight = 0;
  for (let j = 0; j + orderV <= degreeV; j++) {
    for (let i = 0; i + orderU <= degreeU; i++) {
      const at = (i + j * columns) * 4;
      const [stepA, stepB] = [orderU > 0 ? 4 : columns * 4, orderV > 0 ? columns * 4 : 4];
      const component = (axis: number): number => {
        const c = at + axis;
        return orderU + orderV === 1
          ? centred[c + stepA]! - centred[c]!
          : centred[c + stepA + stepB]! - centred[c + stepA]! - centred[c + stepB]! + centred[c]!;
      };
      point = Math.max(point, component(0) ** 2 + component(1) ** 2 + component(2) ** 2);
      weight = Math.max(weight, Math.abs(component(3)));
    }
  }
  return [Math.sqrt(point), weight];
};

/**
 * The bend of one rational patch `S = P / w`. With the origin moved to the patch's middle, `|S| ≤ r`, and the quotient
 * rule gives `S_s = (P_s − S w_s) / w` and `S_st = (P_st − S_s w_t − S_t w_s − S w_st) / w`. Each derivative of `P` and
 * `w` is bounded by its poles' differences times the degrees, and `w` by its least pole. The first-difference terms
 * are what evenly spaced poles with unequal weights bend by.
 */
// oxlint-disable-next-line max-params -- The record's floats, the patch's first pole and its degrees.
const rationalBend = (floats: Float32Array, base: number, degreeU: number, degreeV: number): BrepGridBend => {
  const count = (degreeU + 1) * (degreeV + 1);
  const low = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  let least = Number.POSITIVE_INFINITY;
  for (let pole = 0; pole < count; pole++) {
    const at = base + pole * 4;
    const weight = floats[at + 3]!;
    least = Math.min(least, weight);
    for (let axis = 0; axis < 3; axis++) {
      const value = floats[at + axis]! / weight;
      low[axis] = Math.min(low[axis]!, value);
      high[axis] = Math.max(high[axis]!, value);
    }
  }
  const middle = low.map((value, axis) => (value + high[axis]!) / 2);
  let radius = 0;
  for (let pole = 0; pole < count; pole++) {
    const at = base + pole * 4;
    const weight = floats[at + 3]!;
    let square = 0;
    for (let axis = 0; axis < 3; axis++) {
      const value = floats[at + axis]! - weight * middle[axis]!;
      centred[pole * 4 + axis] = value;
      square += (value / weight) ** 2;
    }
    centred[pole * 4 + 3] = weight;
    radius = Math.max(radius, Math.sqrt(square));
  }
  const scaled = (order: readonly [number, number], factor: number): readonly [number, number] => {
    const [point, weight] = largestDifference(degreeU, degreeV, order);
    return [point * factor, weight * factor];
  };
  const [pointU, weightU] = scaled([1, 0], degreeU);
  const [pointV, weightV] = scaled([0, 1], degreeV);
  const [pointUu, weightUu] = scaled([2, 0], degreeU * (degreeU - 1));
  const [pointVv, weightVv] = scaled([0, 2], degreeV * (degreeV - 1));
  const [pointUv, weightUv] = scaled([1, 1], degreeU * degreeV);
  const firstU = (pointU + radius * weightU) / least;
  const firstV = (pointV + radius * weightV) / least;
  return {
    alongU: (pointUu + 2 * firstU * weightU + radius * weightUu) / least,
    alongV: (pointVv + 2 * firstV * weightV + radius * weightVv) / least,
    mixed: (pointUv + firstU * weightV + firstV * weightU + radius * weightUv) / least,
  };
};

/** The largest of two bends, term by term. */
const largerBend = (a: BrepGridBend, b: BrepGridBend): BrepGridBend => ({
  alongU: Math.max(a.alongU, b.alongU),
  alongV: Math.max(a.alongV, b.alongV),
  mixed: Math.max(a.mixed, b.mixed),
});

const noBend: BrepGridBend = { alongU: 0, alongV: 0, mixed: 0 };

/** The bend of consecutive patches of one record's layout; a rational run yields between its patches. */
// oxlint-disable-next-line max-params -- The floats, where the patches start and how many, and their degrees.
function* netsBend(
  floats: Float32Array,
  first: number,
  patches: number,
  degreeU: number,
  degreeV: number,
): Generator<void, BrepGridBend, void> {
  const scan =
    degreeV === 3 ? scanCubicNets(floats, first, patches, degreeU) : scanNets(floats, first, patches, degreeU, degreeV);
  if (scan.polynomial) {
    return {
      alongU: degreeU * (degreeU - 1) * Math.sqrt(scan.alongU),
      alongV: degreeV * (degreeV - 1) * Math.sqrt(scan.alongV),
      mixed: degreeU * degreeV * Math.sqrt(scan.mixed),
    };
  }
  let bend = noBend;
  const poles = (degreeU + 1) * (degreeV + 1);
  const run = Math.max(1, Math.floor(costlyPolesPerStep / poles));
  for (let patch = 0; patch < patches; patch++) {
    if (patch > 0 && patch % run === 0) {
      yield;
    }
    bend = largerBend(bend, rationalBend(floats, first + patch * (4 + 4 * poles), degreeU, degreeV));
  }
  return bend;
}

/**
 * Splits the homogeneous poles at `from` into two nets of the same layout, one patch apart, along `u` or `v`
 * (de Casteljau at one half): the low half stays at `from`, the high half goes to `to`.
 */
// oxlint-disable-next-line max-params -- One net in, two out, in one scratch array.
const halveNet = (
  nets: Float32Array,
  from: number,
  to: number,
  degrees: readonly [number, number],
  isAlongU: boolean,
): void => {
  const columns = degrees[0] + 1;
  const [degree, lines, step, lineStep] = isAlongU
    ? [degrees[0], degrees[1] + 1, 4, columns * 4]
    : [degrees[1], columns, columns * 4, 4];
  for (let line = 0; line < lines * 4; line++) {
    // The lines' four components are adjacent, so `line` counts components.
    const low = from + Math.floor(line / 4) * lineStep + (line % 4);
    const high = to + (low - from);
    nets[high + degree * step] = nets[low + degree * step]!;
    for (let level = 1; level <= degree; level++) {
      for (let index = degree; index >= level; index--) {
        nets[low + index * step] = (nets[low + index * step]! + nets[low + (index - 1) * step]!) / 2;
      }
      nets[high + (degree - level) * step] = nets[low + degree * step]!;
    }
  }
};

/**
 * Bounds of a Bézier-set record's second derivatives over all its patches, a run of patches a step.
 *
 * @param surfaces - The part's `surfaces` words.
 * @param floats - The same words as floats.
 * @param offset - The record's word offset.
 * @param isRefined - Whether to bound each quarter of each patch instead: the poles of a quarter lie closer to the
 *   surface, so the bound is lower (a third fewer triangles on curved faces), for four times the work.
 * @returns The bend, after a step for each run.
 */
// oxlint-disable-next-line max-params -- The record's words, as integers and as floats, its offset and the effort.
function* faceBends(
  surfaces: Uint32Array,
  floats: Float32Array,
  offset: number,
  isRefined: boolean,
): Generator<void, BrepGridBend, void> {
  const degrees = [surfaces[offset + 12]!, surfaces[offset + 13]!] as const;
  const patches = surfaces[offset + 15]!;
  const poles = (degrees[0] + 1) * (degrees[1] + 1);
  const patchWords = 4 + 4 * poles;
  const run = Math.max(1, Math.floor((isRefined ? costlyPolesPerStep : polesPerStep) / poles));
  const quarters = isRefined ? new Float32Array(run * 4 * patchWords) : undefined;
  let bend = noBend;
  for (let start = 0; start < patches; start += run) {
    const count = Math.min(run, patches - start);
    const first = offset + 20 + start * patchWords;
    if (quarters === undefined) {
      bend = largerBend(bend, yield* netsBend(floats, first, count, degrees[0], degrees[1]));
    } else {
      for (let patch = 0; patch < count; patch++) {
        const from = first + patch * patchWords;
        const to = patch * 4 * patchWords;
        quarters.set(floats.subarray(from, from + patchWords - 4), to);
        halveNet(quarters, to, to + 2 * patchWords, degrees, true);
        halveNet(quarters, to, to + patchWords, degrees, false);
        halveNet(quarters, to + 2 * patchWords, to + 3 * patchWords, degrees, false);
      }
      bend = largerBend(bend, yield* netsBend(quarters, 0, count * 4, degrees[0], degrees[1]));
    }
    yield;
  }
  // A quarter runs over half the parameter each way, so its second derivatives are a quarter of the patch's.
  const scale = isRefined ? 4 : 1;
  return {
    alongU: scale * bend.alongU,
    alongV: scale * bend.alongV,
    mixed: scale * bend.mixed,
  };
}

/** The cells a side a patch may have: the levels, then whole numbers of the finest level's grids. */
const cellCounts: readonly number[] = [
  ...[1, 2, 4, 8].filter((cells) => cells < brepGridCells),
  ...Array.from({ length: brepGridMaxSplit }, (_, index) => (index + 1) * brepGridCells),
];
const mostCells = brepGridCells * brepGridMaxSplit;

/** The bound of the same-parameter error a patch of `u × v` cells leaves. */
const errorOf = (bend: BrepGridBend, [u, v]: readonly [number, number]): number =>
  (bend.alongU / u ** 2 + (2 * bend.mixed) / (u * v) + bend.alongV / v ** 2) / 8;

/**
 * The cells of a patch along `u` and `v`: of the counts that hold the chord, the pair with the fewest vertices. The two
 * directions are chosen apart, because most Bézier faces (a sweep, a ribbon, a thread) bend mostly one way.
 */
const cellsFor = (bend: BrepGridBend, chord: number): readonly [number, number] => {
  let best: readonly [number, number] | undefined;
  let fewest = Number.POSITIVE_INFINITY;
  for (const u of cellCounts) {
    // The smallest v with alongV / v² + 2 (mixed / u) / v ≤ room.
    const room = 8 * chord - bend.alongU / u ** 2;
    const twist = bend.mixed / u;
    const least = (twist + Math.sqrt(twist ** 2 + room * bend.alongV)) / room;
    const v = room > 0 ? cellCounts.find((count) => count >= least) : undefined;
    if (v !== undefined && (u + 1) * (v + 1) < fewest) {
      best = [u, v];
      fewest = (u + 1) * (v + 1);
    }
  }
  if (best !== undefined) {
    return best;
  }
  // No pair holds it: each direction as fine as half the chord asks for, up to the cap.
  const alone = (along: number): number =>
    cellCounts.find((count) => (along + bend.mixed) / count ** 2 <= 4 * chord) ?? mostCells;
  return [alone(bend.alongU), alone(bend.alongV)];
};

/** The grid of a face of a bend. */
const splitFor = (bend: BrepGridBend, chord: number): BrepGridSplit => {
  const cells = cellsFor(bend, chord);
  const [su, sv] = [Math.ceil(cells[0] / brepGridCells), Math.ceil(cells[1] / brepGridCells)];
  return {
    cells: [cells[0] / su, cells[1] / sv],
    su,
    sv,
    error: errorOf(bend, cells),
  };
};

/**
 * The grid of a Bézier set at a chord. Every patch of the face gets the same one, so the patches' shared edges are
 * evaluated at the same parameters.
 *
 * @param surfaces - The part's `surfaces` words.
 * @param floats - The same words as floats.
 * @param offset - The record's word offset in the part's `surfaces`.
 * @param options - The chord to stay within, in millimetres, and whether to spend four times the work on the bound.
 * @returns The grid.
 * @public
 */
// oxlint-disable-next-line max-params -- The record's words, as integers and as floats, its offset and the options.
export function brepGridSplit(
  surfaces: Uint32Array,
  floats: Float32Array,
  offset: number,
  { chord, isRefined = false }: Readonly<{ chord: number; isRefined?: boolean }>,
): BrepGridSplit {
  return splitFor(finishSteps(faceBends(surfaces, floats, offset, isRefined)), chord);
}

/** One drawn instance: its part, and the scale its transform draws the part at. */
export type BrepDrawnInstance = Readonly<{ part: number; scale: number }>;

/** The grid of one Bézier-set face of a part. */
export type BrepFaceGrid = Readonly<{
  patches: number;
  level: number;
  su: number;
  sv: number;
}>;

/**
 * The grids of a table, counted before any is stored.
 *
 * @public
 */
export type BrepGridPlan = Readonly<{
  /** For each part some drawn instance draws, its Bézier-set faces' grids in face order. */
  parts: ReadonlyMap<number, readonly BrepFaceGrid[]>;
  /** Grid instances at each level of `brepGridLevels`, over every drawn instance. */
  levels: readonly number[];
  grids: number;
  triangles: number;
  /** Bézier-set faces of drawn parts that miss their chord because their split is at {@link brepGridMaxSplit}. */
  cappedFaces: number;
  /** The largest bound of the same-parameter error any grid leaves, in millimetres of the scene. */
  error: number;
}>;

/**
 * The chord of a part in its own millimetres, from the diagonal of its face boxes and the largest scale it is drawn at:
 * the chord of the drawn size, over the scale. That chord falls as the scale grows, so it holds every instance's.
 */
const chordOf = (boxes: Float32Array, scale: number): number => {
  const low = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let face = 0; face * 6 < boxes.length; face++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis]!, boxes[face * 6 + axis]!);
      high[axis] = Math.max(high[axis]!, boxes[face * 6 + 3 + axis]!);
    }
  }
  const diagonal = scale * Math.hypot(high[0]! - low[0]!, high[1]! - low[1]!, high[2]! - low[2]!);
  const chord = Math.min(
    brepGridChordCeiling,
    Math.max(brepGridChordFloor, brepGridChordFraction * (Number.isFinite(diagonal) ? diagonal : 0)),
  );
  return chord / scale;
};

const levelOf = ([u, v]: readonly [number, number]): number =>
  brepGridLevels.findIndex((level) => level[0] === u && level[1] === v);

/** The word offset of each Bézier-set face's record in a part's `surfaces`, in face order. */
const freeformRecords = (table: FaceTable, part: number): number[] => {
  const faces = table.words(part, 'faces');
  const records: number[] = [];
  for (let at = 0; at < faces.length; at += 16) {
    if (faces[at] === faceKind.bezierSet) {
      records.push(faces[at + 1]!);
    }
  }
  return records;
};

/** The Bézier poles of some parts. */
const polesOf = (table: FaceTable, parts: Iterable<number>): number => {
  let poles = 0;
  for (const part of parts) {
    const surfaces = table.words(part, 'surfaces');
    for (const offset of freeformRecords(table, part)) {
      poles += surfaces[offset + 15]! * (surfaces[offset + 12]! + 1) * (surfaces[offset + 13]! + 1);
    }
  }
  return poles;
};

/**
 * Chooses the grid of every Bézier-set face the drawn instances show, and counts what they draw, in steps of a few
 * thousand poles, so a host can spread a table of many patches over its frames. Nothing is allocated for the grids
 * themselves, so a host can refuse a table over its budget first.
 *
 * @param table - A validated table.
 * @param drawn - The drawn instances.
 * @returns The plan, after its steps.
 */
export function* brepGridPlanSteps(
  table: FaceTable,
  drawn: readonly BrepDrawnInstance[],
): Generator<void, BrepGridPlan, void> {
  const uses = new Map<number, Readonly<{ instances: number; scale: number }>>();
  for (const { part, scale } of drawn) {
    const use = uses.get(part);
    uses.set(part, { instances: (use?.instances ?? 0) + 1, scale: Math.max(use?.scale ?? 0, scale) });
  }
  const parts = new Map<number, BrepFaceGrid[]>();
  const levels = brepGridLevels.map(() => 0);
  const isRefined = polesOf(table, uses.keys()) <= refinedPoles;
  let triangles = 0;
  let cappedFaces = 0;
  let error = 0;
  for (const [part, { instances, scale }] of uses) {
    const surfaces = table.words(part, 'surfaces');
    const floats = table.floats(part, 'surfaces');
    const chord = chordOf(table.floats(part, 'faceBoxes'), scale);
    const grids: BrepFaceGrid[] = [];
    for (const offset of freeformRecords(table, part)) {
      const patches = surfaces[offset + 15]!;
      const split = splitFor(yield* faceBends(surfaces, floats, offset, isRefined), chord);
      const { cells, su, sv } = split;
      const level = levelOf(cells);
      const count = patches * su * sv * instances;
      levels[level]! += count;
      triangles += 2 * count * cells[0] * cells[1];
      cappedFaces += split.error > chord ? 1 : 0;
      error = Math.max(error, split.error * scale);
      grids.push({ patches, level, su, sv });
    }
    parts.set(part, grids);
  }
  const grids = levels.reduce((sum, count) => sum + count, 0);
  return { parts, levels, grids, triangles, cappedFaces, error };
}

/**
 * {@link brepGridPlanSteps} at once.
 *
 * @param table - A validated table.
 * @param drawn - The drawn instances.
 * @returns The plan.
 * @public
 */
export const planBrepGrids = (table: FaceTable, drawn: readonly BrepDrawnInstance[]): BrepGridPlan =>
  finishSteps(brepGridPlanSteps(table, drawn));
