/**
 * The unit of every parameter, solved from the trace of a build: each number the library was given is an expression
 * over the parameters, the library fixes the unit of what it is given, and only like things are added. That gives
 * linear equations over the powers of a length and of an angle, solved exactly by `@taucad/params/exponents`. No model
 * is run. A number of the source that is secretly a length makes an answer wrong, so an answer is a proposal, and the
 * bare numbers beside lengths are listed with it.
 *
 * @internal
 */
import type { ScalarNode, ScalarTraceReport } from '@taucad/scalar-core/tracer';
import { nodeOf } from '@taucad/scalar-core/tracer';
import { createExponents, fraction, plus, powerOfUnknown, settled } from '@taucad/params/exponents';
import type { Form, Fraction } from '@taucad/params/exponents';
import type { ReplicadTrace, SeamUse } from '#tracer/trace.js';

/** What an argument is measured in: a length, a plain number or an angle in degrees; by name for options. */
type ArgumentUnit = 'mm' | '1' | 'deg' | Readonly<Record<string, 'mm' | '1' | 'deg'>> | undefined;

const signatures = new Map<string, readonly ArgumentUnit[]>();
const sign = (names: string, ...units: readonly ArgumentUnit[]): void => {
  for (const name of names.split(' ')) {
    signatures.set(name, units);
  }
};
sign('Pen.hLine Pen.vLine Pen.hLineTo Pen.vLineTo Pen.lineTo Pen.movePointerTo Pen.tangentArcTo', 'mm');
sign('Pen.smoothSplineTo draw drawCircle drawPointsInterpolation makeBezierCurve makeSphere', 'mm');
sign('sketchCircle Shape.fillet Shape.chamfer Shape.shell Drawing.fillet Drawing.chamfer Drawing.offset', 'mm');
sign('Shape.translateX Shape.translateY Shape.translateZ Plane.translate Plane.translateTo', 'mm');
sign('Finder.containsPoint CompoundSketch.extrude Sketches.extrude', 'mm');
sign('Pen.line Pen.tangentArc Pen.hSagittaArc Pen.vSagittaArc Pen.threePointsArcTo drawEllipse', 'mm', 'mm');
sign('drawRectangle Drawing.translate Blueprints.translate Plane.setOrigin2d Finder.inBox makeBox', 'mm', 'mm');
sign('Finder.withinDistance', 'mm', 'mm');
sign('Pen.cubicBezierCurveTo Pen.quadraticBezierCurveTo makeThreePointArc', 'mm', 'mm', 'mm');
sign('drawRoundedRectangle Shape.translate makeBaseBox', 'mm', 'mm', 'mm');
sign('Pen.threePointsArc', 'mm', 'mm', 'mm', 'mm');
sign('Pen.polarLine', 'mm', 'deg');
sign('Pen.bulgeArcTo', 'mm', '1');
sign('Drawing.sketchOnPlane Finder.inPlane makePlane makeOffset', undefined, 'mm');
sign('Drawing.scale Shape.scale', '1');
sign('Drawing.rotate', 'deg', 'mm');
sign('Shape.rotate', 'deg', 'mm', '1');
sign('makeCylinder', 'mm', 'mm', 'mm', '1');
sign('drawPolysides polysideInnerRadius', 'mm', '1', 'mm');
sign('sketchRectangle', 'mm', 'mm', { origin: 'mm' });
sign('sketchRoundedRectangle', 'mm', 'mm', 'mm', { origin: 'mm' });
sign('drawText', undefined, { fontSize: 'mm', startX: 'mm', startY: 'mm' });
sign('Sketch.extrude', 'mm', { twistAngle: 'deg', endFactor: '1', extrusionDirection: '1', origin: 'mm' });

/**
 * The powers of one number. An angle has two, because a number in degrees and one in radians are both angles: `turn`
 * says that it is one and `degrees` that it is written in degrees.
 */
type Powers = Readonly<{ length: Form; turn: Form; degrees: Form }>;
const bases = ['length', 'turn', 'degrees'] as const;

const each = (make: (base: (typeof bases)[number]) => Form): Powers => ({
  length: make('length'),
  turn: make('turn'),
  degrees: make('degrees'),
});
const plain = each(() => settled(0));
const known: Readonly<Record<'mm' | '1' | 'deg' | 'radians', Powers>> = {
  mm: { ...plain, length: settled(1) },
  '1': plain,
  deg: { ...plain, turn: settled(1), degrees: settled(1) },
  radians: { ...plain, turn: settled(1) },
};
const combined = (a: Powers, factor: Fraction | number, b: Powers): Powers =>
  each((base) => plus(a[base], factor, b[base]));

/** The simplest fraction a power was written as, such as 1/3 for 0.3333333333333333. */
const powerWritten = (power: number): Fraction | undefined => {
  for (let bottom = 1; bottom <= 12; bottom++) {
    const top = Math.round(power * bottom);
    if (Math.abs(top / bottom - power) < 1e-12) {
      return fraction(top, bottom);
    }
  }
  return undefined;
};

const isMultiple = (value: number, unit: number): boolean =>
  value !== 0 && Math.abs(Math.round(value / unit) - value / unit) < 1e-9;
/** How a factor turns degrees into radians (1) or back (-1). */
const turnOf = (factor: number): number =>
  Math.abs(factor) < 0.2 && isMultiple(factor, Math.PI / 180)
    ? 1
    : isMultiple(factor, 18 / Math.PI) && !Number.isInteger(factor)
      ? -1
      : 0;

/** A number beside a length that says no unit. @internal */
export type BareNumber = Readonly<{
  value: number;
  /** `add`, `sub`, `min`, `max`, `mod` or `hypot`. */
  op: string;
  /** Parameters of what stands beside it. */
  pointers: readonly string[];
}>;

/** What the trace says about units. @internal */
export type TraceUnits = Readonly<{
  /** By parameter: the unit that fits everything the build did with it. Without an entry it stays open. */
  units: ReadonlyMap<string, 'mm' | 'mm2' | 'mm3' | 'deg' | '1'>;
  bare: readonly BareNumber[];
}>;

/** Every node behind some values, operands first. */
const nodesBehind = (roots: readonly ScalarNode[]): ScalarNode[] => {
  const seen = new Set<ScalarNode>(roots);
  for (const node of seen) {
    for (const operand of node.operands) {
      if (typeof operand !== 'number') {
        seen.add(operand);
      }
    }
  }
  return [...seen].toSorted((a, b) => a.id - b.id);
};

/**
 * Solve the units of a trace.
 * @param trace - An answered trace.
 * @param given - Numbers the script gave a unit itself, such as 42 for `mm(42)`: what they measure stays open.
 * @returns The units and the bare numbers beside lengths.
 * @internal
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- one case per traced operation.
export const unitsOfTrace = (
  trace: Readonly<{ report: ScalarTraceReport; uses: readonly SeamUse[] }>,
  given: ReadonlySet<number> = new Set(),
): TraceUnits => {
  const { report, uses } = trace;
  const pointersOf = (node: ScalarNode): string[] =>
    [...node.parameters].map((index) => report.parameters[index]!.pointer).toSorted();
  let unknowns = report.parameters.length;
  const open = (): Powers => {
    unknowns += 3;
    return {
      length: powerOfUnknown(unknowns),
      turn: powerOfUnknown(unknowns + 1),
      degrees: powerOfUnknown(unknowns + 2),
    };
  };
  const numberOf = (value: number, isFactor: boolean): Powers => {
    if (given.has(value)) {
      return open();
    }
    // A multiple of a half turn is an angle, or the pi of a circle's length: what it meets decides.
    return isFactor && isMultiple(value, Math.PI / 12) ? { ...plain, turn: open().turn } : plain;
  };
  const powers = new Map<ScalarNode, Powers>();
  /** What a number is a plain multiple of: `x * Math.PI / 180` is x times one number, in two steps. */
  const multiples = new Map<ScalarNode, Readonly<{ of: ScalarNode; factor: number }>>();
  const systems = { length: createExponents(), turn: createExponents(), degrees: createExponents() };
  const equal = (a: Powers, b: Powers): void => {
    const difference = combined(a, -1, b);
    for (const base of bases) {
      // An equation that cannot hold beside the others is left out: the number then has two uses, and the first counts.
      systems[base].take(difference[base]);
    }
  };

  const roots = [
    ...uses.flatMap(({ value }) => scalarsIn(value)),
    ...report.guards.flatMap(({ value }) => (typeof value === 'number' ? [] : [value])),
  ];
  const beside: Array<{ value: number; node: ScalarNode; other: Powers }> = [];
  const tests = new Set(report.guards.map(({ value }) => value));
  for (const node of nodesBehind(roots)) {
    const [first, second] = node.operands;
    const of = (operand: ScalarNode | number | undefined, isFactor = false): Powers =>
      typeof operand === 'object' ? powers.get(operand)! : numberOf(operand ?? 0, isFactor);
    let own = plain;
    switch (node.op) {
      case 'parameter': {
        const index = Number(node.label);
        own = { length: powerOfUnknown(index), turn: powerOfUnknown(index), degrees: powerOfUnknown(index) };
        break;
      }
      case 'read': {
        own = known.mm;
        break;
      }
      case 'add':
      case 'sub':
      case 'min':
      case 'max':
      case 'mod':
      case 'hypot':
      case 'atan2': {
        const traced = node.operands.filter((operand) => typeof operand === 'object');
        own = of(traced[0]);
        for (const other of traced.slice(1)) {
          equal(own, of(other));
        }
        const isAsked = !tests.has(node) && node.op !== 'atan2';
        for (const value of isAsked ? node.operands : []) {
          if (typeof value === 'number' && value !== 0 && Number.isFinite(value)) {
            beside.push({ value, node, other: own });
          }
        }
        own = node.op === 'atan2' ? known.radians : own;
        break;
      }
      case 'neg':
      case 'abs': {
        own = of(first);
        break;
      }
      case 'mul':
      case 'div': {
        const factor = node.op === 'mul' ? 1 : -1;
        own = combined(of(first, true), factor, of(second, true));
        const number = node.op === 'mul' && typeof first === 'number' ? first : second;
        const traced = typeof first === 'object' ? first : second;
        if (typeof number === 'number' && typeof traced === 'object' && (factor === 1 || traced === first)) {
          const before = multiples.get(traced) ?? { of: traced, factor: 1 };
          const multiple = { of: before.of, factor: factor === 1 ? before.factor * number : before.factor / number };
          multiples.set(node, multiple);
          const turn = turnOf(multiple.factor);
          if (turn !== 0) {
            const angle = of(multiple.of);
            own = { ...angle, degrees: plus(angle.degrees, -turn, settled(1)) };
          }
        }
        break;
      }
      case 'sqrt':
      case 'cbrt':
      case 'pow': {
        const power = { sqrt: 0.5, cbrt: 1 / 3, pow: second }[node.op];
        const written = typeof power === 'number' ? powerWritten(power) : undefined;
        own = written && typeof first === 'object' ? combined(plain, written, of(first)) : open();
        break;
      }
      case 'sin':
      case 'cos':
      case 'tan': {
        equal(of(first), known.radians);
        break;
      }
      case 'asin':
      case 'acos':
      case 'atan': {
        equal(of(first), plain);
        own = known.radians;
        break;
      }
      default: {
        // An exponent or a logarithm is of a plain number.
        for (const operand of node.operands) {
          equal(of(operand), plain);
        }
      }
    }
    powers.set(node, own);
  }

  const bind = (value: unknown, unit: ArgumentUnit): void => {
    const node = nodeOf(value);
    if (node && typeof unit === 'string') {
      equal(powers.get(node)!, known[unit]);
    }
    for (const [key, item] of node ? [] : itemsOf(value)) {
      bind(item, typeof unit === 'object' ? unit[key] : unit);
    }
  };
  for (const { site, value } of uses) {
    bind(value, signatures.get(site.op)?.[site.index]);
  }

  const settledPower = (of: Powers): ReadonlyArray<number | undefined> =>
    bases.map((base) => {
      const power = systems[base].powerOf(of[base]);
      return power && Number(power.top) / Number(power.bottom);
    });
  const units = new Map<string, 'mm' | 'mm2' | 'mm3' | 'deg' | '1'>();
  for (const [index, { pointer, kind }] of report.parameters.entries()) {
    const form = powerOfUnknown(index);
    const name = unitNames.get(settledPower({ length: form, turn: form, degrees: form }).join(' '));
    if (kind === 'number' && name) {
      units.set(pointer, name);
    }
  }
  const bare = new Map<string, BareNumber>();
  for (const { value, node, other } of beside) {
    const pointers = pointersOf(node);
    if (pointers.length > 0 && !given.has(value) && settledPower(other).join(' ') === '1 0 0') {
      bare.set(`${node.op} ${value} ${pointers.join(' ')}`, { value, op: node.op, pointers });
    }
  }
  return { units, bare: [...bare.values()] };
};

const unitNames = new Map<string, 'mm' | 'mm2' | 'mm3' | 'deg' | '1'>([
  ['1 0 0', 'mm'],
  ['2 0 0', 'mm2'],
  ['3 0 0', 'mm3'],
  ['0 1 1', 'deg'],
  ['0 0 0', '1'],
]);

/** What an array or a plain object of options holds, by index or name; nothing for an object of the library. */
const itemsOf = (value: unknown): ReadonlyArray<readonly [string, unknown]> => {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return Array.isArray(value) || prototype === Object.prototype || prototype === null ? Object.entries(value) : [];
};

/** The traced numbers inside an argument. */
const scalarsIn = (value: unknown): ScalarNode[] => {
  const node = nodeOf(value);
  return node ? [node] : itemsOf(value).flatMap(([, item]) => scalarsIn(item));
};

/** Whether a trace was answered, and so says what `unitsOfTrace` reads. @internal */
export const isAnswered = (
  trace: ReplicadTrace,
): trace is ReplicadTrace & Required<Pick<ReplicadTrace, 'report' | 'uses'>> =>
  trace.report !== undefined && trace.uses !== undefined;
