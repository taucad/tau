/**
 * What a tendon looks like: a cord round the points and rollers on its path, as the joints have put them. USD has no
 * shape for one, only its path (`mjc:path`), so the cord is made here: straight between two points, round where it
 * bends, and lying on the rollers. It keeps its volume: a muscle that shortens gets thicker. With turns it is a spring.
 */

import type { MeshPiece } from '@taucad/geometry-core';

import type { TriangleMesh } from '#meshes.js';
import type { Stage } from '#stage.js';
import { applyToPoint, multiply, numbersOf } from '#transform.js';
import type { Matrix, Vector } from '#transform.js';
import { along, apart, cross, dot, leastAlong, lengthOf, unit, way } from '#vectors.js';

/** How far a cord turns between two of its rings, in radians. */
const turnStep = 0.3;
/** Steps along a muscle. */
const muscleSteps = 24;
/** Rings for each point that a cord bends at, and for each roller. They go to where it bends most. */
const ringsAtPoint = 6;
const ringsOnRoller = 8;
/** Corners round a cord. */
const sides = 16;
/** Points in one turn of a spring. */
const coilPoints = 24;
/** The tendon at the end of a muscle, linear. */
const pale = [0.8148, 0.7991, 0.7379] as const;

type Roller = Readonly<{ middle: Vector; axis: Vector; radius: number; side: Vector | undefined }>;
type Step = Readonly<{ point: Vector }> | Readonly<{ roller: Roller }>;
type Ring = readonly Vector[];
type Flat = readonly [number, number];

/** Whether two lines in a plane cross between their ends. */
const meet = ([a, b]: readonly [Flat, Flat], [c, d]: readonly [Flat, Flat]): boolean => {
  const turn = (p: Flat, q: Flat, r: Flat): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
};

const fullTurn = Math.PI * 2;
const remainder = (value: number): number => ((value % fullTurn) + fullTurn) % fullTurn;

/** The points at which a cord from one point to another lies on a roller. None when it runs past without touching. */
const overRoller = ({ middle, axis, radius, side }: Roller, from: Vector, to: Vector): Vector[] => {
  // Looked at along the axis, where the roller is a circle.
  const u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const v = cross(axis, u);
  const flat = (point: Vector): readonly [Flat, number] => {
    const local = along(point, middle, -1);
    return [[dot(local, u), dot(local, v)], dot(local, axis)];
  };
  const [a, low] = flat(from);
  const [b, high] = flat(to);
  const [farA, farB] = [Math.hypot(...a), Math.hypot(...b)];
  if (farA <= radius || farB <= radius) {
    return [];
  }
  const towards = side && flat(side)[0];
  const step = [b[0] - a[0], b[1] - a[1]] as const;
  const share = Math.min(
    1,
    Math.max(0, -(a[0] * step[0] + a[1] * step[1]) / Math.max(step[0] ** 2 + step[1] ** 2, 1e-18)),
  );
  const near = [a[0] + step[0] * share, a[1] + step[1] * share] as const;
  const isOnSide = !towards || towards[0] * near[0] + towards[1] * near[1] > 0;
  if (Math.hypot(...near) >= radius && isOnSide) {
    return [];
  }
  // It leaves for the circle on a tangent, one way round or the other.
  const around = (turn: 1 | -1): Readonly<{ turn: number; start: number; sweep: number }> => {
    const start = Math.atan2(a[1], a[0]) + turn * Math.acos(radius / farA);
    const end = Math.atan2(b[1], b[0]) - turn * Math.acos(radius / farB);
    return { turn, start, sweep: remainder(turn * (end - start)) };
  };
  const [left, right] = [around(1), around(-1)];
  const pick = (): typeof left => {
    if (!towards) {
      return left.sweep <= right.sweep ? left : right;
    }
    // Under a wheel whose two strands go up, both ways round pass below it. In one of them the strands cross.
    const on = (angle: number): Flat => [radius * Math.cos(angle), radius * Math.sin(angle)];
    const [leftCrosses, rightCrosses] = [left, right].map(({ turn, start, sweep }) =>
      meet([a, on(start)], [on(start + turn * sweep), b]),
    );
    if (leftCrosses !== rightCrosses) {
      return leftCrosses ? right : left;
    }
    const [toLeft, toRight] = [left, right].map(({ turn, start, sweep }) => {
      const angle = start + (turn * sweep) / 2;
      return Math.cos(angle) * towards[0] + Math.sin(angle) * towards[1];
    }) as [number, number];
    return toLeft >= toRight ? left : right;
  };
  const { turn, start, sweep } = pick();
  // The two tangents have passed each other: it only just does not touch.
  if (sweep > 1.5 * Math.PI) {
    return [];
  }
  const reach = (far: number): number => Math.sqrt(Math.max(far * far - radius * radius, 0));
  const whole = reach(farA) + radius * sweep + reach(farB);
  const steps = Math.max(1, Math.ceil(sweep / turnStep));
  return Array.from({ length: steps + 1 }, (_unused, index) => {
    const gone = (sweep * index) / steps;
    const angle = start + turn * gone;
    const onAxis = low + ((high - low) * (reach(farA) + radius * gone)) / whole;
    return along(along(along(middle, u, radius * Math.cos(angle)), v, radius * Math.sin(angle)), axis, onAxis);
  });
};

const bend = (before: Vector, point: Vector, after: Vector): number =>
  Math.acos(Math.min(1, Math.max(-1, dot(way(before, point), way(point, after)))));

/** The line that a cord follows. Rollers stand between two points. */
const courseOf = (path: readonly Step[], thick: number): Vector[] => {
  const line: Array<Readonly<{ point: Vector; bends: boolean }>> = [];
  for (const [index, step] of path.entries()) {
    const next = path[index + 1];
    if ('point' in step) {
      line.push({ point: step.point, bends: true });
    } else if (line.length > 0 && next && 'point' in next) {
      line.push(...overRoller(step.roller, line.at(-1)!.point, next.point).map((point) => ({ point, bends: false })));
    }
  }
  const distinct = line.filter(({ point }, index) => index === 0 || apart(point, line[index - 1]!.point) >= 1e-6);
  // At a point it bends in a small curve, not in a corner.
  return distinct.flatMap(({ point, bends }, index) => {
    const before = distinct[index - 1]?.point;
    const after = distinct[index + 1]?.point;
    const turn = before && after && bends ? bend(before, point, after) : 0;
    if (!before || !after || turn < 0.02) {
      return [point];
    }
    const cut = Math.min(Math.min(apart(before, point), apart(after, point)) * 0.45, thick * 3);
    const [enter, leave] = [along(point, way(point, before), cut), along(point, way(point, after), cut)];
    const steps = Math.ceil((1.5 * turn) / turnStep) + 1;
    return Array.from({ length: steps + 1 }, (_unused, at): Vector => {
      const t = at / steps;
      const [first, second, third] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
      return along(along([enter[0] * first, enter[1] * first, enter[2] * first], point, second), leave, third);
    });
  });
};

type Mark = Readonly<{ point: Vector; gone: number }>;

/** So many points along a part of a line. They stand closest where it turns most. */
// oxlint-disable-next-line max-params -- A line, a range on it and a count.
const spread = (line: readonly Vector[], from: number, to: number, count: number): Mark[] => {
  const steps = line.slice(1).map((point, index) => apart(point, line[index]!));
  const turns = line.map((point, index) =>
    index > 0 && index < line.length - 1 ? bend(line[index - 1]!, point, line[index + 1]!) : 0,
  );
  const whole = Math.max(
    steps.reduce((sum, step) => sum + step, 0),
    1e-9,
  );
  // Each step counts for how much it turns, and a little for how long it is.
  const long = (0.3 + 0.15 * turns.reduce((sum, turn) => sum + turn, 0)) / whole;
  const marks = [{ gone: 0, counted: 0 }];
  for (const [index, step] of steps.entries()) {
    const { gone, counted } = marks[index]!;
    marks.push({ gone: gone + step, counted: counted + step * long + (turns[index]! + turns[index + 1]!) / 2 });
  }
  const place = (value: number, measure: 'gone' | 'counted'): readonly [step: number, share: number] => {
    const found = marks.findIndex((mark) => mark[measure] >= value);
    const step = Math.min(Math.max(found === -1 ? marks.length : found, 1), marks.length - 1);
    const [low, high] = [marks[step - 1]![measure], marks[step]![measure]];
    return [step, Math.min(1, Math.max(0, (value - low) / Math.max(high - low, 1e-12)))];
  };
  const countedAt = (gone: number): number => {
    const [step, share] = place(gone, 'gone');
    return marks[step - 1]!.counted + (marks[step]!.counted - marks[step - 1]!.counted) * share;
  };
  const [first, last] = [countedAt(from), countedAt(to)];
  return Array.from({ length: count }, (_unused, index) => {
    const [step, share] = place(first + ((last - first) * index) / Math.max(count - 1, 1), 'counted');
    const before = line[step - 1]!;
    return {
      point: along(before, along(line[step]!, before, -1), share),
      gone: marks[step - 1]!.gone + steps[step - 1]! * share,
    };
  });
};

type Coil = Readonly<{
  turns: number;
  /** From the middle of the coil to the middle of the wire, when the spring is as long as `rest`. */
  radius: number;
  rest: number;
  /** Half the thickness of the wire. */
  wire: number;
}>;

/** The line of a spring's wire. The wire stays as long as it is, so a spring that is pulled longer gets narrower. */
const coilBetween = ({ turns, radius, rest, wire }: Coil, from: Vector, to: Vector): Vector[] => {
  const long = apart(from, to);
  const ahead = way(from, to);
  // The world's axis that lies most across it, so that the coil does not turn when the spring moves a little.
  const u = unit(leastAlong(ahead));
  const v = cross(ahead, u);
  const leadOf = (length: number): number => Math.min(wire * 4, length * 0.1);
  const wound = (length: number): number => length - 2 * leadOf(length);
  const around = fullTurn * turns;
  const now = Math.sqrt(Math.max((around * radius) ** 2 + wound(rest) ** 2 - wound(long) ** 2, 0)) / around;
  const steps = Math.max(1, Math.ceil(turns * coilPoints));
  const coil = Array.from({ length: steps + 1 }, (_unused, index) => {
    const share = index / steps;
    const turned = share * turns;
    // It opens out within the first half turn and closes in the last.
    const open = Math.min(1, Math.max(0, Math.min(turned, turns - turned) * 2));
    const out = now * open * open * (3 - 2 * open);
    const angle = fullTurn * turned;
    const up = leadOf(long) + wound(long) * share;
    return along(along(along(from, ahead, up), u, out * Math.cos(angle)), v, out * Math.sin(angle));
  });
  return [from, ...coil, to];
};

/** A skin over rings, with a lid at each end. */
const skin = (rings: readonly Ring[]): TriangleMesh => {
  const corner = (ring: number, side: number): number => ring * sides + (side % sides);
  const indices: number[] = [];
  for (let ring = 0; ring + 1 < rings.length; ring++) {
    for (let side = 0; side < sides; side++) {
      const across = corner(ring + 1, side + 1);
      indices.push(corner(ring, side), corner(ring, side + 1), across);
      indices.push(corner(ring, side), across, corner(ring + 1, side));
    }
  }
  const last = rings.length - 1;
  for (let side = 1; side < sides - 1; side++) {
    indices.push(corner(0, 0), corner(0, side + 1), corner(0, side));
    indices.push(corner(last, 0), corner(last, side), corner(last, side + 1));
  }
  return { positions: rings.flat().flat(), indices };
};

type Cord = Readonly<{
  path: readonly Step[];
  area: number;
  muscle: Readonly<{ volume: number; cord: number }> | undefined;
  coil: Coil | undefined;
}>;

const cordMeshes = ({ path, area, muscle, coil }: Cord, line: readonly Vector[]): MeshPiece[] => {
  const whole = line.slice(1).reduce((sum, point, index) => sum + apart(point, line[index]!), 0);
  const thin = Math.sqrt(area / Math.PI);
  // A path shorter than its tendon leaves the muscle next to nothing, but never nothing.
  const belly = muscle && Math.min(whole * 0.99, Math.max(whole * 0.01, whole - muscle.cord));
  const rollers = path.filter((step) => 'roller' in step).length;
  const count = 2 + Math.max(path.length - rollers - 2, 0) * ringsAtPoint + rollers * ringsOnRoller;
  let marks: Mark[];
  if (coil) {
    marks = line.map((point) => ({ point, gone: whole }));
  } else if (belly === undefined) {
    marks = spread(line, 0, whole, count);
  } else {
    marks = [...spread(line, 0, belly, muscleSteps + 1), ...spread(line, belly, whole, count).slice(1)];
  }
  const radiusAt = (gone: number): number =>
    // Its cross-section swells as half a wave, which holds 2/π of its greatest for the whole length.
    muscle && belly !== undefined && gone < belly
      ? Math.max(thin, Math.sqrt((muscle.volume / (2 * belly)) * Math.max(Math.sin((Math.PI * gone) / belly), 0)))
      : thin;
  let across = leastAlong(way(line[0]!, line[1]!));
  const rings = marks.map(({ point, gone }, index): Ring => {
    const ahead = way(marks[Math.max(index - 1, 0)]!.point, marks[Math.min(index + 1, marks.length - 1)]!.point);
    // Carried on from ring to ring, so that the cord does not twist.
    let flat = along(across, ahead, -dot(across, ahead));
    if (lengthOf(flat) < 1e-3) {
      flat = leastAlong(ahead);
    }
    const u = unit(flat);
    const v = cross(ahead, u);
    across = u;
    const thick = radiusAt(gone);
    return Array.from({ length: sides }, (_unused, side) => {
      const angle = (fullTurn * side) / sides;
      return along(along(point, u, thick * Math.cos(angle)), v, thick * Math.sin(angle));
    });
  });
  return belly === undefined
    ? [{ mesh: skin(rings) }]
    : [
        { mesh: skin(rings.slice(0, muscleSteps + 1)) },
        { mesh: skin(rings.slice(muscleSteps)), look: { color: pale } },
      ];
};

/** Whether a prim is a tendon that runs through space. One that only ties joints together has no path to show. */
export const isTendon = (stage: Stage, path: string): boolean =>
  stage.typeName(path) === 'MjcTendon' && stage.value(path, 'mjc:type') !== 'fixed';

/**
 * The shape of a tendon where the joints have put its path.
 *
 * @param stage - The stage, posed.
 * @param path - The tendon.
 * @param toMillimetres - From the stage to millimetres with Z up.
 * @returns Its pieces in millimetres, the muscle first, or what is wrong with it.
 */
export const tendonMeshes = (
  stage: Stage,
  path: string,
  toMillimetres: Matrix,
): ReturnType<typeof cordMeshes> | Readonly<{ problem: string }> => {
  const scale = stage.metersPerUnit * 1000;
  const size = (prim: string, name: string): number | undefined => {
    const value = stage.value(prim, name);
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const area = size(path, 'tau:tendon:area');
  if (area === undefined) {
    return { problem: 'it needs tau:tendon:area to be shown' };
  }
  const points = stage.targets(path, 'mjc:path');
  const sideSites = stage.targets(path, 'mjc:sideSites');
  const written = stage.value(path, 'mjc:path:indices');
  const order = written === undefined ? points.map((_unused, index) => index) : numbersOf(written);
  const beside = numbersOf(stage.value(path, 'mjc:sideSites:indices'));
  const known = new Set(stage.prims());
  const placeOf = (prim: string): Matrix => multiply(stage.worldTransform(prim), toMillimetres);
  const steps: Step[] = [];
  for (const [index, target] of order.entries()) {
    const point = points[target];
    if (point === undefined || !known.has(point)) {
      return { problem: 'its path names something that is not there' };
    }
    const place = placeOf(point);
    const middle = applyToPoint(place, [0, 0, 0]);
    // A site is a point, whatever it is drawn as.
    if (stage.typeName(point) !== 'Cylinder' || stage.apiSchemas(point).includes('MjcSiteAPI')) {
      steps.push({ point: middle });
      continue;
    }
    const letter = stage.value(point, 'axis');
    const axis: Vector = letter === 'X' ? [1, 0, 0] : letter === 'Y' ? [0, 1, 0] : [0, 0, 1];
    const site = sideSites[beside[index] ?? -1];
    steps.push({
      roller: {
        middle,
        axis: way(middle, applyToPoint(place, axis)),
        radius: (size(point, 'radius') ?? 1) * scale,
        side: site === undefined || !known.has(site) ? undefined : applyToPoint(placeOf(site), [0, 0, 0]),
      },
    });
  }
  const [first, last] = [steps[0], steps.at(-1)];
  if (steps.length < 2 || !first || !last || !('point' in first) || !('point' in last)) {
    return { problem: 'its path has to begin and end at a point' };
  }
  const volume = size(path, 'tau:muscle:volume');
  const turns = size(path, 'tau:tendon:coils');
  let coil: Coil | undefined;
  if (turns !== undefined) {
    const radius = size(path, 'tau:tendon:coilRadius');
    if (steps.length !== 2) {
      return { problem: 'a spring runs straight between two points' };
    }
    if (radius === undefined) {
      return { problem: 'a spring needs tau:tendon:coilRadius to be shown' };
    }
    // A length of none and one: a string, which is at rest at any length up to that.
    const rest = numbersOf(stage.value(path, 'mjc:springlength')).at(-1);
    coil = {
      turns,
      radius: radius * scale,
      rest: rest === undefined ? apart(first.point, last.point) : rest * scale,
      wire: Math.sqrt((area * scale * scale) / Math.PI),
    };
  }
  const cord: Cord = {
    path: steps,
    area: area * scale * scale,
    muscle:
      volume === undefined
        ? undefined
        : { volume: volume * scale ** 3, cord: (size(path, 'tau:muscle:tendonLength') ?? 0) * scale },
    coil,
  };
  const line = coil ? coilBetween(coil, first.point, last.point) : courseOf(steps, Math.sqrt(cord.area / Math.PI));
  const isLine = line.flat().every((value) => Number.isFinite(value)) && line.length > 1;
  if (!isLine || line.every((point) => apart(point, line[0]!) === 0)) {
    return { problem: 'its path has no length' };
  }
  return cordMeshes(cord, line);
};
