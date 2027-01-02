/**
 * The lift: a traced build and the kernel's table at the base become a word program whose outputs are the table's
 * words, with guards and a level for each slot (charter "Lift rules and verification", steps 1 to 7). It never
 * predicts topology: the kernel's table says which faces, loops and vertices exist, and the program recomputes their
 * numbers. Every output is checked against the kernel's word at the base (`checked.base`).
 */
/* oxlint-disable no-bitwise -- Slot dependence is a bit mask over slot indices. */
import {
  pruneScalarProgramSteps,
  remapScalarNames,
  scalarGuardMargins,
  scalarOpCode,
  scalarProgramLimits,
  scalarSlotMaskSteps,
} from '@taucad/scalar-core';
import type { ScalarGuard, ScalarGuardSource, ScalarReason, ScalarSlot } from '@taucad/scalar-core';

import { evaluateRecord as evaluateRecordPoint, implicitOf, readBase } from '#base.js';
import type { BaseCurve, BaseFace, BasePart, BaseRecord } from '#base.js';
import { faceKind } from '@taucad/brep-table-core';
import { creditShells, ownersOf, saidBy } from '#credit.js';
import type { ShelledFace } from '#credit.js';
import { createLowering, pointersOf, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import { arithmetic, createTape, hiddenOf, isNear, valuesOf } from '#tape.js';
import type { Term, Vec, Vec3 } from '#tape.js';
import { solveVertices } from '#vertices.js';
import type { LiftMark, Net } from '#rules/interpret.js';
import { boxRoom, quarterRoom, ringRoom } from '#room.js';
import { equations, newtonIterations } from '#solve.js';
import {
  apexAngle,
  createRecorder,
  leastSweep,
  mayOverlap,
  plainRecord,
  reachesPast,
  recordWords,
  turnedFrom,
} from '#surfaces.js';
import type { FramedRecord, RuleSurface, ScalarRecord } from '#surfaces.js';
import { readTopology } from '#topology.js';
import type { PlainPlane } from '#topology.js';
import type { LiftInput, LiftOutput, LiftResult } from '#types.js';

const tau = 2 * Math.PI;

/**
 * Base-point match: a rule surface matches a face when every sample point is within this distance (mm).
 */
export const liftMatchTolerance = 1e-6;

/**
 * Base-point check: an output word passes when it is within this of the kernel's 64-bit word.
 */
export const liftBaseTolerance = 1e-6;

type PendingGuard = {
  name: string;
  value: Term;
  source: ScalarGuardSource;
  margin: number;
};
type PendingOutput = {
  value: Term;
  part: number;
  section: LiftOutput['section'];
  word: number;
  angle: boolean;
};

const angleDifference = (a: number, b: number): number => {
  const d = Math.abs(a - b) % tau;
  return Math.min(d, tau - d);
};

/**
 * Do work that yields between small pieces in one go.
 * @param steps - The work.
 * @returns What it returns.
 */
export function finish<Result>(steps: Generator<undefined, Result>): Result {
  let step = steps.next();
  while (!step.done) {
    step = steps.next();
  }
  return step.value;
}

/** Sixteen points of a record over a parameter box. */
function gridPoints(r: BaseRecord, [u0, u1, v0, v1]: BaseFace['box']): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i <= 3; i += 1) {
    for (let j = 0; j <= 3; j += 1) {
      out.push(evaluateRecordPoint(r, u0 + ((u1 - u0) * i) / 3, v0 + ((v1 - v0) * j) / 3));
    }
  }
  return out;
}

function samplePoints(face: BaseFace): Vec3[] {
  const r = face.record!;
  const out = gridPoints(r, face.box);
  for (const loop of face.loops) {
    for (const curve of loop) {
      for (const uv of [curve.start, curve.mid, curve.end]) {
        out.push(evaluateRecordPoint(r, uv[0], uv[1]));
      }
    }
  }
  return out;
}

/** A rule surface that holds a face at the base. */
type Hit = Readonly<{ surface: RuleSurface; record: ScalarRecord; error: number; fit: number }>;

/** Candidate surfaces compared with a face between yields. */
const matchChunk = 32;
/**
 * The shortest edge and the least radius of one that a drag may draw, in mm. From about 5 µm down the kernel leaves
 * edges out, draws arcs as lines, or fails.
 */
const leastEdge = 0.01;
/** The least trim, as a share of its face's box: the table's writer drops one under 1e-4 (V5). */
const leastTrim = 1.1e-4;
/** Brings 1e-7, the most an identity may be off, to the margin of a topology guard. */
const identityScale = scalarGuardMargins.topology / 1e-7;

/**
 * Compare a candidate's record with the kernel's: the cheap tests first, for most candidates fail them and the points
 * are many.
 * @param framed - The candidate's record.
 * @param kernel - The kernel's record of the face.
 * @param points - Sample points of the face.
 * @returns The largest distance of a point and how much of the frame no rule names, or undefined for no match.
 */
function matchSurface(
  { record, anchor, x }: FramedRecord,
  kernel: BaseRecord,
  points: readonly Vec3[],
): Omit<Hit, 'surface'> | undefined {
  const r = plainRecord(record);
  const scalarError = Math.max(
    Math.abs(r.radius - kernel.radius),
    Math.abs(Math.abs(r.minor) - Math.abs(kernel.minor)),
    Math.abs(r.major - kernel.major),
    Math.abs(r.semiAngle - kernel.semiAngle),
  );
  const axisError = 1 - Math.abs(r.z[0] * kernel.z[0] + r.z[1] * kernel.z[1] + r.z[2] * kernel.z[2]);
  if (!(scalarError < liftMatchTolerance && axisError < 1e-9)) {
    return undefined;
  }
  let error = 0;
  for (const point of points) {
    error = Math.max(error, Math.abs(implicitOf(r, point)));
    if (!(error < liftMatchTolerance)) {
      return undefined;
    }
  }
  return { record, error, fit: (anchor >= 0 ? 0 : 2) + (x >= 0 ? 0 : 1) };
}

/**
 * Lift a traced build onto the kernel's table at the base.
 * @param input - The table, its shadows, the slots, the operation stream and the rule mapping.
 * @returns The artifact without its table, the demoted slots and statistics.
 * @public
 */
export function lift(input: LiftInput): LiftResult {
  return finish(liftSteps(input));
}

/**
 * The lift in steps, for a host that must stay responsive: each `next()` does a small piece of the work, and the last
 * one returns what `lift` returns. When the host steps, and whether it stops early, never changes the result.
 * @param input - As for `lift`.
 * @returns The steps.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function, max-statements, complexity -- the pipeline in order; each step is commented.
export function* liftSteps(input: LiftInput): Generator<undefined, LiftResult> {
  const tape = createTape();
  const math = arithmetic(tape);
  const { term, add, sub, mul, div, abs, atan2, hypot, floor, min, max, vadd, vsub, vmul, vdot, cos } = math;
  const eq = equations(math);

  // ---- slots
  const slotIndex = new Map<string, number>();
  for (const [index, slot] of input.slots.entries()) {
    if (slot.level !== 'structural') {
      slotIndex.set(slot.pointer, index);
    }
  }
  const resolve: SlotResolver = (node, exact) => {
    const pointer = typeof node.label === 'number' ? input.parameters?.[node.label] : node.label;
    const index = pointer === undefined ? undefined : slotIndex.get(pointer);
    if (index === undefined) {
      return undefined;
    }
    const slot = input.slots[index]!;
    const register = tape.slot(index, slot.base);
    if (slot.scale === 1) {
      return register;
    }
    if (exact) {
      throw new Unliftable('no-rule', 'A scaled parameter is rounded.');
    }
    return div(register, slot.scale);
  };

  const guards: PendingGuard[] = [];
  const marks: LiftMark[] = [];
  /** Hold a value above its margin. Where it is not at the base, no drag of what it reads may be drawn. */
  // oxlint-disable-next-line max-params -- a name, a value, its source and, for an angle, its radius.
  const guard = (name: string, value: Term, source: ScalarGuardSource, radius?: number): void => {
    if (tape.live(value)) {
      // D30: the source's margin, or for an angle the angle that moves a point at `radius` by that margin.
      const least = scalarGuardMargins[source];
      const margin = radius !== undefined && radius > 0 ? Math.max(least, least / radius) : least;
      if (value.v > margin) {
        guards.push({ name, value, source, margin });
      } else {
        marks.push({ values: [value], pointers: [], reason: 'no-guard', detail: name });
      }
    }
  };
  // Values that are zero at the base and must be zero for every slot value (an over-determined vertex, a tangency):
  // checked at two generic points once the tape is complete, and a coincidence otherwise (`equality`).
  // One of an edge or a vertex alone is `isLocal`: past it edges come and go, on surfaces that stay right.
  const coincidences: Array<{ value: Term; detail: string; isLocal?: boolean }> = [];

  // ---- 1. surfaces by rule
  const base = yield* readBase(input.table, input.shadows);
  const interpretation = yield* input.interpreter.interpret(
    tape,
    input,
    resolve,
    base.flatMap(({ faces }) => faces.flatMap(({ record }) => record ?? [])),
  );
  for (const item of interpretation.guards) {
    guard(item.name, item.value, 'rule');
  }
  marks.push(...interpretation.marks);
  coincidences.push(...interpretation.identities);
  const candidates = Map.groupBy(
    new Set(interpretation.solids.flatMap((solid) => solid.surfaces)),
    (surface) => surface.shape.kind,
  );
  let auxSurfaces = interpretation.solids.flatMap((solid) => [
    ...solid.aux,
    ...solid.surfaces.filter((surface) => !surface.offer && surface.shape.kind === 'plane'),
  ]);

  /** Each solid of the build: all its surfaces, and those of each solid it is a group of. */
  const known = interpretation.solids.map(({ surfaces, members = [surfaces] }) => ({
    all: new Set(surfaces),
    members: members.map((member) => new Set(member)),
  }));

  /** Where the profiles turn: vertices on them need no choice between roots. */
  const corners = interpretation.solids.flatMap((solid) => solid.corners);

  // Generic slot values for the program-only comparison of candidates that coincide at the base.
  const genericSlots = input.slots.map((slot, index) =>
    slot.base === 0 ? 0.0137 * (index + 1) : slot.base * (1 + 0.0137 * (index + 1)),
  );
  const genericPoints = [genericSlots, genericSlots.map((slot) => slot * 1.0371 + 0.0029)];
  const distantSlots = input.slots.map(({ base }, index) => base + (1 + Math.abs(base)) * (7 + 0.137 * (index + 1)));
  /** Slots that part surfaces which are one at the base: no program ever moves them. */
  const frozen = new Set<number>();
  /** The program with one slot moved, by slot. */
  const alone = new Map<number, ReturnType<typeof tape.builder.follow>>();
  let generic = genericPoints.map((slots) => tape.builder.follow(slots));
  /** The program far from the base, where a value that starts as a square has grown. */
  let distant = tape.builder.follow(distantSlots);
  /** Bring the generic points up to the tape, a little at a time. */
  const follow = (): void => {
    for (const registers of [...generic, distant]) {
      registers();
    }
  };
  const isOffFar = (value: Term, most: number): boolean =>
    Math.abs(distant()[value.r]!) > most * (1 + Math.abs(value.v));
  /**
   * Whether a value that is zero at the base is zero at both generic points too. They are near the base, where the square of
   * a small change is next to nothing, so one with no pieces must be zero far away as well. One of several pieces may
   * not be, and one that is not quite zero there is asked again in every drag: each has a guard (`still holds`).
   */
  const identical = (value: Term): boolean => {
    const scale = 1 + Math.abs(value.v);
    return (
      generic.every((registers) => Math.abs(registers()[value.r]!) <= 1e-9 * scale) &&
      (tape.pieced(value) || !isOffFar(value, 1e-8))
    );
  };

  // ---- booleans: what keeps their operands' faces apart, crossing or together
  const separation = yield* input.interpreter.guardBooleans({
    tape,
    resolve,
    ...interpretation,
    identical,
  });
  for (const item of separation.guards) {
    guard(item.detail, item.value, 'topology');
  }
  marks.push(...separation.marks);
  coincidences.push(...separation.identities);
  // A buried end is no face, though it lies on one at the base.
  auxSurfaces = auxSurfaces.filter((surface) => !separation.buried.has(surface));
  /**
   * Take surfaces that coincide at the base alone for one: a parameter that parts them is `equality`, so no program ever
   * moves it, and everything after this reads it as the constant it is.
   */
  const freeze = function* (parted: ReadonlyArray<Readonly<{ value: Term; detail: string }>>) {
    const before = frozen.size;
    for (const [index, slot] of input.slots.entries()) {
      yield;
      if (slot.level === 'structural' || frozen.has(index)) {
        continue;
      }
      let follow = alone.get(index);
      if (!follow) {
        follow = tape.builder.follow(input.slots.map(({ base }, at) => (at === index ? genericSlots[index]! : base)));
        alone.set(index, follow);
      }
      const registers = follow();
      const parting = parted.find(({ value }) => Math.abs(registers[value.r]!) > 1e-9);
      if (parting) {
        frozen.add(index);
        marks.push({ values: [], pointers: [slot.pointer], reason: 'equality', detail: parting.detail });
      }
    }
    if (frozen.size > before) {
      const follower = (slots: readonly number[]) =>
        tape.builder.follow(slots.map((value, index) => (frozen.has(index) ? input.slots[index]!.base : value)));
      generic = genericPoints.map((slots) => follower(slots));
      distant = follower(distantSlots);
    }
    // What two of them part together only is caught here, with every other parameter in it.
    coincidences.push(...parted);
  };
  if (separation.coincidences.length > 0) {
    yield* freeze(separation.coincidences);
  }
  const recorder = createRecorder(math);
  /** Values that are zero while two records of one kind, on one surface at the base, are on one surface. */
  const apart = (a: ScalarRecord, b: ScalarRecord): Term[] => {
    const offset = vsub(b.origin, a.origin);
    const along = vdot(offset, a.z);
    const out: Term[] = a.kind === 'sphere' ? [] : [...math.vcross(a.z, b.z)];
    if (a.kind === 'plane') {
      return [...out, along];
    }
    out.push(...(a.kind === 'torus' || a.kind === 'sphere' ? offset : vsub(offset, vmul(a.z, along))));
    const grown = a.semiAngle ? add(a.radius!, mul(along, math.tan(a.semiAngle))) : a.radius;
    for (const [x, y] of [
      [grown, b.radius],
      [a.semiAngle, b.semiAngle],
      [a.major, b.major],
      [a.minor, b.minor],
    ]) {
      if (x && y) {
        // A cone's angle and a torus's radius may have either sign.
        out.push(sub(x, mul(y, Math.sign(x.v * y.v))));
      }
    }
    return out;
  };
  yield;

  const outputs: PendingOutput[] = [];
  const statistics = {
    faces: 0,
    facesMatched: 0,
    ambiguous: 0,
    vertices: 0,
    linear: 0,
    lineQuadric: 0,
    newton: 0,
    unsolved: 0,
    curvesLifted: 0,
    curvesKept: 0,
    instructionsBuilt: 0,
  };
  const matched = new Set<RuleSurface>();
  /** The faces that shells made a side of. */
  const shelled: Array<ShelledFace<RuleSurface['offer'], RuleSurface | undefined>> = [];
  /** The shells and fillets that made a face. */
  const working = new Set<RuleSurface['offer']>();
  /** The shells with two faces on one surface: the kernel makes them where a wall has no room or two walls cross. */
  const doubled = new Set<RuleSurface['offer']>();
  const notLiftedFaces: Array<{ part: number; face: number }> = [];

  /** Whether two surfaces are one, or the same side that the same shell or fillet made of two solids that are the same. */
  const isSame = (a: RuleSurface, b: RuleSurface): boolean =>
    a === b || (a.offer !== undefined && a.offer === b.offer && a.label === b.label);

  /** Whether one of some shells is of a solid that another of them had hollowed. */
  const isShelledTwice = (shells: ReadonlySet<RuleSurface['offer']>): boolean =>
    shells.size > 1 &&
    interpretation.finders.some(
      ({ offer, operand }) =>
        shells.has(offer) &&
        operand.surfaces.some((surface) => {
          let first: RuleSurface | undefined = surface;
          while (first && !first.of) {
            first = first.source;
          }
          return first?.offer !== undefined && shells.has(first.offer);
        }),
    );

  const nets = interpretation.solids.flatMap((solid) => solid.nets ?? []);
  /** The numbers of a free-form face, where one side by rule has a pole at each of its own and no other. */
  const polesOf = (face: BaseFace, part: BasePart): ReadonlyArray<{ word: number; values: Term[] }> | undefined => {
    const [degreeU, degreeV, , count] = part.words.surfaces.subarray(face.offset + 12, face.offset + 16) as unknown as [
      number,
      number,
      number,
      number,
    ];
    const inPatch = (degreeU + 1) * (degreeV + 1);
    const own = Array.from({ length: count * inPatch }, (_, index) => {
      const word = face.offset + 16 + Math.floor(index / inPatch) * (4 + 4 * inPatch) + 4 + 4 * (index % inPatch);
      const [x, y, z, weight] = part.shadows.surfaces.subarray(word, word + 4) as unknown as [
        number,
        number,
        number,
        number,
      ];
      return { word, weight, at: [x / weight, y / weight, z / weight] as const };
    });
    const found = nets.flatMap((net) => {
      const used = new Set<Net['poles'][number]>();
      const values = own.flatMap(({ word, weight, at }) => {
        const poles = net.poles.filter(
          (pole) => Math.abs(pole.weight - weight) < 1e-9 && isNear(valuesOf(pole.at), at, liftMatchTolerance * weight),
        );
        const [first] = poles;
        // Poles that are one at the base must be one for every slot value.
        if (!first || poles.some((pole) => pole.at.some((value, k) => !identical(sub(value, first.at[k]!))))) {
          return [];
        }
        for (const pole of poles) {
          used.add(pole);
        }
        return [{ word, values: first.at.map((value) => mul(value, weight)) }];
      });
      return values.length === own.length && used.size === net.poles.length ? [values] : [];
    });
    // One face on two sides by rule: nothing says which it follows.
    return found.length === 1 ? found[0] : undefined;
  };

  for (const part of base) {
    const nameOf = (face: BaseFace): string => `part ${String(part.index)} face ${String(face.index)}`;
    /** Write words of the part, one after another; `isAngle` says which are angles. */
    // oxlint-disable-next-line max-params -- where the words are, what they hold and which are angles.
    const put = (
      section: LiftOutput['section'],
      first: number,
      values: readonly Term[],
      isAngle: (k: number) => boolean,
    ): void => {
      for (const [k, value] of values.entries()) {
        outputs.push({ value, part: part.index, section, word: first + k, angle: isAngle(k) });
      }
    };
    /** The surfaces with a face of this part: a solid that is in the build twice has each of them twice. */
    const own = new Set<RuleSurface>();
    // ---- 2 and 3. base-point match and frame convention
    const records: Array<ScalarRecord | undefined> = [];
    /** The faces whose frame is the kernel's own in part, by no rule, on a solid that a parameter may turn. */
    const unnamed = new Map<number, NonNullable<RuleSurface['spin']>>();
    const plain: Array<BaseRecord | undefined> = [];
    /** The rule surfaces on each matched face, by face. */
    const on = new Map<number, readonly RuleSurface[]>();
    /** What each matched face may say of the shells and the fillets. */
    const made: Array<Readonly<{ face: number; isMade: boolean; isShown: boolean }>> = [];
    /** The tori that a shell or a fillet made. */
    const blends: Array<Readonly<{ face: number; record: ScalarRecord; surface: RuleSurface }>> = [];
    /** Hold a room above zero. Where the base has none, the next rounding, of any number, may change what is built. */
    const needRoom = (name: string, room: Term, { offer = [] }: Pick<RuleSurface, 'offer'>): void => {
      guard(name, room, 'topology');
      if (room.v < 1e-6) {
        marks.push({ values: offer, pointers: [], reason: 'no-guard', detail: name });
      }
    };
    const mapped = input.parameterMaps?.[part.index];
    for (const face of part.faces) {
      yield;
      statistics.faces += 1;
      const kernel = face.record;
      const poles = face.kind === faceKind.bezierSet ? polesOf(face, part) : undefined;
      if (poles) {
        // Only its poles are written: where its edges go has no rule.
        statistics.facesMatched += 1;
        records.push(undefined);
        plain.push(undefined);
        for (const { word, values } of poles) {
          put('surfaces', word, values, () => false);
        }
        continue;
      }
      if (!kernel || (mapped?.[face.index] ?? 0) !== 0) {
        records.push(undefined);
        plain.push(undefined);
        notLiftedFaces.push({ part: part.index, face: face.index });
        continue;
      }
      const points = samplePoints(face);
      follow();
      const recordOf = recorder(kernel);
      const hits: Hit[] = [];
      const all = (candidates.get(kernel.kind) ?? []).filter((surface) => !separation.buried.has(surface));
      for (let first = 0; first < all.length; first += matchChunk) {
        yield;
        for (const surface of all.slice(first, first + matchChunk)) {
          const hit = matchSurface(recordOf(surface), kernel, points);
          if (hit) {
            hits.push({ ...hit, surface });
          }
        }
      }
      const frame = [kernel.x, kernel.y] as const;
      const corners = (): Vec3[] => {
        const [u0, u1, v0, v1] = face.box;
        return [u0, u1].flatMap((u) => [v0, v1].map((v) => evaluateRecordPoint(kernel, u, v)));
      };
      if (kernel.kind === 'plane' && hits.length > 1) {
        // One plane may hold faces far from one another: those that end before this one starts are others.
        const box = corners();
        const near = hits.filter(({ surface }) => mayOverlap(surface.bounds, box, frame));
        hits.splice(0, hits.length, ...(near.length > 0 ? near : hits));
      }
      let best = hits.sort((a, b) => a.fit - b.fit || a.error - b.error)[0];
      if (best && hits.length > 1) {
        // Candidates that coincide at the base must be the same surface at the generic points, once the slots that part
        // them are held, or the face is ambiguous.
        const { record } = best;
        const detail = `${nameOf(face)}: two surfaces are one`;
        const same = hits.flatMap((hit) => (hit.record === record ? [] : apart(record, hit.record)));
        const parting = same.filter((value) => tape.live(value) && !identical(value));
        if (parting.length > 0) {
          yield* freeze(parting.map((value) => ({ value, detail })));
        }
        if (parting.some((value) => !identical(value))) {
          statistics.ambiguous += 1;
          best = undefined;
        } else {
          coincidences.push(...same.map((value) => ({ value, detail })));
        }
      }
      if (!best) {
        records.push(undefined);
        plain.push(undefined);
        notLiftedFaces.push({ part: part.index, face: face.index });
        continue;
      }
      statistics.facesMatched += 1;
      on.set(
        face.index,
        hits.map(({ surface }) => surface),
      );
      if (own.has(best.surface) && !best.surface.isPieced) {
        doubled.add(best.surface.offer);
      }
      own.add(best.surface);
      const isMade = hits.every(({ surface }) => surface.offer);
      /** Whether what no shell or fillet made is too small to be this face: a hole that ends on the floor of a box. */
      const isShown =
        isMade ||
        (kernel.kind === 'plane' &&
          reachesPast(
            corners(),
            hits.flatMap(({ surface }) => (surface.offer ? [] : [surface.bounds])),
            frame,
          ));
      made.push({ face: face.index, isMade, isShown });
      const label = nameOf(face);
      const { record, x } = recordOf(best.surface, { guard, label });
      const { turn, once, way, of, spin } = best.surface;
      if (spin && (record.kind === 'sphere' || (x === -1 && record.kind !== 'plane'))) {
        unnamed.set(face.index, spin);
      }
      if (record.kind === 'torus') {
        // An arc turned about an axis is a torus to the kernel while it is a ring, and another kind of surface after. So
        // is the offset of a torus while that one is a ring, and the offset of that offset.
        const tubes: Term[] = [];
        for (let own = way ? best.surface : of; own?.shape.kind === 'torus'; own = own.of) {
          tubes.push(own.shape.minor);
        }
        if (tubes.length > 0) {
          needRoom(`${label}: torus stays a ring`, ringRoom(math, record.major!, tubes), best.surface);
        }
        if (of ?? !way) {
          blends.push({ face: face.index, record, surface: best.surface });
        }
      }
      if (turn) {
        guard(`${label}: the corner of a fillet keeps its turn`, turn, 'topology');
      }
      const room = once?.();
      if (room) {
        needRoom(`${label}: blend meets the opened face once`, room, best.surface);
      }
      records.push(record);
      plain.push(plainRecord(record));
      // A table has no radius under zero, nor has a cone at its point of reference, wherever its face is.
      for (const key of ['radius', 'major', 'minor'] as const) {
        const value = record[key];
        if (value && tape.live(value) && Math.abs(value.v) > 1e-12) {
          guard(`${label}: ${record.kind} ${key} keeps its sign`, math.held(value), 'rule');
        }
      }
      put('surfaces', face.offset, recordWords(record), () => false);
    }

    // ---- 4. topology
    const auxPlanes: PlainPlane[] = [];
    const auxScalar: Array<{ n: Vec; p: Vec; maker: symbol | undefined }> = [];
    for (const surface of auxSurfaces) {
      if (surface.shape.kind !== 'plane') {
        continue;
      }
      const n = math.vunit(surface.shape.n);
      auxPlanes.push({ point: valuesOf(surface.shape.p), normal: valuesOf(n) });
      auxScalar.push({ n, p: surface.shape.p, maker: surface.maker });
    }
    const topology = yield* readTopology(part, plain, auxPlanes);
    if (topology.open !== undefined) {
      // The kernel hands over such a solid where two fillets of one wall have no room. A new build may mend it.
      marks.push({
        values: records.flatMap((record) => (record ? recordWords(record) : [])),
        pointers: [],
        reason: 'no-guard',
        detail: `part ${String(part.index)} face ${String(topology.open)}: an edge that no other face has`,
      });
    }

    // A seam lies where the kernel's `x` is, and turns with its solid. The frame keeps the `x` of the base where no rule names
    // it, and of a sphere the axis too, which every border is told by.
    for (const [face, spin] of unnamed) {
      const [kernel, drawn] = [part.faces[face]!.record!, records[face]!];
      const isSphere = drawn.kind === 'sphere';
      if (isSphere || topology.curves[face]!.flat().some(({ neighbour }) => neighbour === face)) {
        const values = (isSphere ? (['x', 'z'] as const) : (['x'] as const)).flatMap((axis) =>
          turnedFrom(math, spin, kernel[axis], drawn[axis]),
        );
        const detail = `${nameOf(part.faces[face]!)}: its seam turns with it`;
        if (values.every((value) => identical(value))) {
          coincidences.push(...values.map((value) => ({ value, detail, isLocal: true })));
        } else {
          marks.push({ values, pointers: [], reason: 'no-guard', detail, isLocal: true });
        }
      }
    }

    // The kernel writes a circle where it cuts a ring, and a spline, which is off it, where it cuts a torus that is none.
    // A border that touches its neighbour is not cut: the kernel sweeps it, and the offset of a fillet may be any torus.
    for (const { face, record, surface } of blends) {
      const isCut = topology.curves[face]!.flat().some(
        ({ neighbour, v0 }) =>
          neighbour !== face &&
          !topology.vertices[v0]?.tangentPairs.some((pair) => pair.includes(face) && pair.includes(neighbour)),
      );
      if (isCut || part.faces[face]!.loops.length === 0) {
        const name = `${nameOf(part.faces[face]!)}: torus is cut as a ring`;
        needRoom(name, ringRoom(math, record.major!, [record.minor!]), surface);
      }
    }

    // ---- 5. vertex solves
    // A face may lie on a surface of another solid too. This part is a solid with a surface on each of its faces, and a
    // piece of it is, where that is a group, a member with one on each face of the piece.
    const groups = known.filter(({ all }) => ownersOf([...on.values()], [all]).length > 0);
    const ownersIn = new Map(
      [...Map.groupBy(on, ([face]) => topology.pieces[face]!)].map(([piece, held]) => {
        const surfaces = held.map(([, hits]) => hits);
        return [piece, groups.flatMap(({ members }) => ownersOf(surfaces, members))] as const;
      }),
    );
    const ownersAt = (face: number): ReadonlyArray<ReadonlySet<RuleSurface>> =>
      ownersIn.get(topology.pieces[face]!) ?? [];
    /** The surfaces on a face that one of its solids may have there; all of them where none is known. */
    const possible = part.faces.map(({ index }) => {
      const owners = ownersAt(index);
      const hits = on.get(index) ?? [];
      return owners.length === 0 ? hits : hits.filter((surface) => owners.some((solid) => solid.has(surface)));
    });
    const makers = possible.map((hits) => new Set(hits.map(({ maker }) => maker)));
    // A face answers for the shells and the fillets of its own solid alone, not for those of one it touches.
    for (const { face, isMade, isShown } of made) {
      for (const surface of possible[face]!) {
        for (let own: RuleSurface | undefined = surface; own; own = own.source) {
          matched.add(own);
        }
      }
      const said = saidBy(on.get(face)!, ownersAt(face), isSame);
      for (const { offer } of isMade ? said : []) {
        working.add(offer);
      }
      const sides = said.flatMap((surface) => (surface.of ? [{ shell: surface.offer, wall: surface.of }] : []));
      if (sides.length > 0) {
        // A side that either of two shells of one solid may have made says of neither that it did.
        shelled.push({ says: isShown && !isShelledTwice(new Set(sides.map(({ shell }) => shell))), sides });
      }
    }
    const vertices = yield* solveVertices({
      eq,
      part: part.index,
      topology,
      records,
      plain,
      auxPlanes,
      auxScalar,
      corners,
      makers,
      identical,
      guard,
      coincidence: (value, detail) => coincidences.push({ value, detail, isLocal: true }),
    });
    const { solved } = vertices;
    follow();
    for (const key of ['vertices', 'linear', 'lineQuadric', 'newton', 'unsolved'] as const) {
      statistics[key] += vertices.counts[key];
    }

    // ---- 6. trims, parameter boxes and their guards
    // oxlint-disable-next-line max-params -- an angle, its base value, a label and the radius it is measured at.
    const wrap = (x: Term, reference: number, label: string, radius: number): Term => {
      if (!tape.live(x)) {
        return term(x.v - Math.round((x.v - reference) / tau) * tau);
      }
      const turns = floor(add(div(sub(x, reference), tau), 0.5));
      const y = sub(x, mul(turns, tau));
      const branch = sub(0.9 * Math.PI, abs(sub(y, reference)));
      guard(`${label}: periodic branch held`, branch, 'topology', radius);
      tape.name({ name: 'turn', reg: y.r, angle: x.r, branch: branch.r });
      return y;
    };
    // oxlint-disable-next-line max-params -- a record, a point, the base uv and a label for its guards.
    const uvOf = (r: ScalarRecord, x: Vec, reference: readonly [number, number], label: string): [Term, Term] => {
      const l = eq.local(r, x);
      switch (r.kind) {
        case 'plane': {
          return [l[0], l[1]];
        }
        case 'cylinder': {
          return [wrap(atan2(l[1], l[0]), reference[0], label, Math.abs(r.radius!.v)), l[2]];
        }
        case 'cone': {
          const u = wrap(atan2(l[1], l[0]), reference[0], label, Math.hypot(l[0].v, l[1].v));
          const turned = apexAngle(math, l, u);
          if (turned) {
            coincidences.push({ value: turned, detail: `${label}: angle at an apex`, isLocal: true });
          }
          return [u, div(l[2], cos(r.semiAngle!))];
        }
        case 'torus': {
          return [
            wrap(atan2(l[1], l[0]), reference[0], label, Math.hypot(l[0].v, l[1].v)),
            wrap(atan2(l[2], sub(hypot(l[0], l[1]), r.major!)), reference[1], label, Math.abs(r.minor!.v)),
          ];
        }
        case 'sphere': {
          if (Math.hypot(l[0].v, l[1].v) < 1e-7) {
            // At a pole, where every meridian ends.
            coincidences.push(
              { value: l[0], detail: label, isLocal: true },
              { value: l[1], detail: label, isLocal: true },
            );
            return [term(reference[0]), term(reference[1])];
          }
          return [
            wrap(atan2(l[1], l[0]), reference[0], label, Math.hypot(l[0].v, l[1].v)),
            atan2(l[2], hypot(l[0], l[1])),
          ];
        }
      }
    };
    const point3 = (face: number, curve: BaseCurve, at: 'start' | 'end'): Vec3 =>
      evaluateRecordPoint(part.faces[face]!.record!, curve[at][0], curve[at][1]);

    for (const face of part.faces) {
      const record = records[face.index];
      if (!record) {
        continue;
      }
      follow();
      const periodicU = record.kind !== 'plane';
      const periodicV = record.kind === 'torus';
      const extents: Array<[Term, Term]> = [];
      /** The lengths of trims that a drag may change, each once. */
      const lengths = new Map<number, Term>();
      /** How far trims of a curved face run in `u` or in `v`: the way each runs farther at the base, for its box. */
      const runs = [new Map<number, Term>(), new Map<number, Term>()] as const;
      const complete = { all: face.loops.length > 0 };
      const radii = new Map<number, Term>();
      for (const [loopIndex, loop] of face.loops.entries()) {
        for (const [curveIndex, curve] of loop.entries()) {
          yield;
          const ref = topology.curves[face.index]![loopIndex]![curveIndex]!;
          const label = `${nameOf(face)} curve ${String(curve.index)}`;
          const p0 = ref.v0 >= 0 ? solved[ref.v0] : undefined;
          const p1 = ref.v1 >= 0 ? solved[ref.v1] : undefined;
          // A kept trim's words are not outputs: the check below demotes every slot that reaches the build (D27).
          const keep = (): void => {
            complete.all = false;
            statistics.curvesKept += 1;
          };
          if (!p0 || !p1 || (curve.type !== 'line' && curve.type !== 'arc')) {
            keep();
            continue;
          }
          const b0 = point3(face.index, curve, 'start');
          const b1 = point3(face.index, curve, 'end');
          const direction: Vec3 = [b1[0] - b0[0], b1[1] - b0[1], b1[2] - b0[2]];
          const length = Math.hypot(...direction);
          const word = curve.index * 8;
          const keepDirection = (): void => {
            if (length > 1e-9) {
              const [x, y, z] = direction;
              const kept = vdot(vsub(p1, p0), math.kv([x / length, y / length, z / length]));
              guard(`${label}: edge keeps its direction`, sub(kept, leastEdge), 'topology');
              lengths.set(kept.r, kept);
            }
          };
          if (curve.type === 'line') {
            const a = uvOf(record, p0, curve.start, label);
            const b = uvOf(record, p1, curve.end, label);
            keepDirection();
            if (record.kind !== 'plane') {
              const [first, last] = [curve.start, curve.end];
              const [u, v] = [sub(b[0], a[0]), sub(b[1], a[1])];
              const spans = [face.box[1] - face.box[0], face.box[3] - face.box[2]] as const;
              const isAlong = Math.abs(last[0] - first[0]) / spans[0] < Math.abs(last[1] - first[1]) / spans[1];
              const run = math.held(isAlong ? v : u);
              runs[isAlong ? 1 : 0].set(run.r, run);
            }
            extents.push(a, b);
            const flags = [periodicU, periodicV, periodicU, periodicV];
            put('curves', word + 1, [...a, ...b], (k) => flags[k]!);
            statistics.curvesLifted += 1;
            continue;
          }
          const neighbour = ref.neighbour >= 0 && ref.neighbour !== face.index ? records[ref.neighbour] : undefined;
          if (record.kind !== 'plane' || !neighbour || neighbour.kind === 'plane') {
            keep();
            continue;
          }
          const n = record.z;
          const t = div(vdot(vsub(record.origin, neighbour.origin), n), vdot(neighbour.z, n));
          const centre3 =
            neighbour.kind === 'sphere'
              ? vsub(neighbour.origin, vmul(n, vdot(vsub(neighbour.origin, record.origin), n)))
              : vadd(neighbour.origin, vmul(neighbour.z, t));
          const [cu0, cv0, , a0base, sweepBase] = curve.words as [number, number, number, number, number];
          const centre = uvOf(record, centre3, [cu0, cv0], label);
          const s0 = uvOf(record, p0, curve.start, label);
          const s1 = uvOf(record, p1, curve.end, label);
          const r = hypot(sub(s0[0], centre[0]), sub(s0[1], centre[1]));
          const a0 = wrap(atan2(sub(s0[1], centre[1]), sub(s0[0], centre[0])), a0base, label, r.v);
          const a1 = atan2(sub(s1[1], centre[1]), sub(s1[0], centre[0]));
          const sweep = wrap(sub(a1, a0), sweepBase, label, r.v);
          guard(`${label}: arc radius > 0`, sub(r, leastEdge), 'topology');
          radii.set(curve.index, r);
          lengths.set(r.r, r);
          // A full circle starts and ends on one vertex, so its sweep is ±2π by construction, within the table's
          // `|sweep| ≤ fround(2π)` (V10). A partial arc keeps its sign and stays within one turn (PA-2 § 6).
          if (Math.abs(sweepBase) < tau - 1e-9) {
            guard(
              `${label}: arc sweep keeps its sign`,
              sub(mul(sweep, Math.sign(sweepBase)), leastSweep),
              'topology',
              r.v,
            );
            guard(`${label}: arc sweep stays within a turn`, sub(tau, abs(sweep)), 'topology', r.v);
            keepDirection();
          }
          extents.push(s0, s1);
          const low = Math.min(a0base, a0base + sweepBase);
          const high = Math.max(a0base, a0base + sweepBase);
          const quarter = Math.PI / 2;
          for (let k = Math.ceil(low / quarter - 1e-12); k * quarter <= high + 1e-12; k += 1) {
            extents.push([
              add(centre[0], mul(r, Math.cos(k * quarter))),
              add(centre[1], mul(r, Math.sin(k * quarter))),
            ]);
          }
          const angleLow = sweep.v >= 0 ? a0 : add(a0, sweep);
          const angleHigh = sweep.v >= 0 ? add(a0, sweep) : a0;
          const inner = Math.ceil(low / quarter - 1e-12);
          const outer = Math.floor(high / quarter + 1e-12);
          // How far each end is past the last quarter point of the arc. One on it at the base must stay there; any other
          // stays before the next one too, whose extreme the box would lack.
          for (const past of [sub(inner * quarter, angleLow), sub(angleHigh, outer * quarter)]) {
            if (Math.abs(past.v) > 1e-9) {
              guard(`${label}: parameter-box extremes held`, quarterRoom(math, [past, quarter], r), 'topology', r.v);
            } else {
              coincidences.push({ value: past, detail: `${label}: arc end on a quarter point`, isLocal: true });
            }
          }
          put('curves', word + 1, [...centre, r, a0, sweep], (k) => k === 3);
          statistics.curvesLifted += 1;
        }
      }
      // Concentric arcs on different loops of one face keep their order.
      const arcs = face.loops.flatMap((loop, loopIndex) =>
        loop.flatMap((curve) => {
          const radius = radii.get(curve.index);
          return radius ? [{ curve, loopIndex, radius }] : [];
        }),
      );
      for (let i = 0; i < arcs.length; i += 1) {
        yield;
        for (let j = i + 1; j < arcs.length; j += 1) {
          const a = arcs[i]!;
          const b = arcs[j]!;
          if (a.loopIndex === b.loopIndex) {
            continue;
          }
          const [au, av, ar] = a.curve.words as [number, number, number];
          const [bu, bv, br] = b.curve.words as [number, number, number];
          if (Math.hypot(au - bu, av - bv) > 1e-7 || Math.abs(ar - br) < 1e-9) {
            continue;
          }
          guard(`${nameOf(face)}: concentric loops keep their order`, math.held(sub(a.radius, b.radius)), 'topology');
        }
      }
      if (complete.all && extents.length > 0) {
        const extreme = (axis: 0 | 1, pick: typeof min): Term => {
          let out = extents[0]![axis];
          for (const item of extents.slice(1)) {
            out = pick(out, item[axis]);
          }
          return out;
        };
        const words = [extreme(0, min), extreme(0, max), extreme(1, min), extreme(1, max)];
        put('faces', face.index * 16 + 7, words, (k) => (k < 2 ? periodicU : periodicV));
        const sizes = [sub(words[1]!, words[0]!), sub(words[3]!, words[2]!)] as const;
        for (const [at, size] of sizes.entries()) {
          // An angle may be off by 1e-6 whatever the box, which is more than its rounding.
          if (!(at === 0 ? periodicU : periodicV) && record.kind !== 'sphere') {
            const farthest = max(sub(0, words[2 * at]!), words[2 * at + 1]!);
            guard(`${nameOf(face)}: box not too small for where it is`, boxRoom(math, size, farthest), 'topology');
          }
        }
        // The table closes a loop within 1e-4 of the face's box, and its 32-bit angles leave the ends of an arc off by up
        // to 6e-7 of the radius, which grows without end as an arc gets flat.
        const room = min(sub(words[1]!, words[0]!), sub(words[3]!, words[2]!));
        const least = (values: ReadonlyMap<number, Term>): Term | undefined => {
          let out: Term | undefined;
          for (const value of values.values()) {
            out = out ? min(out, value) : value;
          }
          return out;
        };
        // The table's writer drops a trim that is under 1e-4 of the face's box both ways (V5): 0.01 mm on a face of 100.
        const shortest = `${nameOf(face)}: trims not too short for the table`;
        if (record.kind === 'plane') {
          const length = least(lengths);
          if (length) {
            guard(shortest, sub(length, mul(hypot(...sizes), leastTrim)), 'topology');
          }
        } else {
          for (const [at, own] of runs.entries()) {
            const run = least(own);
            if (run) {
              // An angle in `u`, and in `v` of a torus or a sphere.
              const isAngle = at === 0 || periodicV || record.kind === 'sphere';
              const radius = at === 0 ? record.major : record.minor;
              guard(
                shortest,
                sub(run, mul(sizes[at]!, leastTrim)),
                'topology',
                isAngle ? (radius ?? record.radius)?.v : undefined,
              );
            }
          }
        }
        for (const { radius } of arcs) {
          guard(`${nameOf(face)}: arc not too flat for the table`, sub(mul(room, 150), radius), 'topology');
        }
      }
    }
  }

  if (base.length === 0 || base.some(({ faces }) => faces.length === 0)) {
    // No table word says when a part that is empty at the base stops being so.
    marks.push({
      values: interpretation.reached,
      pointers: [],
      reason: 'no-guard',
      detail: 'a part with no face at the base',
    });
  }

  for (const offer of new Set([...candidates.values()].flat().map((surface) => surface.offer))) {
    if (offer && (!working.has(offer) || doubled.has(offer))) {
      // The kernel left the solid as it was, or made a hollow that crosses itself: no table word says from which shape
      // on it does not.
      marks.push({
        values: offer,
        pointers: [],
        reason: 'no-guard',
        detail: 'a shell or fillet that made no face, or one face twice',
      });
    }
  }

  // ---- finder-clause guards (candidates are the operand's surfaces that exist)
  const finderGuards = yield* input.interpreter.guardFinders({
    tape,
    input,
    resolve,
    finders: separation.finders,
    blended: interpretation.blended,
    exists: (surface) => !surface.offer || matched.has(surface),
    offset: creditShells(shelled),
  });
  for (const item of finderGuards.guards) {
    guard(item.name, item.value, 'topology');
  }
  marks.push(...finderGuards.marks);
  coincidences.push(...finderGuards.coincidences);

  yield;

  // ---- coincidences at the base: identities for every slot value, or `equality`
  const identities = new Map<number, { value: Term; detail: string }>();
  for (const { value, detail, isLocal } of coincidences) {
    if (tape.live(value) && !identical(value)) {
      marks.push({ values: [value], pointers: [], reason: 'equality', detail, isLocal });
    } else if (tape.live(value) && (tape.pieced(value) || isOffFar(value, 1e-11))) {
      identities.set(value.r, { value, detail });
    }
  }
  for (const { value, detail } of identities.values()) {
    // An identity through `max(r - t, 1)` holds on one piece only, and the generic points are near the base. So does
    // one that is a tiny number times a square far from it.
    guard(`${detail}: still holds`, sub(identityScale * 2e-7, mul(abs(value), identityScale)), 'topology');
  }
  yield;

  // ---- script guards
  const lower = createLowering(math, resolve, true);
  for (const [index, item] of (input.guards ?? []).entries()) {
    yield;
    const name = item.detail ?? `script guard ${String(index)}`;
    try {
      const held = lower(item.value);
      // The program computes the value bit for bit as the script did, or `lower` refuses it. A guard fails at zero (its
      // margin is 0, D30), and a build cannot fail its own tests: a value of zero at the base is a test that equality
      // keeps (`height > 0`, false at 0). With the least double added it is above zero exactly where it was zero or
      // more.
      guard(name, held.v === 0 ? add(held, Number.MIN_VALUE) : held, 'script');
    } catch (error) {
      if (!(error instanceof Unliftable)) {
        throw error;
      }
      // A guard over a value the lift cannot carry: the outcome it holds cannot be tested, so its parameters are
      // structural, never dropped (G2 ruling 9).
      const pointers = new Set<string>();
      pointersOf(item.value, input, pointers);
      marks.push({
        values: [],
        pointers: [...pointers],
        reason: error.reason === 'geometry-read' ? 'geometry-read' : 'rounding',
        detail: `${name}: ${error.message}`,
        level: 'structural',
      });
    }
  }

  // ---- 7. base-point check: every output against the kernel's 64-bit word
  yield;
  const kept: PendingOutput[] = [];
  const failed: PendingOutput[] = [];
  let maxWordError = 0;
  for (const output of outputs) {
    const shadow = input.shadows[output.part]![output.section][output.word]!;
    const error = output.angle ? angleDifference(output.value.v, shadow) : Math.abs(output.value.v - shadow);
    if (Number.isFinite(error) && error <= liftBaseTolerance) {
      kept.push(output);
      maxWordError = Math.max(maxWordError, error);
    } else {
      failed.push(output);
    }
  }

  yield;
  // ---- folded products: a live operand a `0 * x` dropped must stay finite wherever an output or guard reads it (I10)
  const hidden = yield* hiddenOf([...kept, ...guards].map((item) => item.value));
  yield;
  if (hidden.size > 0) {
    let sum = tape.k(0);
    for (const register of [...hidden].toSorted((a, b) => a - b)) {
      sum = tape.op('add', sum, { v: 0, r: register });
    }
    guard('folded products stay finite', tape.op('add', tape.k(1), tape.op('mul', tape.k(0), sum)), 'topology');
  }

  // ---- dependencies of every register on slots
  yield;
  const built = tape.builder.build();
  yield;
  statistics.instructionsBuilt = built.ops.length;
  const deps = yield* scalarSlotMaskSteps(built);
  const slotsOf = (values: readonly Term[]): Set<number> => {
    let mask = 0n;
    for (const value of values) {
      const from = deps[value.r] ?? 0n;
      mask = mask === from ? mask : mask | from;
    }
    const out = new Set<number>();
    for (let index = 0; index < input.slots.length; index += 1) {
      if ((mask >> BigInt(index)) & 1n) {
        out.add(index);
      }
    }
    return out;
  };

  // ---- notLifted: float words of the table that are no output, by reason
  yield;
  const written = [kept, failed].map((list) => Map.groupBy(list, ({ part, section }) => `${String(part)} ${section}`));
  const notLifted: Record<string, number> = {};
  for (const part of base) {
    for (const section of ['faces', 'surfaces', 'curves', 'trimPoles'] as const) {
      const [lifted, refused] = written.map(
        (groups) => new Set(groups.get(`${String(part.index)} ${section}`)?.map(({ word }) => word)),
      );
      for (const [word, element] of part.shadows[section].entries()) {
        if (word % 4096 === 0) {
          yield;
        }
        if (Number.isNaN(element) || (section === 'faces' && (word % 16 < 7 || word % 16 > 10)) || lifted!.has(word)) {
          continue;
        }
        const reason = refused!.has(word) ? 'check-failed' : 'no-rule';
        notLifted[reason] = (notLifted[reason] ?? 0) + 1;
      }
      yield;
    }
  }

  // ---- levels
  yield;
  const byPointer = (pointers: readonly string[]): number[] =>
    pointers.map((pointer) => slotIndex.get(pointer)).filter((index): index is number => index !== undefined);
  // A slot an operation reads is used at the base, whether the rules carried that operation or only marked it.
  const reachedSlots = slotsOf([...interpretation.reached, ...guards.map((item) => item.value)]);
  for (const mark of marks) {
    for (const index of byPointer(mark.pointers)) {
      reachedSlots.add(index);
    }
  }
  const demoted: Array<{
    pointer: string;
    reason: ScalarReason;
    detail?: string;
  }> = [];
  const reasons = new Map<
    number,
    { level: ScalarSlot['level']; reason: ScalarReason; detail?: string; isLocal: boolean }
  >();
  // `isLocal`: the surfaces are right at the base, and only how far, or where their edges go, is not known.
  // oxlint-disable-next-line max-params -- a reason in full, for every slot it is about.
  const demote = (
    slots: Iterable<number>,
    level: 'first-order' | 'structural',
    reason: ScalarReason,
    detail: string,
    isLocal = false,
  ): void => {
    for (const index of slots) {
      const current = reasons.get(index);
      const allLocal = isLocal && (current?.isLocal ?? true);
      // The first reason of the higher level stands, but one that leaves nothing right goes before one that does.
      const isStronger =
        !current ||
        (level === 'structural' && current.level === 'first-order') ||
        (level === current.level && current.isLocal && !isLocal);
      reasons.set(index, isStronger ? { level, reason, detail, isLocal: allLocal } : { ...current, isLocal: allLocal });
    }
  };
  for (const mark of marks) {
    yield;
    const level =
      mark.level ?? (mark.reason === 'equality' || mark.reason === 'geometry-read' ? 'structural' : 'first-order');
    demote([...slotsOf(mark.values), ...byPointer(mark.pointers)], level, mark.reason, mark.detail, mark.isLocal);
  }
  for (const isLocal of [false, true]) {
    const words = failed.filter(({ section }) => (section === 'surfaces') !== isLocal);
    demote(slotsOf(words.map(({ value }) => value)), 'first-order', 'check-failed', 'base-point check', isLocal);
  }
  const unlifted = notLifted['no-rule'] ?? 0;
  if (unlifted > 0) {
    // A float word of the table that is no output (a face with no rule, a kept trim, an unsolved vertex, a box not
    // recomputed): nothing guards its topology, and every slot that reaches the build may move it (D27).
    demote(
      reachedSlots,
      'first-order',
      'no-rule',
      notLiftedFaces.length > 0
        ? `${String(notLiftedFaces.length)} faces with no rule`
        : `${String(unlifted)} table words with no rule (${String(statistics.curvesKept)} kept trims, ${String(statistics.unsolved)} unsolved vertices)`,
      // Every face has its surface: what is missing is where their edges go.
      notLiftedFaces.length === 0,
    );
  }

  // ---- program: keep what outputs and guards read
  yield;
  const roots = [...kept.map((output) => output.value.r), ...guards.map((item) => item.value.r)];
  const optimized = yield* pruneScalarProgramSteps({ program: built, roots });
  const remap = (register: number): number => optimized.registers[register]!;
  const tooLarge = optimized.program.ops.length > scalarProgramLimits.instructions;
  if (tooLarge) {
    demote(reachedSlots, 'first-order', 'program-too-large', `${String(optimized.program.ops.length)} instructions`);
  }

  yield;
  const slots: ScalarSlot[] = input.slots.map((slot, index) => {
    if (slot.level === 'structural') {
      return slot;
    }
    const reason = reasons.get(index);
    let next: ScalarSlot;
    if (!reachedSlots.has(index)) {
      next = { ...slot, level: 'structural', reason: 'unused-at-base' };
    } else if (reason) {
      next = {
        ...slot,
        level: reason.level,
        reason: reason.isLocal ? 'at-base' : reason.reason,
        detail: reason.detail,
      };
    } else {
      next = { ...slot, level: 'exact', reason: 'lifted' };
      delete (next as { detail?: string }).detail;
    }
    if (next.level !== 'exact') {
      demoted.push({
        pointer: slot.pointer,
        reason: next.reason,
        ...(next.detail ? { detail: next.detail } : {}),
      });
    }
    return next;
  });

  yield;
  const programGuards: ScalarGuard[] = guards.map((item) => ({
    reg: remap(item.value.r),
    margin: item.margin,
    source: item.source,
    slots: [...slotsOf([item.value])],
    name: item.name,
  }));
  const programOutputs: LiftOutput[] = kept.map((output) => ({
    reg: remap(output.value.r),
    part: output.part,
    section: output.section,
    word: output.word,
    ...(output.angle ? { angle: true } : {}),
  }));
  // A slot and a constant are exact without a name.
  const names = remapScalarNames(tape.names(), optimized.registers).filter(
    (name) => name.name !== 'given' || optimized.program.ops[name.reg]! > scalarOpCode.slot,
  );
  const newtonVertices = statistics.newton;
  return {
    artifact: {
      capability: 'traced',
      structure: input.table.header.structure,
      slots,
      structural: input.structural ?? [],
      program: optimized.program,
      outputs: programOutputs,
      guards: programGuards,
      names,
      ...(newtonVertices > 0
        ? {
            solves: [
              {
                kind: 'gauss-newton',
                iterations: newtonIterations,
                vertices: newtonVertices,
                seed: 'base-vertex',
              },
            ],
          }
        : {}),
      checked: { base: { maxWordError, words: kept.length } },
      notLifted,
    },
    demoted,
    statistics,
  };
}
