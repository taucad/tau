/* oxlint-disable no-bitwise -- Instance flags are bit fields. */
/**
 * `@taucad/brep-table-core/rates`: how fast the volume, the mass and the balance point of a build change with each of
 * its parameters, from its parametric artifact alone: no kernel runs.
 *
 * The program gives the speed of every word of every face, and `flux.ts` what each word adds to the whole. A parameter
 * that no program follows to every face has no rate, and says why: it never reads as zero.
 */
import {
  createScalarEvaluator,
  failedScalarGuards,
  pullScalarRates,
  scalarRates,
  scalarReach,
} from '@taucad/scalar-core';
import type { ScalarGuard, ScalarReach, ScalarReason, ScalarSlot } from '@taucad/scalar-core';

import type { ParametricArtifact, TracedArtifact } from '#artifact.js';
import { instanceFlag, recordWords } from '#constants.js';
import { partFlux } from '#rates/flux.js';
import type { PartFlux } from '#rates/flux.js';
import type { Vector3 } from '#surface.js';

/**
 * How much the build changes for one unit of a parameter: mm³, grams and mm a unit.
 *
 * @public
 */
export type MassRate = Readonly<{
  volume: number;
  mass: number;
  /** How the balance point moves. */
  centre: Vector3;
}>;

/**
 * How far a parameter can go alone before the formulas stop holding: the last value tried that holds. `stop` names what
 * fails past it; without one the search ended at its limit. Measured at up to 32 positions on the way, not proved. The
 * rate itself may change on the way: ask again there. A parameter of reason `at-base` goes nowhere: `to` is its value,
 * for its rate holds there and nothing says how far.
 *
 * @public
 */
export type RateReach = Readonly<{ to: number; stop?: string }>;

/**
 * One side of a parameter's value: its rate and how far it holds, or why there is none.
 *
 * @public
 */
export type RateSide =
  | Readonly<{ kind: 'rate'; rate: MassRate; reach: RateReach }>
  | Readonly<{ kind: 'none'; reason: ScalarReason; detail?: string }>;

/**
 * What a parameter does to the build. `smooth`: one rate, which holds from `below` to `above`. `corner`: the value
 * stands where the rate changes or the formulas end, and each side answers for itself. `none`: no rate, with the
 * reason.
 *
 * @public
 */
export type ParameterRate = Readonly<{ pointer: string }> &
  (
    | Readonly<{ kind: 'smooth'; rate: MassRate; below: RateReach; above: RateReach }>
    | Readonly<{ kind: 'corner'; below: RateSide; above: RateSide }>
    | Readonly<{ kind: 'none'; reason: ScalarReason; detail?: string }>
  );

/**
 * The volume (mm³), mass (g) and balance point (mm) of a build. Parts that overlap count twice.
 *
 * @public
 */
export type Mass = Readonly<{ volume: number; mass: number; centre: Vector3 }>;

/**
 * The answer of `massRates`: one entry a parameter, in slot order and then the parameters without a slot. `mass` is
 * absent, and every parameter `none`, when the boundary could not be integrated.
 *
 * @public
 */
export type MassRates = Readonly<{ mass?: Mass; parameters: readonly ParameterRate[] }>;

/**
 * Options of `massRates`.
 *
 * @public
 */
export type MassRatesOptions = Readonly<{
  /** Parameter values by JSON pointer that differ from the artifact's own. The guards must hold there. */
  at?: Readonly<Record<string, number>>;
  /** The density of a part in g/mm³. Default 1, which makes the mass the volume. */
  density?: (part: number) => number;
  /** Where to stop looking for how far a parameter goes, by pointer. Default: four times its size to either side. */
  limits?: Readonly<Record<string, readonly [number, number]>>;
}>;

/**
 * The largest gap of a boundary that counts as closed. The words a program does not write are 32-bit, so a closed one
 * misses by about 1e-7, and one whose edges a table draws as splines by up to 2e-5.
 */
const closedGap = 5e-5;

/**
 * A side that ends this close to the value, as a share of it, has no rate. Kernels take points within 1e-7 mm for one,
 * so a face that ends flush with another still passes as inside it a hair further; a rate must not rest on that hair.
 */
const edgeShare = 1e-5;

/** A test of the script this close to its margin stands on it: the rest is rounding. */
const onMargin = 1e-12;

/** Whether a parameter has a rate where the artifact was made. */
const hasRate = ({ level, reason }: ScalarSlot): boolean =>
  level === 'exact' || level === 'pose' || reason === 'at-base';

/** Why a parameter of reason `at-base` goes nowhere. */
const unguarded = 'nothing says how far this holds';

type Instance = Readonly<{
  part: number;
  transform: Float64Array;
  /** The register of each component a program writes. */
  registers: ReadonlyMap<number, number>;
}>;

const floatsOf = (words: Float32Array): Float64Array => Float64Array.from(words);

/** The build's integrals at the evaluator's point, as weights of the program's registers. */
type Whole = Readonly<{
  mass: Mass;
  /** The weights of the volume, the mass and its three moments. */
  weights: readonly [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array];
}>;

/** Why a build cannot be integrated. */
type Refusal = Readonly<{ reason: ScalarReason; detail: string }>;

/** Integrate the build where the registers are, or say why it cannot be. */
// oxlint-disable-next-line complexity -- parts, then their places.
const integrate = (
  { table, outputs }: TracedArtifact,
  registers: Float64Array,
  density: (part: number) => number,
): Whole | Refusal => {
  const placed = new Map<number, Map<number, number>>();
  const written = table.header.parts.map(() => [] as Array<(typeof outputs)[number] & { section: string }>);
  for (const output of outputs) {
    if (output.instance === undefined) {
      written[output.part]!.push(output);
    } else {
      const components = placed.get(output.instance) ?? new Map<number, number>();
      components.set(output.component, output.reg);
      placed.set(output.instance, components);
    }
  }
  const words = table.words(-1, 'instances');
  const floats = table.floats(-1, 'instances');
  const instances: Instance[] = [];
  for (const index of table.header.instances.keys()) {
    const base = index * recordWords.instance;
    if ((words[base + 1]! & (instanceFlag.hidden | instanceFlag.operand)) !== 0) {
      continue;
    }
    const transform = floatsOf(floats.subarray(base + 4, base + 16));
    const own = placed.get(index) ?? new Map<number, number>();
    for (const [component, register] of own) {
      transform[component] = registers[register]!;
    }
    instances.push({ part: words[base]!, transform, registers: own });
  }

  const weights = Array.from({ length: 5 }, () => new Float64Array(registers.length)) as unknown as Whole['weights'];
  const [volumeWeights, massWeights, ...momentWeights] = weights;
  const fluxes = new Map<number, PartFlux>();
  let volume = 0;
  let mass = 0;
  const moment: [number, number, number] = [0, 0, 0];
  for (const { part, transform, registers: own } of instances) {
    let flux = fluxes.get(part);
    if (!flux) {
      const sections = {
        faces: floatsOf(table.floats(part, 'faces')),
        surfaces: floatsOf(table.floats(part, 'surfaces')),
        curves: floatsOf(table.floats(part, 'curves')),
        trimPoles: floatsOf(table.floats(part, 'trimPoles')),
      };
      for (const { section, word, reg } of written[part]!) {
        sections[section][word] = registers[reg]!;
      }
      const { name, bounds } = table.header.parts[part]!;
      flux = partFlux(
        {
          moves: written[part]!.some(({ section }) => section === 'surfaces'),
          faces: table.words(part, 'faces'),
          loops: table.words(part, 'loops'),
          curves: table.words(part, 'curves'),
          surfaces: table.words(part, 'surfaces'),
          faceWords: sections.faces,
          surfaceWords: sections.surfaces,
          curveWords: sections.curves,
          trimPoles: sections.trimPoles,
        },
        [(bounds[0] + bounds[3]) / 2, (bounds[1] + bounds[4]) / 2, (bounds[2] + bounds[5]) / 2],
      );
      if (!flux) {
        return { reason: 'no-rule', detail: `${name} has a free-form face` };
      }
      if (!(flux.gap <= closedGap)) {
        return {
          reason: 'check-failed',
          detail: `the boundary of ${name} is not closed: off by ${flux.gap.toExponential(1)}`,
        };
      }
      fluxes.set(part, flux);
    }
    const axis = (index: number): Vector3 => [transform[index]!, transform[index + 1]!, transform[index + 2]!];
    const [x, y, z, shift] = [axis(0), axis(3), axis(6), axis(9)];
    // 1 for a rigid place; a part shown larger holds more.
    const scale = Math.abs(
      x[0] * (y[1] * z[2] - y[2] * z[1]) + x[1] * (y[2] * z[0] - y[0] * z[2]) + x[2] * (y[0] * z[1] - y[1] * z[0]),
    );
    const heft = density(part) * scale;
    const [mx, my, mz] = flux.moment;
    volume += flux.volume * scale;
    mass += flux.volume * heft;
    for (const row of [0, 1, 2] as const) {
      moment[row] += heft * (x[row] * mx + y[row] * my + z[row] * mz + shift[row] * flux.volume);
    }
    for (const { section, word, reg } of written[part]!) {
      if (section === 'surfaces') {
        const through = flux.volumeWeights[word]!;
        const [wx, wy, wz] = flux.momentWeights.map((item) => item[word]!) as [number, number, number];
        volumeWeights[reg]! += through * scale;
        massWeights[reg]! += through * heft;
        for (const row of [0, 1, 2] as const) {
          momentWeights[row][reg]! += heft * (x[row] * wx + y[row] * wy + z[row] * wz + shift[row] * through);
        }
      }
    }
    // A program places parts rigidly, so moving one changes its moments and no volume.
    for (const [component, register] of own) {
      const row = (component % 3) as 0 | 1 | 2;
      momentWeights[row][register]! += heft * [mx, my, mz, flux.volume][Math.floor(component / 3)]!;
    }
  }
  if (!(mass > 0)) {
    return { reason: 'check-failed', detail: 'nothing in the build has a mass' };
  }
  return { mass: { volume, mass, centre: [moment[0] / mass, moment[1] / mass, moment[2] / mass] }, weights };
};

/** The five sums of one slot as a rate, or undefined when one of them has none. */
const rateOf = ({ mass }: Whole, sums: readonly number[], scale: number): MassRate | undefined => {
  const [volume, heft, ...moments] = sums.map((sum) => sum * scale) as [number, number, number, number, number];
  const centre = moments.map((moment, axis) => (moment - mass.centre[axis]! * heft) / mass.mass) as [
    number,
    number,
    number,
  ];
  return [volume, heft, ...centre].every((value) => Number.isFinite(value))
    ? { volume, mass: heft, centre }
    : undefined;
};

/** Rates this close, relative to the larger, are one. */
const isSameRate = (a: MassRate, b: MassRate): boolean => {
  const list = (rate: MassRate): number[] => [rate.volume, rate.mass, ...rate.centre];
  const [first, second] = [list(a), list(b)];
  const largest = Math.max(...[...first.slice(2), ...second.slice(2)].map((value) => Math.abs(value)));
  return first.every((value, index) => {
    const size = index < 2 ? Math.max(Math.abs(value), Math.abs(second[index]!)) : largest;
    return Math.abs(value - second[index]!) <= 1e-9 * size;
  });
};

const nameOfStop = (guards: readonly ScalarGuard[], stop: number): string =>
  stop === -1 ? 'a face has no place' : (guards[stop]!.name ?? `a ${guards[stop]!.source} guard`);

const noneOf = (pointer: string, reason: ScalarReason, detail?: string): ParameterRate => ({
  pointer,
  kind: 'none',
  reason,
  ...(detail === undefined ? {} : { detail }),
});

/**
 * How fast volume, mass and balance change with each parameter of a build.
 *
 * A parameter of level `exact` or `pose` has a rate: the program then writes every word that it moves. So has one of
 * reason `at-base`, where the artifact was made and nowhere else: the program then writes every surface that it moves,
 * and where the edges between them go changes no volume to first order. The rates are computed in ordinary numbers, from
 * the finished faces. The boundary of every part is first shown to close, to 5e-5, so a face that is missing or turned
 * the wrong way is refused and never becomes a wrong rate.
 *
 * @param artifact - The parametric artifact, from `readParametricArtifact`.
 * @param options - Where to ask, what the parts weigh and how far to look.
 * @returns The mass and one answer a parameter.
 * @public
 */
export function massRates(artifact: ParametricArtifact, options: MassRatesOptions = {}): MassRates {
  const { at = {}, density = () => 1, limits = {} } = options;
  const structural = artifact.structural.map(({ pointer, reason, detail }) => noneOf(pointer, reason, detail));
  const answer = (of: (slot: ScalarSlot, index: number) => ParameterRate, mass?: Mass): MassRates => ({
    ...(mass ? { mass } : {}),
    parameters: [
      ...artifact.slots.map((slot, index) =>
        hasRate(slot) ? of(slot, index) : noneOf(slot.pointer, slot.reason, slot.detail),
      ),
      ...structural,
    ],
  });
  if (artifact.capability !== 'traced') {
    return answer(({ pointer }) => noneOf(pointer, 'no-trace'));
  }
  const { program, guards, slots } = artifact;
  const start = slots.map(({ pointer, scale, base }) => (at[pointer] === undefined ? base : at[pointer] * scale));
  const evaluator = createScalarEvaluator({ program, slots: start });
  const { registers } = evaluator;
  const [failed] = failedScalarGuards(guards, registers);
  const fixed = slots.find(({ level, base }, index) => level !== 'exact' && level !== 'pose' && start[index] !== base);
  const isMoved = slots.some(({ base }, index) => start[index] !== base);
  if (isMoved && (failed !== undefined || fixed)) {
    const detail = fixed
      ? `the program does not follow ${fixed.pointer} to where it is asked about`
      : `the program does not hold there: ${nameOfStop(guards, failed!)}`;
    return answer(({ pointer }) => noneOf(pointer, 'no-guard', detail));
  }
  const whole = integrate(artifact, registers, density);
  if ('reason' in whole) {
    return answer(({ pointer }) => noneOf(pointer, whole.reason, whole.detail));
  }

  const pulled = whole.weights.map((weights) =>
    pullScalarRates(program, registers, Float64Array.from(weights), slots.length),
  );
  const read = artifact.outputs.map(({ reg }) => reg);
  /** The rate on one side alone. */
  const sideRate = (index: number, scale: number, side: 'up' | 'down'): MassRate | undefined => {
    const rates = scalarRates(program, registers, index, side);
    const sums = whole.weights.map((weights) => {
      let sum = 0;
      for (const [register, weight] of weights.entries()) {
        sum += weight === 0 ? 0 : weight * rates[register]!;
      }
      return sum;
    });
    return rateOf(whole, sums, scale);
  };
  /**
   * The test of the script that may come out another way just past the value, on one side. One that is clear of its
   * margin and has a rate stays clear (`stays_above` of `Rates.lean`); one on its margin has to rise from it
   * (`goes_above`). One try a hair further on refuses what ends within that hair.
   */
  const branchPast = (index: number, sign: 1 | -1): number | undefined => {
    const own = guards.flatMap(({ source, slots: read }, at) =>
      source === 'script' && read.includes(index) ? [at] : [],
    );
    if (own.length === 0) {
      return undefined;
    }
    const rates = scalarRates(program, registers, index, sign === 1 ? 'up' : 'down');
    const undecided = own.find((at) => {
      const { reg, margin } = guards[at]!;
      const rate = sign * rates[reg]!;
      const isClear = registers[reg]! - margin > onMargin;
      return !(rate > 0 || (isClear && Number.isFinite(rate)));
    });
    if (undecided !== undefined) {
      return undecided;
    }
    const slotsPast = Float64Array.from(start);
    const value = start[index]!;
    slotsPast[index] = value + sign * edgeShare * Math.max(1, Math.abs(value));
    evaluator.evaluate(slotsPast);
    const past = failedScalarGuards(guards, registers).find((at) => own.includes(at));
    evaluator.evaluate(Float64Array.from(start));
    return past;
  };
  return answer(({ pointer, scale, reason, detail }, index) => {
    const value = start[index]!;
    // Where the artifact was made its words are the kernel's own, whatever a guard of the shape says. A test of the
    // script still says on which side the script goes on to build something else.
    const isLocal = reason === 'at-base' || failed !== undefined;
    if (isLocal && isMoved) {
      return noneOf(pointer, reason, detail);
    }
    const span = 4 * Math.max(1, Math.abs(value));
    const [low, high] = limits[pointer]?.map((limit) => limit * scale) ?? [value - span, value + span];
    const reaches = isLocal
      ? undefined
      : ([Math.min(low!, value), Math.max(high!, value)].map((limit) =>
          scalarReach(evaluator, guards, { slot: index, limit, outputs: read }),
        ) as [ScalarReach, ScalarReach]);
    const reachOf = (reach: ScalarReach | undefined): RateReach =>
      reach
        ? { to: reach.to / scale, ...(reach.stop === undefined ? {} : { stop: nameOfStop(guards, reach.stop) }) }
        : { to: value / scale, stop: unguarded };
    const both = rateOf(
      whole,
      pulled.map((rates) => rates[index]!),
      scale,
    );
    const rates = both ? [both, both] : [sideRate(index, scale, 'down'), sideRate(index, scale, 'up')];
    const [below, above] = rates.map((rate, side): RateSide => {
      const reach = reaches?.[side];
      const isEdge = reach !== undefined && Math.abs(reach.to - value) <= edgeShare * Math.max(1, Math.abs(value));
      const stop = reach ? (isEdge ? reach.stop : undefined) : branchPast(index, side === 0 ? -1 : 1);
      if (stop !== undefined) {
        // The value stands on the edge of what the formulas hold for.
        return { kind: 'none', reason: 'equality', detail: nameOfStop(guards, stop) };
      }
      return rate
        ? { kind: 'rate', rate, reach: reachOf(reach) }
        : { kind: 'none', reason: 'unstable-structure', detail: 'the shape jumps here, or changes infinitely fast' };
    }) as [RateSide, RateSide];
    if (below.kind === 'none' && above.kind === 'none') {
      return noneOf(pointer, below.reason, below.detail);
    }
    return below.kind === 'rate' && above.kind === 'rate' && isSameRate(below.rate, above.rate)
      ? { pointer, kind: 'smooth', rate: below.rate, below: below.reach, above: above.reach }
      : { pointer, kind: 'corner', below, above };
  }, whole.mass);
}
