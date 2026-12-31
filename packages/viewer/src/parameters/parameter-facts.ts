// What a parameter row says beyond its name and value: whether its description adds anything to the
// name, and the manifest's facts the Details line prints (Parameter Presentation Policy, rules 4 and 6).
import type { ParameterFieldProjection } from '@taucad/parameters';

/** Words that carry no fact of their own in a parameter's description. */
const fillerWords = new Set(['a', 'an', 'the', 'of', 'for', 'in', 'to', 'this', 'that', 'its', 'is', 'value']);

/**
 * The words of a text that carry meaning, lower-cased and singular.
 *
 * @param text - A name or a description.
 * @returns The words, without filler.
 */
const contentWords = (text: string): readonly string[] =>
  text
    .replaceAll(/([a-z\d])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '' && !fillerWords.has(word))
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));

/**
 * Whether a description only repeats its field's name, such as "Blade thickness." under "Blade Thickness".
 *
 * @param description - The field's description.
 * @param name - The field's shown name.
 * @returns `true` when every meaningful word of the description is already in the name.
 * @public
 * @example <caption>A description that adds nothing, and one that does.</caption>
 * ```typescript
 * import { descriptionRestatesName } from '@taucad/viewer/parameters/parameter-facts';
 *
 * descriptionRestatesName('Blade thickness.', 'Blade Thickness'); // true
 * descriptionRestatesName('Shaft bore diameter.', 'Bore'); // false
 * ```
 */
export const descriptionRestatesName = (description: string, name: string): boolean => {
  const named = new Set(contentWords(name));
  return contentWords(description).every((word) => named.has(word));
};

/**
 * One fact of a parameter's Details line.
 * @public
 */
export type ParameterFact = Readonly<{
  /** What the fact is about, as the name of its own row on a phone's parameter page: "Range", "Key". */
  topic: string;
  /** What the fact is, such as "Default"; absent when the value speaks for itself. */
  label?: string;
  value: string;
  /** The value as a row named by the topic states it, where the topic already says part of it: "mm, inferred". */
  ownRow?: string;
  /** The value is an identifier to copy into code or a chat, drawn in code type. */
  isCode?: boolean;
}>;

/** How a unit's origin reads in the Details line. */
const originLabels = {
  declared: 'Declared unit',
  project: 'Project unit',
  inferred: 'Inferred unit',
  derived: 'Derived unit',
} as const;

/**
 * A fact's number as its row writes it: every digit of an integer, twelve significant digits of any other declared
 * value (which hides floating-point noise), four for one that a unit conversion made inexact.
 *
 * @param native - The number as the manifest states it.
 * @param toDisplay - How to show a native number in the row's unit.
 * @param locale - The locale whose separators the row writes.
 * @returns The number's text.
 */
const formatNumber = (native: number, toDisplay: (value: number) => number, locale: string): string => {
  const shown = toDisplay(native);
  const write = (value: number): string => value.toLocaleString(locale, { maximumFractionDigits: 20 });
  if (Number.isInteger(shown)) {
    return write(shown);
  }
  const rounded = Number(shown.toPrecision(4));
  const isInexact = shown !== native && Math.abs(rounded - shown) > Number.EPSILON * Math.max(1, Math.abs(shown)) * 8;
  return write(isInexact ? rounded : Number(shown.toPrecision(12)));
};

/** One end of the admitted range, and whether the end itself is admitted. */
type Limit = Readonly<{ value: number; isExclusive: boolean }>;

/**
 * The limit that binds when a field states an inclusive and an exclusive one: the tighter, exclusive on a tie.
 *
 * @param inclusive - The inclusive limit, if stated.
 * @param exclusive - The exclusive limit, if stated.
 * @param tighter - Which of two values restricts more at this end.
 * @returns The effective limit, or nothing when neither is stated.
 */
const effectiveLimit = (
  inclusive: number | undefined,
  exclusive: number | undefined,
  tighter: (a: number, b: number) => boolean,
): Limit | undefined => {
  if (exclusive !== undefined && (inclusive === undefined || !tighter(inclusive, exclusive))) {
    return { value: exclusive, isExclusive: true };
  }
  return inclusive === undefined ? undefined : { value: inclusive, isExclusive: false };
};

const numberOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * A quantity kind in plain words: `http://qudt.org/vocab/quantitykind/PlaneAngle` and `plane-angle` are "Plane angle".
 *
 * @param kind - The kind as the manifest names it, a plain name or a vocabulary address.
 * @returns The kind's last name, spaced and in sentence case.
 */
const quantityKindName = (kind: string): string => {
  const words = (kind.split(/[/#]/u).at(-1) ?? kind)
    .replaceAll(/([a-z\d])([A-Z])/gu, '$1 $2')
    .replaceAll(/[-_]+/gu, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * The key a pointer names, as it is written in the model's code: `/blade/count` is `blade.count`.
 *
 * @param pointer - The field's JSON instance pointer.
 * @returns The dotted key.
 */
const pointerKey = (pointer: string): string =>
  pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    .join('.');

/**
 * The default as the row would show it.
 *
 * @param defaultValue - The field's default.
 * @param shown - How a number reads in the row's unit.
 * @returns One fact for a number, a text or a switch; none for a value with no one-line form.
 */
const defaultFacts = (defaultValue: unknown, shown: (value: number) => string): readonly ParameterFact[] => {
  if (typeof defaultValue === 'number') {
    return [{ topic: 'Default', label: 'Default', value: shown(defaultValue) }];
  }
  if (typeof defaultValue === 'boolean') {
    return [{ topic: 'Default', label: 'Default', value: defaultValue ? 'On' : 'Off' }];
  }
  return typeof defaultValue === 'string' ? [{ topic: 'Default', label: 'Default', value: defaultValue }] : [];
};

/**
 * The limits the manifest admits: both as a range, one alone by its name. A limit the field itself may not take reads
 * "above" or "below", so the line never offers a value the row refuses.
 *
 * @param projection - The field's projection.
 * @param plain - How a number reads in the row's unit, without the unit.
 * @param shown - How a number reads in the row's unit, with the unit.
 * @returns The range, the single limit, or nothing.
 */
const rangeFacts = (
  projection: ParameterFieldProjection,
  plain: (value: number) => string,
  shown: (value: number) => string,
): readonly ParameterFact[] => {
  const constraints = projection.constraints ?? {};
  const minimum = effectiveLimit(
    numberOf(constraints['minimum']),
    numberOf(constraints['exclusiveMinimum']),
    (a, b) => a > b,
  );
  const maximum = effectiveLimit(
    numberOf(constraints['maximum']),
    numberOf(constraints['exclusiveMaximum']),
    (a, b) => a < b,
  );
  if (minimum !== undefined && maximum !== undefined) {
    const from = `${minimum.isExclusive ? 'Above ' : ''}${plain(minimum.value)}`;
    return [{ topic: 'Range', value: `${from} to ${maximum.isExclusive ? 'below ' : ''}${shown(maximum.value)}` }];
  }
  if (minimum !== undefined) {
    const label = minimum.isExclusive ? 'Above' : 'Minimum';
    return [{ topic: label, label, value: shown(minimum.value) }];
  }
  if (maximum === undefined) {
    return [];
  }
  const label = maximum.isExclusive ? 'Below' : 'Maximum';
  return [{ topic: label, label, value: shown(maximum.value) }];
};

/**
 * The manifest's facts about one field, in reading order: default, admitted range, step, what it measures, where its
 * unit came from, and its key.
 *
 * @param input - The field's projection, its default, and how to show a native number and a native step in the row's
 *   unit and locale.
 * @returns The facts the field has; a bare field has its default and its key.
 * @public
 * @example <caption>A declared length with both limits.</caption>
 * ```typescript
 * import { parameterFacts } from '@taucad/viewer/parameters/parameter-facts';
 *
 * parameterFacts({
 *   projection: {
 *     status: 'unit-bearing',
 *     instancePointer: '/diameter',
 *     constraints: { minimum: 40, maximum: 120 },
 *     quantityKind: 'length',
 *     adornment: 'mm',
 *     unitOrigin: 'declared',
 *     guessed: false,
 *   },
 *   defaultValue: 80,
 * });
 * // Default 80 mm · 40 to 120 mm · Length · Declared unit · diameter
 * ```
 */
export const parameterFacts = ({
  projection,
  defaultValue,
  toDisplay = (value) => value,
  toDisplayStep = toDisplay,
  locale = 'en-US',
}: Readonly<{
  projection: ParameterFieldProjection;
  defaultValue: unknown;
  toDisplay?: (value: number) => number;
  /** How to show a native step: a difference, which a temperature converts without its offset. */
  toDisplayStep?: (value: number) => number;
  locale?: string;
}>): readonly ParameterFact[] => {
  const unit = projection.adornment === undefined ? '' : ` ${projection.adornment}`;
  const plain = (value: number): string => formatNumber(value, toDisplay, locale);
  const shown = (value: number): string => `${plain(value)}${unit}`;
  const step = numberOf(projection.constraints?.['multipleOf']) ?? projection.authoring?.step;
  const facts: ParameterFact[] = [
    /* The projection's own default is in the unit the row reads its value in, which a changed source unit moves. */
    ...defaultFacts(numberOf(projection.constraints?.['default']) ?? defaultValue, shown),
    ...rangeFacts(projection, plain, shown),
  ];
  if (step !== undefined) {
    facts.push({ topic: 'Step', label: 'Step', value: `${formatNumber(step, toDisplayStep, locale)}${unit}` });
  } else if (projection.representation === 'safe-integer') {
    facts.push({ topic: 'Value', value: 'Whole number' });
  }
  if (projection.quantityKind !== undefined) {
    facts.push({ topic: 'Measures', value: quantityKindName(projection.quantityKind) });
  }
  if (projection.unitOrigin !== undefined && projection.adornment !== undefined) {
    facts.push({
      topic: 'Unit',
      value: originLabels[projection.unitOrigin],
      ownRow: `${projection.adornment}, ${projection.unitOrigin}`,
    });
  }
  const key = pointerKey(projection.instancePointer);
  if (key !== '') {
    facts.push({ topic: 'Key', value: key, isCode: true });
  }
  return facts;
};
