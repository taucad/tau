/**
 * What a study written in TypeScript imports from `rev0/study`. Every helper makes the same plain data as the JSON
 * (`core/src/study/json.rs`), and Rev0 checks that data, so nothing is checked twice here.
 *
 * Lengths are mm, forces N, torques N·mm, temperatures °C, heat W. Z is up.
 */

export type Point = readonly [x: number, y: number, z: number];
/** A face or the part that touches there by its name, an end of the part, or the surface round a point. */
export type Place =
  | string
  | { readonly side: 'bottom' | 'top' | 'left' | 'right' | 'front' | 'back' }
  | { readonly near: Point; readonly within: number };
/** `[0, 0, -300]`, or `{ down: 300 }`. */
export type Direction =
  | Point
  | {
      readonly right?: number;
      readonly left?: number;
      readonly back?: number;
      readonly front?: number;
      readonly up?: number;
      readonly down?: number;
    };
export type Amount = number | readonly number[];
export type Held = { readonly how: string; readonly on?: Place; readonly amount?: Amount };
export type Load = { readonly what: string; readonly on?: Place; readonly amount: Amount };
export type Limit = { readonly above?: number; readonly below?: number };
export type Law = ReadonlyArray<readonly number[]>;
export type Study = {
  readonly name: string;
  readonly of?: string;
  readonly kind: string;
  readonly material?: string;
  /** What the material does, in place of what the table says. See `flows` and `pulls`. */
  readonly law?: Law;
  readonly held?: readonly Held[];
  readonly loads?: Readonly<Record<string, Load>>;
  readonly mixes?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly expect?: Readonly<Record<string, Limit>>;
  readonly accuracy?: number;
  readonly grid?: number;
  readonly seconds?: number;
  readonly pictures?: readonly string[];
};

export const study = (given: Study): Study => given;

const isPoint = (given: Direction): given is Point => Array.isArray(given);
const towards = (given: Direction): Point => {
  if (isPoint(given)) {
    return given;
  }
  const { right = 0, left = 0, back = 0, front = 0, up = 0, down = 0, ...unknown } = given;
  const word = Object.keys(unknown).at(0);
  if (word !== undefined) {
    throw new Error(`There is no direction “${word}”. There are: right, left, back, front, up, down`);
  }
  return [right - left, back - front, up - down];
};

export const near = (point: Point, within: number): Place => ({ near: point, within });
export const top: Place = { side: 'top' };
export const bottom: Place = { side: 'bottom' };
export const left: Place = { side: 'left' };
export const right: Place = { side: 'right' };
export const front: Place = { side: 'front' };
export const back: Place = { side: 'back' };

/** Ways to hold a part. Without a place it is all of the surface that nothing else is said about. */
export const hold = {
  fixed: (on?: Place): Held => ({ how: 'fixed', on }),
  slides: (on?: Place): Held => ({ how: 'slides', on }),
  temperature: (on: Place | undefined, degrees: number): Held => ({ how: 'temperature', on, amount: degrees }),
  /** Is this warm at the start, inside too. It goes with `seconds`. */
  starts: (on: Place | undefined, degrees: number): Held => ({ how: 'starts', on, amount: degrees }),
  /** Gives off heat rays in a room of this temperature, as this share of a black surface: 0.9 for paint, 0.1 for bare metal. */
  radiates: (on: Place | undefined, degrees: number, share: number): Held => ({
    how: 'radiates',
    on,
    amount: [degrees, share],
  }),
  /** Air or water of this temperature passes, and takes away so many W/(m²·K). */
  film: (on: Place | undefined, degrees: number, takes: number): Held => ({
    how: 'film',
    on,
    amount: [degrees, takes],
  }),
  voltage: (on: Place | undefined, volts: number): Held => ({ how: 'voltage', on, amount: volts }),
  open: (on?: Place): Held => ({ how: 'open', on }),
  /** For an equation of your own. */
  value: (on: Place | undefined, value: number): Held => ({ how: 'value', on, amount: value }),
  /** It lies in water, for a study of `balance`. */
  floats: (): Held => ({ how: 'floats' }),
  /** The printer's bed holds it until it is so many mm high, for a study of `printing`. Without it both ends are worked out. */
  sticks: (high: number): Held => ({ how: 'sticks', amount: high }),
};

export const push = (on: Place, force: Direction): Load => ({ what: 'push', on, amount: towards(force) });
/** In MPa. 0.1 is 1 bar. */
export const pressure = (on: Place, amount: number): Load => ({ what: 'pressure', on, amount });
export const twist = (on: Place, torque: Point): Load => ({ what: 'twist', on, amount: torque });
/** In m/s², on all of the part. Without a number it is that of the earth. */
export const gravity = (pull?: Direction): Load => ({ what: 'gravity', amount: towards(pull ?? { down: 9.81 }) });
/** In turns a minute about x, y and z. */
export const spin = (turns: Point, on?: Place): Load => ({ what: 'spin', on, amount: turns });
export const warmth = (on: Place, watts: number): Load => ({ what: 'warmth', on, amount: watts });
export const current = (on: Place, amperes: number): Load => ({ what: 'current', on, amount: amperes });
export const stream = (speed: Direction, on?: Place): Load => ({ what: 'stream', on, amount: towards(speed) });

/** For an equation of your own. */
export const source = (on: Place, amount: number): Load => ({ what: 'source', on, amount });

/** What you look for, at one place: only how it changes from there. */
export type Change = { readonly rates: readonly number[] };
/** How fast it grows along x, y and z. */
export const grad = (of: Change): readonly number[] => of.rates;
/** How the part is stretched: xx, yy, zz, yz, zx, xy. The last three count both ways. */
export const strain = (of: Change): readonly number[] => of.rates;
export const dot = (a: readonly number[], b: readonly number[]): number =>
  a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0);

type Energy = (u: Change, v: Change) => number;
const law = (size: number, energy: Energy): Law => {
  const ways = Array.from({ length: size }, (_, index) => index);
  const along = (way: number): Change => ({ rates: ways.map((other) => (other === way ? 1 : 0)) });
  const rows = ways.map((row) => ways.map((column) => energy(along(column), along(row))));
  // The numbers above say everything about an energy that doubles when u or v does. This one is tried, in two places.
  for (const [a, b] of [
    [3, 5],
    [-2, 7],
  ] as const) {
    const u = ways.map((way) => ((way * a + 1) % 7) - 3);
    const v = ways.map((way) => ((way * b + 2) % 7) - 3);
    const wanted = dot(
      v,
      rows.map((row) => dot(row, u)),
    );
    const size = Math.max(...rows.flat().map((value) => Math.abs(value)));
    const found = energy({ rates: u }, { rates: v });
    if (!(Math.abs(found - wanted) <= 1e-9 * 100 * size)) {
      throw new Error('The energy has to double when u doubles, and when v does');
    }
  }
  return rows;
};
/**
 * A law for something that flows from high to low, such as heat, written as an energy:
 * `flows((u, v) => 0.2 * dot(grad(u), grad(v)))`. `u` is what you look for and `v` any small change of it.
 */
export const flows = (energy: Energy): Law => law(3, energy);
/** A law for something that is stretched, in MPa: `pulls((u, v) => …)` with `strain(u)` and `strain(v)`. */
export const pulls = (energy: Energy): Law => law(6, energy);

export const above = (value: number): Limit => ({ above: value });
export const below = (value: number): Limit => ({ below: value });
export const between = (low: number, high: number): Limit => ({ above: low, below: high });

/** What a result says at points of the surface. After a study over time these are the values at its end. */
export type Values = {
  /** Where the points are, before anything moved. */
  readonly at: readonly Point[];
  readonly values: readonly number[];
  /** How far each point moves. Empty when nothing does. */
  readonly x: readonly number[];
  readonly y: readonly number[];
  readonly z: readonly number[];
  /** Only the points of this place. */
  on(place: Place): Values;
};
/** A field by its name, such as `bend` or `stress`. */
export type Result = { readonly [name: string]: Values; readonly bend: Values; readonly stress: Values };

const each = (list: readonly number[], name: string, better: (a: number, b: number) => boolean): number => {
  let best = list.at(0);
  if (best === undefined) {
    throw new Error(`“${name}” needs at least one number`);
  }
  for (const value of list) {
    if (better(value, best)) {
      best = value;
    }
  }
  return best;
};
export const highest = (list: readonly number[]): number => each(list, 'highest', (a, b) => a > b);
export const lowest = (list: readonly number[]): number => each(list, 'lowest', (a, b) => a < b);
/** From the lowest to the highest. */
export const spread = (list: readonly number[]): number => highest(list) - lowest(list);

/** The measures of this script by name. For the app. */
export const measures = new Map<string, { unit: string; of: (result: Result) => number }>();

/**
 * A measure of your own: a number that is worked out from a result, and that a study can put a limit on by its name. The
 * unit is one that Rev0 knows, such as `mm`, `MPa` or `×`.
 */
export const measure = (name: string, unit: string, of: (result: Result) => number): void => {
  if (measures.has(name)) {
    throw new Error(`Two measures are called “${name}”`);
  }
  measures.set(name, { unit, of });
};
