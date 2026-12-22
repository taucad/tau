// @vitest-environment node
/* oxlint-disable no-bitwise -- Curve headers are bit fields, and the points step single bits of an f32. */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFaceTable } from '@taucad/brep-table-core';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { drawnInstancesOf } from '#graphics/three/materials/brep-table-pack.js';
import { brepTrimPlanSteps, brepTrimSlotFinder } from '#graphics/three/materials/brep-table-trims.js';
import type { BrepTrimPlan } from '#graphics/three/materials/brep-table-trims.js';
import { brepTrimIndexCountShift, brepTrimIndexHeaderWords } from '#graphics/three/materials/brep-table-wgsl.js';
import { brepTrimReach } from '#graphics/three/materials/brep-table-wgsl.js';
import { heldInBox, trimFaceOf, trimWalker, turned } from '#graphics/three/materials/brep-table-trims.test-utils.js';
import type { TrimWalk } from '#graphics/three/materials/brep-table-trims.test-utils.js';

const core = fileURLToPath(new URL('../../../../../core/brep-table/src/fixtures/', import.meta.url));
const bench = fileURLToPath(new URL('../../../bench/brep-gh/fixtures/', import.meta.url));

/** Every committed table that is valid. */
const tables = [`${core}tables/`, `${core}corpus/positive/`, bench].flatMap((root) =>
  readdirSync(root)
    .filter((name) => /\.(tft1|table\.bin)\.gz$/u.test(name))
    .map((name) => `${root}${name}`),
);

const readWords = (path: string): Readonly<{ words: Uint32Array; drawnParts: number[] }> => {
  const read = readFaceTable(new Uint8Array(gunzipSync(readFileSync(path))));
  if (!read.ok) {
    throw new Error(`${path}: ${read.issues[0].code}`);
  }
  return { words: read.value.surfaceBlock, drawnParts: drawnInstancesOf(read.value).map(({ part }) => part) };
};

/** A deterministic stream in [0, 1) (mulberry32). */
const randomFrom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = Math.trunc(state + 0x6d_2b_79_f5);
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= Math.trunc(mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
};

const exact = { cos: Math.cos, sin: Math.sin, isReassociated: false };

/**
 * A device at its loosest: trigonometry as far off as WGSL allows (2⁻¹¹ within a half turn of 0, and no bound beyond:
 * here 2⁻⁴), a different way at every angle but always the same at one, and a compiler that multiplies out the band of a
 * `v`.
 */
const loose = (() => {
  const bits = new Uint32Array(1);
  const angleOf = new Float32Array(bits.buffer);
  const errorAt = (angle: number, salt: number): number => {
    angleOf[0] = angle;
    const bound = Math.abs(angle) <= Math.fround(Math.PI) ? 2 ** -11 : 2 ** -4;
    return (((Math.imul(bits[0]! ^ salt, 2_654_435_761) >>> 0) / 2 ** 32) * 2 - 1) * bound;
  };
  return {
    cos: (angle: number) => Math.cos(angle) + errorAt(angle, 1),
    sin: (angle: number) => Math.sin(angle) + errorAt(angle, 2),
    isReassociated: true,
  };
})();

/** A value some representable steps away. */
const stepped = (() => {
  const floats = new Float32Array(1);
  const integers = new Int32Array(floats.buffer);
  return (value: number, steps: number): number => {
    floats[0] = value;
    integers[0]! += floats[0] < 0 ? -steps : steps;
    return Number.isFinite(floats[0]) ? floats[0] : value;
  };
})();

/**
 * The coordinates of a face where a wrong band would show: every joint and extreme of its curves, every loop box and
 * every edge of its index's bands.
 */
const criticalCoordinates = (
  walk: TrimWalk,
  slot: BrepTrimPlan['slots'][number],
): Readonly<{ u: number[]; v: number[]; arcs: Array<readonly [end: number, radius: number]> }> => {
  const { words, trims } = walk;
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const trimFloats = new Float32Array(trims.buffer, trims.byteOffset, trims.length);
  const face = trimFaceOf(words, slot.part, slot.face);
  const [u, v]: [number[], number[]] = [[], []];
  const arcs: Array<readonly [number, number]> = [];
  for (let loop = face.firstLoop; loop < face.firstLoop + face.loopCount; loop++) {
    const box = face.loopBoxes + loop * 4;
    u.push(floats[box]!, floats[box + 1]!);
    v.push(floats[box + 2]!, floats[box + 3]!);
    const first = face.curves + words[face.loops + loop * 4]! * 8;
    for (let at = first; at < first + words[face.loops + loop * 4 + 1]! * 8; at += 8) {
      const kind = words[at]! & 255;
      if (kind === 0) {
        u.push(floats[at + 1]!, floats[at + 3]!);
        v.push(floats[at + 2]!, floats[at + 4]!);
      } else if (kind === 1) {
        const [cu, cv, r, a0, sweep] = [1, 2, 3, 4, 5].map((word) => floats[at + word]!) as [
          number,
          number,
          number,
          number,
          number,
        ];
        const end = turned(Math.fround(a0 + sweep));
        u.push(cu - r, cu, cu + r, cu + r * walk.cos(end));
        arcs.push([cv + r * walk.sin(end), r]);
        v.push(cv - r, cv, cv + r, cv + r * walk.sin(turned(a0)), cv + r * walk.sin(end));
      } else {
        const pole = face.poles + words[at + 1]! * 3;
        u.push(floats[pole]! / floats[pole + 2]!);
        v.push(floats[pole + 1]! / floats[pole + 2]!);
      }
    }
  }
  for (let band = 0; band <= slot.bands; band++) {
    v.push(trimFloats[slot.offset + 1]! + band / trimFloats[slot.offset + 2]!);
  }
  return { u, v, arcs };
};

/** Curves of a face's loops. */
const curveCountOf = (words: Uint32Array, part: number, face: number): number => {
  const { firstLoop, loopCount, loops } = trimFaceOf(words, part, face);
  let curves = 0;
  for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
    curves += words[loops + loop * 4 + 1]!;
  }
  return curves;
};

/** The `v` of each joint of a face's curves as the shader evaluates it, and of the extremes its rejects compare with. */
const jointsOf = ({ words, sin }: TrimWalk, part: number, face: number): number[] => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  const { firstLoop, loopCount, loops, curves, poles } = trimFaceOf(words, part, face);
  const joints: number[] = [];
  for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
    const first = curves + words[loops + loop * 4]! * 8;
    for (let at = first; at < first + words[loops + loop * 4 + 1]! * 8; at += 8) {
      const kind = words[at]! & 255;
      if (kind === 0) {
        joints.push(floats[at + 4]!);
      } else if (kind === 1) {
        const [cv, r] = [floats[at + 2]!, floats[at + 3]!];
        joints.push(cv + r * sin(turned(Math.fround(floats[at + 4]! + floats[at + 5]!))), cv - r, cv + r);
      } else {
        const degree = (words[at]! >>> 8) & 15;
        for (let pole = poles + words[at + 1]! * 3; pole <= poles + (words[at + 1]! + degree) * 3; pole += 3) {
          joints.push(floats[pole + 1]! / floats[pole + 2]!);
        }
      }
    }
  }
  return joints.map((v) => Math.fround(v));
};

/** Points of a face, half of them on critical coordinates or a few steps off, and where the two walks differ. */
// oxlint-disable-next-line max-params -- The walk's blocks, the face, how many points and their source.
const disagreements = (
  walk: TrimWalk,
  slot: BrepTrimPlan['slots'][number],
  points: number,
  random: () => number,
): Readonly<{ wrong: number; inside: number; tested: number; walked: number }> => {
  const walker = trimWalker(walk);
  const critical = criticalCoordinates(walk, slot);
  const ends = {
    u: [Math.min(...critical.u), Math.max(...critical.u)],
    v: [Math.min(...critical.v), Math.max(...critical.v)],
  };
  const pick = (axis: 'u' | 'v'): number => {
    const [low, high] = ends[axis] as [number, number];
    // A little outside the face too: the parameter box test lets a hair past its edge through.
    const anywhere = low + (random() * 1.02 - 0.01) * (high - low);
    const value = critical[axis][Math.floor(random() * critical[axis].length)]!;
    const how = random();
    if (how < 0.3) {
      return Math.fround(anywhere);
    }
    if (axis === 'v' && how < 0.7 && critical.arcs.length > 0) {
      // Between where an arc ends and where a device puts its end.
      const [end, radius] = critical.arcs[Math.floor(random() * critical.arcs.length)]!;
      return Math.fround(end + (random() - 0.5) * 2 ** -11 * radius);
    }
    return stepped(value, Math.floor(random() * 9) - 4);
  };
  let [wrong, inside, tested, walked] = [0, 0, 0, 0];
  for (let nth = 0; nth < points; nth++) {
    const uv = [pick('u'), pick('v')] as const;
    const whole = walker.whole(slot.part, slot.face, uv);
    const indexed = walker.indexed(slot.part, slot.face, slot.globalFace, uv);
    wrong += whole.inside === indexed.inside ? 0 : 1;
    inside += whole.inside ? 1 : 0;
    tested += indexed.tested;
    walked += whole.tested;
  }
  return { wrong, inside, tested, walked };
};

type Curve =
  | Readonly<{ line: readonly [number, number, number, number] }>
  | Readonly<{ arc: readonly [number, number, number, number, number] }>
  | Readonly<{ poles: ReadonlyArray<readonly [number, number, number]> }>;

/** A `surface` block of one face with the given loops: the sections the trim test reads, and nothing else. */
const blockOf = (loops: readonly Curve[][]): Uint32Array => {
  const curves = loops.flat();
  const poles = curves.flatMap((curve) => ('poles' in curve ? curve.poles : []));
  const [faceAt, boxesAt] = [32, 48];
  const loopsAt = boxesAt + loops.length * 4;
  const curvesAt = loopsAt + loops.length * 4;
  const polesAt = curvesAt + curves.length * 8;
  const words = new Uint32Array(polesAt + poles.length * 3);
  const floats = new Float32Array(words.buffer);
  words[2] = 1;
  words.set([1, faceAt, 0, boxesAt, 0, loopsAt, curvesAt, polesAt], 16);
  words.set([0, 0, 0, loops.length], faceAt);
  let [curveAt, pole] = [0, 0];
  for (const [nth, loop] of loops.entries()) {
    words.set([curveAt, loop.length], loopsAt + nth * 4);
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    const add = (u: number, v: number): void => {
      // Outward by a step, as the writer rounds a loop box.
      box[0] = Math.min(box[0]!, stepped(u, u < 0 ? 1 : -1));
      box[1] = Math.max(box[1]!, stepped(u, u < 0 ? -1 : 1));
      box[2] = Math.min(box[2]!, stepped(v, v < 0 ? 1 : -1));
      box[3] = Math.max(box[3]!, stepped(v, v < 0 ? -1 : 1));
    };
    for (const curve of loop) {
      const at = curvesAt + curveAt * 8;
      if ('line' in curve) {
        floats.set(curve.line, at + 1);
        add(curve.line[0], curve.line[1]);
        add(curve.line[2], curve.line[3]);
      } else if ('arc' in curve) {
        const [cu, cv, r, a0, sweep] = curve.arc;
        words[at] = 1;
        floats.set(curve.arc, at + 1);
        for (let k = 0; k <= 256; k++) {
          add(cu + r * Math.cos(a0 + (sweep * k) / 256), cv + r * Math.sin(a0 + (sweep * k) / 256));
        }
      } else {
        words[at] = 2 | ((curve.poles.length - 1) << 8);
        words[at + 1] = pole;
        for (const [u, v, w] of curve.poles) {
          floats.set([u * w, v * w, w], polesAt + pole * 3);
          add(u, v);
          pole += 1;
        }
      }
      curveAt += 1;
    }
    floats.set(box, boxesAt + nth * 4);
  }
  return words;
};

/**
 * A closed loop through random corners, each side a line, an arc or a rational Bézier. It crosses itself, runs along
 * `u` and along `v`, and revisits values of `v`: what no kernel writes and every tie rule must survive. The box of an
 * aligned loop is the square its corners divide by 64, so its joints lie on the edges of its index's bands or a hair
 * off them, where an extent a hair too narrow drops a curve.
 */
// oxlint-disable-next-line max-params -- The source, the square and how the corners lie in it.
const adversarialLoop = (random: () => number, scale: number, offset: number, isAligned: boolean): Curve[] => {
  // Off a band's edge by nothing, by a few f32 steps, or by what the end of an arc can be off by.
  const hair = (): number =>
    (random() - 0.5) * [0, 2 ** -21 * (1 + Math.abs(offset) / scale), 2 ** -14][Math.floor(random() * 3)]!;
  const place = (near: number): number =>
    Math.min(Math.max(near + Math.floor(random() * 17 - 8) / 64 + (isAligned ? hair() : random() / 64), 0), 1);
  let [u, v] = [random(), random()];
  const corners = Array.from({ length: 3 + Math.floor(random() * 60) }, (): [number, number] => {
    [u, v] = [place(Math.round(u * 64) / 64), place(Math.round(v * 64) / 64)];
    return [offset + scale * u, offset + scale * v];
  });
  if (isAligned) {
    corners.push([offset, offset], [offset + scale, offset + scale]);
  }
  return corners.map(([u0, v0], nth): Curve => {
    const [u1, v1] = corners[(nth + 1) % corners.length]!;
    const kind = random();
    const chord = Math.hypot(u1 - u0, v1 - v0);
    if (kind < 0.5 || chord === 0) {
      return { line: [u0, v0, u1, v1] };
    }
    if (kind < 0.75) {
      // The circle through both corners with a random bulge, from the first to the second.
      const half = 0.2 + random() * 2.8;
      const r = chord / 2 / Math.sin(half);
      const height = r * Math.cos(half);
      const [nu, nv] = [-(v1 - v0) / chord, (u1 - u0) / chord];
      const [cu, cv] = [(u0 + u1) / 2 + nu * height, (v0 + v1) / 2 + nv * height];
      const isInside = [cu, cv].every((centre) => centre - r >= offset && centre + r <= offset + scale);
      if (isAligned && !isInside) {
        return { line: [u0, v0, u1, v1] };
      }
      return { arc: [cu, cv, r, Math.atan2(v0 - cv, u0 - cu), 2 * half] };
    }
    const degree = 1 + Math.floor(random() * 3);
    const inner = Array.from(
      { length: degree - 1 },
      () => [offset + scale * random(), offset + scale * random(), 0.3 + random() * 2] as const,
    );
    return { poles: [[u0, v0, 1], ...inner, [u1, v1, 1]] };
  });
};

const planOf = (words: Uint32Array, drawnParts: readonly number[]): BrepTrimPlan =>
  finishSteps(brepTrimPlanSteps(words, drawnParts));

// The full walk of thousands of curves, one f32 operation at a time, is what takes the time.
describe('the trim index', { timeout: 30_000 }, () => {
  it('should answer as the full walk on every face of every committed table, with the arithmetic of any device', () => {
    const random = randomFrom(45);
    const wrong: string[] = [];
    let [faces, inside, tested, walked] = [0, 0, 0, 0];
    for (const path of tables) {
      const { words, drawnParts } = readWords(path);
      const plan = planOf(words, drawnParts);
      for (const slot of plan.slots) {
        for (const [name, arithmetic] of Object.entries({ exact, loose })) {
          const result = disagreements({ words, trims: plan.words, ...arithmetic }, slot, 40, random);
          faces += 1;
          inside += result.inside;
          tested += result.tested;
          walked += result.walked;
          if (result.wrong > 0) {
            wrong.push(`${path} part ${slot.part} face ${slot.face} (${name}): ${result.wrong}`);
          }
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(faces).toBeGreaterThan(500);
    expect(inside).toBeGreaterThan(3000);
    // The index is used: on these points, most of them on the hardest coordinates, it still drops nearly every test.
    expect(tested).toBeLessThan(walked / 10);
  });

  it.each([
    ['exact', exact],
    ['as loose as WGSL allows', loose],
  ])('should answer as the full walk on random adversarial loops, arithmetic %s', (_name, arithmetic) => {
    const random = randomFrom(7);
    const wrong: string[] = [];
    let [indexed, inside] = [0, 0];
    for (let round = 0; round < 120; round++) {
      const scale = 10 ** (random() * 5 - 2);
      // Far from the origin the f32 steps are a visible share of a band.
      const offset = [0, -scale / 2, 0, scale * 100, 0, -scale * 3000][round % 6]!;
      const words = blockOf(
        Array.from({ length: 1 + Math.floor(random() * 5) }, () =>
          adversarialLoop(random, scale, offset, round % 4 > 0),
        ),
      );
      const plan = planOf(words, [0]);
      for (const slot of plan.slots) {
        const result = disagreements({ words, trims: plan.words, ...arithmetic }, slot, 250, random);
        indexed += 1;
        inside += result.inside;
        if (result.wrong > 0) {
          wrong.push(`round ${round}: ${result.wrong}`);
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(indexed).toBeGreaterThan(100);
    expect(inside).toBeGreaterThan(3000);
  });

  it('should list an arc in every band a device can put its end in, to the bound WGSL gives sin', () => {
    // An arc ends just short of a band's edge, and the device's sine carries the end over it.
    const random = randomFrom(3);
    let [wrong, points] = [0, 0];
    for (let round = 0; round < 2000; round++) {
      const radius = 0.05 + random() * 0.3;
      const edge = (4 + Math.floor(random() * 8)) / 16;
      const toward = random() < 0.5 ? 1 : -1;
      const end = random() * 1.2 - 0.6;
      const sweep = toward * 0.5;
      const cv = edge - toward * 0.95 * 2 ** -11 * radius - radius * Math.sin(end);
      const pointAt = (angle: number): [number, number] => [
        2 + radius * Math.cos(angle),
        cv + radius * Math.sin(angle),
      ];
      // On from the edge, round the left, and enough more sides there for an index of 16 bands or more.
      const far = toward > 0 ? 1 : 0;
      const corners: Array<[number, number]> = [pointAt(end), [2, far], [0, far]];
      for (let side = 0; side < 12; side++) {
        corners.push([0.01 * side, 1 - far]);
      }
      corners.push(pointAt(end - sweep));
      const words = blockOf([
        [
          { arc: [2, cv, radius, end - sweep, sweep] },
          ...corners.slice(1).map((corner, nth): Curve => ({ line: [...corners[nth]!, ...corner] })),
        ],
      ]);
      const plan = planOf(words, [0]);
      expect(plan.slots).toHaveLength(1);
      for (const sign of [-1, 1]) {
        const off = sign * 2 ** -11;
        const walker = trimWalker({
          words,
          trims: plan.words,
          cos: (angle) => Math.cos(angle) + off,
          sin: (angle) => Math.sin(angle) + off,
          isReassociated: false,
        });
        for (let nth = 0; nth < 6; nth++) {
          const uv = [random() * 2, Math.fround(edge + (random() - 0.5) * 2 ** -10 * radius)] as const;
          points += 1;
          wrong += walker.whole(0, 0, uv).inside === walker.indexed(0, 0, 0, uv).inside ? 0 : 1;
        }
      }
    }

    expect(points).toBe(24_000);
    expect(wrong).toBe(0);
  });

  it('should list a side in every band a device can put a point at its end in, however it sums the coordinates', () => {
    // Far from 0 a step of an f32 is a visible share of a band: sides that end within two steps of a band's edge, and
    // points there, on a device that multiplies out the band's sum.
    const random = randomFrom(5);
    const wrong = { exact: 0, loose: 0 };
    for (let round = 0; round < 3000; round++) {
      const low = Math.fround((random() < 0.5 ? -1 : 1) * 10 ** (1 + random() * 3));
      const height = Math.abs(low) * 2 ** -(8 + Math.floor(random() * 5)) * (1 + random());
      const at = (): number =>
        stepped(low + (height * (1 + Math.floor(random() * 15))) / 16, Math.floor(random() * 5) - 2);
      const ends = [low, low + height, ...Array.from({ length: 14 }, at)];
      const words = blockOf([
        ends.map((v, nth): Curve => ({ line: [nth, v, (nth + 1) % ends.length, ends[(nth + 1) % ends.length]!] })),
      ]);
      const plan = planOf(words, [0]);
      for (const [name, isReassociated] of [
        ['exact', false],
        ['loose', true],
      ] as const) {
        const walker = trimWalker({ words, trims: plan.words, cos: Math.cos, sin: Math.sin, isReassociated });
        for (const end of ends) {
          const uv = [Math.floor(random() * ends.length), stepped(end, Math.floor(random() * 5) - 2)] as const;
          wrong[name] += walker.whole(0, 0, uv).inside === walker.indexed(0, 0, 0, uv).inside ? 0 : 1;
        }
      }
    }

    expect(wrong).toEqual({ exact: 0, loose: 0 });
  });

  it.each(['heat-exchanger', 'helical-gear', 'wavy-vase', 'spur-gearbox'])(
    "should judge a point on an edge of a face's parameter box, or a few steps past it, as the points inside, %s",
    (name) => {
      const { words } = readWords(`${bench}${name}.table.bin.gz`);
      const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
      const walker = trimWalker({ words, trims: new Uint32Array(0), ...exact });
      let [judged, wrong, wrongUnheld, pastReach] = [0, 0, 0, 0];
      for (let part = 0; part < words[2]!; part++) {
        for (let face = 0; face < words[16 + 16 * part]!; face++) {
          const record = words[16 + 16 * part + 1]! + face * 16;
          const box = floats.subarray(record + 7, record + 11);
          for (let nth = 0; nth < 60 && (words[record + 4]! & 8) === 0; nth++) {
            const [axis, side] = [nth % 2, (nth >> 1) % 2];
            const [low, high] = [box[axis * 2]!, box[axis * 2 + 1]!];
            const [otherLow, otherHigh] = [box[2 - axis * 2]!, box[3 - axis * 2]!];
            const unit = Math.max(Math.abs(low), Math.abs(high)) * 2 ** -24;
            const along = Math.fround(otherLow + (((nth >> 2) + 0.5) / 15) * (otherHigh - otherLow));
            const at = (out: number): readonly [number, number] => {
              const across = Math.fround(side === 0 ? low - out * unit : high + out * unit);
              return axis === 0 ? [across, along] : [along, across];
            };
            const { inside } = walker.whole(part, face, at(-64));
            for (const out of [-6, 0, 1, 6]) {
              const held = heldInBox(words, part, face, at(out));
              judged += 1;
              wrong += held !== undefined && walker.whole(part, face, held).inside === inside ? 0 : 1;
              wrongUnheld += walker.whole(part, face, at(out)).inside === inside ? 0 : 1;
            }
            // Past the reach, or 16 units where those are more, there is no face; the rest is what the words round by.
            const reach = Math.max((brepTrimReach * Math.max(1, high - low)) / unit, 16);
            pastReach += heldInBox(words, part, face, at(reach * 1.01 + 4)) === undefined ? 0 : 1;
          }
        }
      }

      expect(judged).toBeGreaterThan(5000);
      expect(wrong).toBe(0);
      expect(pastReach).toBe(0);
      // Negative control: the half-open test alone loses the upper edges, and what is past any edge.
      expect(wrongUnheld).toBeGreaterThan(judged / 10);
    },
  );

  it('should find the faces a write makes stale as a look at every face does', () => {
    const { words, drawnParts } = readWords(`${bench}v8-engine.table.bin.gz`);
    const { slots } = planOf(words, drawnParts);
    const find = brepTrimSlotFinder(slots);
    const random = randomFrom(9);
    let found = 0;
    for (let nth = 0; nth < 2000; nth++) {
      const start = Math.floor(random() * words.length);
      const end = start + 1 + Math.floor(10 ** (random() * 4));
      const over = slots.filter(({ sources }) =>
        Object.values(sources).some(([from, to]) => from < to && start < to && from < end),
      );
      found += over.length;

      expect(new Set(find(start, end))).toEqual(new Set(over));
    }

    expect(slots.length).toBeGreaterThan(100);
    expect(found).toBeGreaterThan(1000);
  });

  it.each([
    ['exact', exact],
    ['as loose as WGSL allows', loose],
  ])(
    'should count an even number of crossings left of every loop, at the v of every joint, arithmetic %s',
    (_name, arithmetic) => {
      // A ray that starts left of a closed loop crosses it an even number of times, whatever the joints evaluate to. A
      // curve that rejects a point by its own extent, not by its joints', loses one of the crossings (a hole).
      const random = randomFrom(11);
      const odd: Record<string, number> = {};
      let judged = 0;
      // oxlint-disable-next-line max-params -- What the face is counted under, and the face.
      const judge = (name: string, words: Uint32Array, part: number, face: number): void => {
        const widened = new Uint32Array(words);
        const floats = new Float32Array(widened.buffer);
        const { firstLoop, loopCount, loopBoxes } = trimFaceOf(widened, part, face);
        let left = Infinity;
        for (let box = loopBoxes + firstLoop * 4; box < loopBoxes + (firstLoop + loopCount) * 4; box += 4) {
          const reach = floats[box + 1]! - floats[box]! + floats[box + 3]! - floats[box + 2]!;
          floats[box]! -= reach;
          // The box must not hide what the curves do at its own edge.
          floats[box + 2]! -= reach;
          floats[box + 3]! += reach;
          left = Math.min(left, floats[box]! + reach / 2);
        }
        const walk = { words: widened, trims: new Uint32Array(0), ...arithmetic };
        const walker = trimWalker(walk);
        for (const v of jointsOf(walk, part, face)) {
          const height = stepped(v, Math.floor(random() * 5) - 2);
          judged += 1;
          if (walker.whole(part, face, [left, height]).inside) {
            odd[name] = (odd[name] ?? 0) + 1;
          }
        }
      };
      for (const path of tables) {
        const { words } = readWords(path);
        for (let part = 0; part < words[2]!; part++) {
          for (let face = 0; face < words[16 + 16 * part]!; face++) {
            if (curveCountOf(words, part, face) <= 200) {
              judge(path.split('/').at(-1)!, words, part, face);
            }
          }
        }
      }
      for (let round = 0; round < 200; round++) {
        judge('random', blockOf([adversarialLoop(random, 10, round % 2 === 0 ? 0 : 300, false)]), 0, 0);
      }

      expect(odd).toEqual({});
      expect(judged).toBeGreaterThan(5000);
    },
  );

  it('should list at most 20 curves in the mean band of every face of the bench tables, in at most 20 words a curve', () => {
    const over: string[] = [];
    for (const path of tables.filter((name) => name.startsWith(bench))) {
      const { words, drawnParts } = readWords(path);
      const { words: trims, slots } = planOf(words, drawnParts);
      for (const slot of slots) {
        const face = trimFaceOf(words, slot.part, slot.face);
        let curves = 0;
        for (let loop = face.firstLoop; loop < face.firstLoop + face.loopCount; loop++) {
          curves += words[face.loops + loop * 4 + 1]!;
        }
        let listed = 0;
        const end = slot.offset + trims[slot.offset + brepTrimIndexHeaderWords + slot.bands]!;
        for (let group = slot.offset + trims[slot.offset + brepTrimIndexHeaderWords]!; group < end; ) {
          const count = trims[group]! >>> brepTrimIndexCountShift;
          listed += count;
          group += count + 1;
        }
        if (listed / slot.bands > 20 || slot.capacity > 20 * curves) {
          over.push(
            `${path} part ${slot.part} face ${slot.face}: ${listed / slot.bands} a band, ${slot.capacity} words`,
          );
        }
      }
    }

    expect(over).toEqual([]);
  });

  it('should load the bench tables of the most trim curves in steps under 16 ms', () => {
    const steps: Record<string, number> = {};
    for (const name of ['step-planetary-gearbox', 'v8-engine', 'spur-gearbox']) {
      const { words, drawnParts } = readWords(`${bench}${name}.table.bin.gz`);
      const build = brepTrimPlanSteps(words, drawnParts);
      let longest = 0;
      for (let isDone = false; !isDone; ) {
        // This thread's time: the machine's other work is not the build's.
        const started = process.threadCpuUsage();
        isDone = build.next().done === true;
        const { user, system } = process.threadCpuUsage(started);
        longest = Math.max(longest, (user + system) / 1000);
      }
      steps[name] = longest;
    }
    console.info('longest step of the trim indices, ms', steps);

    expect(Math.max(...Object.values(steps))).toBeLessThan(16);
  });
});
