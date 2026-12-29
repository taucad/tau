/** Lowest and highest value, in the same unit. `[1, Infinity]` when only one end matters. @public */
export type Range = readonly [lowest: number, highest: number];

/** What a number may say besides its value and range. @public */
export type More = {
  /** How far one step of the slider goes, in the same unit. Without it the app picks one. */
  readonly step?: number;
  /** What this parameter is meant to change. Leave it out: Tau finds that out by itself. */
  readonly changes?: 'count' | 'shape' | 'position' | 'look';
};

/** A number with its unit. It gives back a plain number in the model's own unit. @public */
export type Quantity = (value: number, range?: Range, more?: More) => number;

const quantity =
  (size: number): Quantity =>
  (value) =>
    value * size;

/** A length in millimetres: `mm(100, [80, 160], { step: 1 })` is 100. @public */
export const mm: Quantity = quantity(1);
/** A length in centimetres: `cm(2)` is 20. @public */
export const cm: Quantity = quantity(10);
/** A length in inches: `inch(2)` is 50.8. @public */
export const inch: Quantity = quantity(25.4);
/** An angle in degrees. @public */
export const deg: Quantity = quantity(1);
/** A whole number of things. @public */
export const count: Quantity = quantity(1);
/** A part of a whole, from 0 to 1, shown in percent: `share(0.4)` is 0.4 and reads 40 %. @public */
export const share: Quantity = quantity(1);
/** A mass in grams. @public */
export const grams: Quantity = quantity(1);
/** A mass in kilograms: `kg(1.2)` is 1200. @public */
export const kg: Quantity = quantity(1000);
/** A volume in millilitres: `ml(1)` is 1000 mm³. @public */
export const ml: Quantity = quantity(1000);
/** A volume in litres: `litres(1)` is 1,000,000 mm³. @public */
export const litres: Quantity = quantity(1_000_000);
/** A time in seconds. @public */
export const seconds: Quantity = quantity(1);
/** A force in newtons. @public */
export const newtons: Quantity = quantity(1);
/** A pressure or stress in megapascals. @public */
// eslint-disable-next-line @typescript-eslint/naming-convention -- the unit's own spelling
export const MPa: Quantity = quantity(1);
/** A temperature in degrees Celsius. @public */
export const celsius: Quantity = quantity(1);

/**
 * One of a few: `oneOf('matte', ['matte', 'gloss'])`, or `oneOf(6, [4, 5, 6, 8], 'mm')`. Give the choices names where
 * the words of the model are not enough: `oneOf('all', { all: 'Whole engine', head: 'Cylinder head' })`.
 *
 * @param value - The choice to start with.
 * @param _choices - All choices, or each with the name a person sees.
 * @param _unit - The unit of the numbers, when they have one.
 * @returns The choice to start with.
 * @public
 */
export const oneOf = <const Choice extends string | number>(
  value: NoInfer<Choice>,
  _choices: readonly Choice[] | Readonly<Record<Choice, string>>,
  _unit?: 'mm' | 'deg' | 'grams',
): Choice => value;

/** What Tau measures on the finished model. @public */
export type Made = {
  /** Mass in g, from the materials of the parts. */
  readonly mass: number;
  /** Volume of the material in mm³. */
  readonly volume: number;
  /** Volume of what fits inside, in mm³. */
  readonly capacity: number;
  /** Surface in mm². */
  readonly area: number;
  /** Outer size in mm. */
  readonly size: { readonly x: number; readonly y: number; readonly z: number };
  /** The same for one part of the model. */
  part(name: string): Made;
};

/**
 * A target: `mass: solve(p.wall, made.mass, grams(200, [100, 500]))` asks for the wall with which the model weighs
 * 200 g.
 *
 * @param _free - The one parameter that may change to reach it.
 * @param measured - What is measured.
 * @param _wanted - How much is wanted, with its unit and range.
 * @returns What is measured.
 * @public
 */
export const solve = (_free: number, measured: number, _wanted: number): number => measured;
