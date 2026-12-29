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
export type Study = {
  readonly name: string;
  readonly of?: string;
  readonly kind: string;
  readonly material?: string;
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
  /** Air or water of this temperature passes, and takes away so many W/(m²·K). */
  film: (on: Place | undefined, degrees: number, takes: number): Held => ({
    how: 'film',
    on,
    amount: [degrees, takes],
  }),
  voltage: (on: Place | undefined, volts: number): Held => ({ how: 'voltage', on, amount: volts }),
  open: (on?: Place): Held => ({ how: 'open', on }),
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
export type Result = { readonly bend: Values; readonly stress: Values; readonly [name: string]: Values };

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
