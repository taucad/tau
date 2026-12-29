import type { Dimension } from '#facts.js';

/** The names an author may write for a unit, in every language. @public */
export type UnitName =
  | 'mm'
  | 'cm'
  | 'm'
  | 'inch'
  | 'deg'
  | 'count'
  | 'share'
  | 'percent'
  | 'grams'
  | 'kg'
  | 'mm2'
  | 'mm3'
  | 'ml'
  | 'litres'
  | 'seconds'
  | 'newtons'
  | 'MPa'
  | 'celsius';

/** What Tau knows about one unit. @public */
export type UnitFacts = {
  /** Its UCUM code, as the document writes it. */
  readonly ucum: string;
  /** Its QUDT quantity kind. */
  readonly kind?: string;
  readonly dimension: Dimension;
  /** How many of the model's own unit one of these is. */
  readonly size: number;
  /** How it is written after a number. */
  readonly sign: string;
  /** The UCUM code a person sees, when it is not `ucum`. */
  readonly shown?: string;
  readonly isWhole?: boolean;
  /** A point on a scale, such as a temperature, and not a difference. */
  readonly isPoint?: boolean;
};

const length: Dimension = [1, 0, 0, 0, 0, 0];
const area: Dimension = [2, 0, 0, 0, 0, 0];
const volume: Dimension = [3, 0, 0, 0, 0, 0];
const mass: Dimension = [0, 1, 0, 0, 0, 0];
const plain: Dimension = [0, 0, 0, 0, 0, 0];

/** The one table of units. Inside a model lengths are mm, angles °, masses g and volumes mm³. @public */
export const units: Readonly<Record<UnitName, UnitFacts>> = {
  mm: { ucum: 'mm', kind: 'Length', dimension: length, size: 1, sign: ' mm' },
  cm: { ucum: 'cm', kind: 'Length', dimension: length, size: 10, sign: ' cm' },
  m: { ucum: 'm', kind: 'Length', dimension: length, size: 1000, sign: ' m' },
  inch: { ucum: '[in_i]', kind: 'Length', dimension: length, size: 25.4, sign: ' in' },
  deg: { ucum: 'deg', kind: 'PlaneAngle', dimension: [0, 0, 0, 1, 0, 0], size: 1, sign: '°' },
  count: { ucum: '1', dimension: plain, size: 1, sign: '', isWhole: true },
  share: { ucum: '1', kind: 'DimensionlessRatio', dimension: plain, size: 1, sign: '', shown: '%' },
  percent: { ucum: '%', kind: 'DimensionlessRatio', dimension: plain, size: 0.01, sign: ' %' },
  grams: { ucum: 'g', kind: 'Mass', dimension: mass, size: 1, sign: ' g' },
  kg: { ucum: 'kg', kind: 'Mass', dimension: mass, size: 1000, sign: ' kg' },
  mm2: { ucum: 'mm2', kind: 'Area', dimension: area, size: 1, sign: ' mm²' },
  mm3: { ucum: 'mm3', kind: 'Volume', dimension: volume, size: 1, sign: ' mm³' },
  ml: { ucum: 'mL', kind: 'Volume', dimension: volume, size: 1000, sign: ' ml' },
  litres: { ucum: 'L', kind: 'Volume', dimension: volume, size: 1_000_000, sign: ' l' },
  seconds: { ucum: 's', kind: 'Time', dimension: [0, 0, 1, 0, 0, 0], size: 1, sign: ' s' },
  newtons: { ucum: 'N', kind: 'Force', dimension: [0, 0, 0, 0, 1, 0], size: 1, sign: ' N' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the unit is written so
  MPa: { ucum: 'MPa', kind: 'Pressure', dimension: [-2, 0, 0, 0, 1, 0], size: 1, sign: ' MPa' },
  celsius: { ucum: 'Cel', kind: 'Temperature', dimension: [0, 0, 0, 0, 0, 1], size: 1, sign: ' °C', isPoint: true },
};

const unitNames = Object.keys(units) as UnitName[];
/** Whether a word is the name of a unit. @public */
export const isUnitName = (word: string): word is UnitName => Object.hasOwn(units, word);

// How people and models write units in prose and by habit.
const alsoWritten = new Map<string, UnitName>([
  ...(['millimeters', 'millimetres', 'millimeter', 'millimetre'] as const).map((word) => [word, 'mm'] as const),
  ...(['centimeters', 'centimetres', 'centimeter', 'centimetre'] as const).map((word) => [word, 'cm'] as const),
  ...(['meters', 'metres'] as const).map((word) => [word, 'm'] as const),
  ...(['in', 'inches', '"'] as const).map((word) => [word, 'inch'] as const),
  ...(['degrees', 'degree', '°'] as const).map((word) => [word, 'deg'] as const),
  ...(['g', 'gram'] as const).map((word) => [word, 'grams'] as const),
  ['kilograms', 'kg'],
  ['%', 'percent'],
  ['mm²', 'mm2'],
  ['mm³', 'mm3'],
  ...(['mL', 'milliliters', 'millilitres'] as const).map((word) => [word, 'ml'] as const),
  ...(['l', 'L', 'liters', 'litre', 'liter'] as const).map((word) => [word, 'litres'] as const),
  ['s', 'seconds'],
  ...(['N', 'newton'] as const).map((word) => [word, 'newtons'] as const),
  ['°C', 'celsius'],
]);

/** The unit a word stands for, in any of the ways people write it. @public */
export const unitOf = (word: string): UnitName | undefined => (isUnitName(word) ? word : alsoWritten.get(word));

const apart = (a: string, b: string): number => {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let index = 1; index <= b.length; index++) {
      const next = Math.min(row[index]! + 1, row[index - 1]! + 1, diagonal + (a[i - 1] === b[index - 1] ? 0 : 1));
      diagonal = row[index]!;
      row[index] = next;
    }
  }
  return row[b.length]!;
};

/** The nearest known name, or nothing when none is near. @public */
export const nearest = (word: string, known: readonly string[]): string | undefined => {
  let best: { readonly name: string; readonly distance: number } | undefined;
  for (const name of known) {
    const distance = apart(word.toLowerCase(), name.toLowerCase());
    if (!best || distance < best.distance) {
      best = { name, distance };
    }
  }
  return best && best.distance <= Math.max(1, Math.floor(word.length / 3)) ? best.name : undefined;
};

// Units Tau does not have, and what one of them is in one it has. The number has to change with the word.
type Elsewhere = { readonly unit: UnitName; readonly size?: number };
const elsewhere = new Map<string, Elsewhere>();
for (const [names, unit, size] of [
  [['lb', 'lbs', 'pound', 'pounds'], 'kg', 0.45359237],
  [['oz', 'ounce', 'ounces'], 'grams', 28.349523125],
  [['ft', 'foot', 'feet'], 'inch', 12],
  [['rad', 'radian', 'radians'], 'deg', 180 / Math.PI],
  [['um', 'µm', 'microns'], 'mm', 0.001],
  [['kelvin'], 'celsius', undefined],
  // Asked for only where these two cannot be written: a TypeScript model has no `m` and no `percent`.
  [['m'], 'mm', 1000],
  [['percent'], 'share', 0.01],
] as const) {
  for (const name of names) {
    elsewhere.set(name, { unit, ...(size !== undefined && { size }) });
  }
}

/**
 * What to say about a word that is not a unit.
 * @param word - The word.
 * @param given - The number beside it.
 * @param write - Spells a value in the language at hand.
 * @returns One or two sentences.
 * @public
 */
export const noUnit = (
  word: string,
  given: unknown,
  write: (value: number | string, unit: UnitName) => string,
): string => {
  const other = elsewhere.get(word.toLowerCase());
  if (other) {
    const { unit, size } = other;
    return size !== undefined && typeof given === 'number'
      ? `There is no unit “${word}”. ${given} ${word} is ${write(Number((given * size).toPrecision(4)), unit)}`
      : `There is no unit “${word}”. Work it out in ${unit}`;
  }
  const near = unitOf(word) ?? nearest(word, [...unitNames, ...alsoWritten.keys()]);
  const unit = near === undefined ? undefined : unitOf(near);
  if (unit) {
    return `There is no unit “${word}”. Write ${write(typeof given === 'number' ? given : '…', unit)}`;
  }
  return `There is no unit “${word}”. There are: ${unitNames.filter((name) => !['m', 'mm2', 'mm3', 'percent'].includes(name)).join(', ')}`;
};

/** Whether a word in brackets looks like a unit at all. @public */
export const isLikeUnit = (word: string): boolean =>
  /^\S{1,12}$/u.test(word) &&
  (elsewhere.has(word.toLowerCase()) ||
    nearest(
      word,
      [...unitNames, ...alsoWritten.keys()].filter((name) => name.length > 1),
    ) !== undefined);

/** The model's own unit for a dimension. @public */
export const unitFor = (dimension: Dimension): UnitName | undefined =>
  unitNames.find((name) => units[name].dimension.every((power, index) => power === dimension[index]));

const bases = ['mm', 'g', 's', '°', 'N', '°C'];
/** A dimension in words, for a message. @public */
export const saying = (dimension: Dimension): string => {
  const name = unitFor(dimension);
  if (name) {
    return name === 'count' ? 'a plain number' : units[name].sign.trim();
  }
  return dimension
    .flatMap((power, index) => (power === 0 ? [] : [`${bases[index]}${power === 1 ? '' : `^${power}`}`]))
    .join('·');
};

/** A number with its unit, for a person. @public */
export const show = (value: number, unit?: UnitName, noun?: string): string => {
  if (unit === 'share') {
    return `${Number((value * 100).toPrecision(6))} %`;
  }
  return `${Number(value.toPrecision(6))}${unit === 'count' && noun ? ` ${noun}` : unit ? units[unit].sign : ''}`;
};
