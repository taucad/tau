import type { JSONSchema7 } from '@taucad/runtime/types';

import type { UsdValue } from '#usda-layer.js';

/** A value that both a model's parameter and a USD attribute can hold. */
export type PlainValue = number | boolean | string | readonly number[];

/** One value that a model takes. */
export type PartParameter = Readonly<{
  /** Where it stands in the model's own parameters. */
  path: readonly string[];
  schema: JSONSchema7;
  initial: PlainValue;
  /** UCUM code of the unit it is measured in. */
  unit?: string;
}>;
/** A model's values, by the name an assembly calls them. */
export type PartParameters = ReadonlyMap<string, PartParameter>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A value that an assembly can hold.
 *
 * @param value - Any value.
 * @returns The value, or `undefined` for one that USD has no type for here.
 */
export const plainValue = (value: unknown): PlainValue | undefined => {
  if (
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  return Array.isArray(value) && value.every((item) => typeof item === 'number') ? value : undefined;
};

const nameable = /^[A-Z_a-z]\w*$/;

/**
 * The values of a model, without the groups that its author put them in. A name that two groups have is written with
 * its groups, as `lid:width`.
 *
 * @param schema - The model's parameter schema.
 * @param defaults - Its defaults.
 * @param unitAt - The unit of the value at a JSON pointer.
 * @returns The values by name, in the author's order.
 */
export const flattenParameters = (
  schema: JSONSchema7,
  defaults: Readonly<Record<string, unknown>>,
  unitAt: (pointer: string) => string | undefined = () => undefined,
): PartParameters => {
  const found: PartParameter[] = [];
  const visit = (at: JSONSchema7, values: Readonly<Record<string, unknown>>, path: readonly string[]): void => {
    for (const [name, property] of Object.entries(at.properties ?? {})) {
      const own = typeof property === 'boolean' ? {} : property;
      const value = values[name] ?? own.default;
      const here = [...path, name];
      const initial = plainValue(value);
      if (!nameable.test(name)) {
        // USD cannot write this name: a group with spaces still holds values with names of their own.
        if (isObject(value) || own.properties) {
          visit(own, isObject(value) ? value : {}, here);
        }
      } else if (initial !== undefined) {
        const unit = unitAt(`/${here.map((part) => part.replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`);
        found.push({ path: here, schema: own, initial, ...(unit === undefined ? {} : { unit }) });
      } else if (own.properties) {
        visit(own, isObject(value) ? value : {}, here);
      }
    }
  };
  visit(schema, defaults, []);
  const uses = new Map<string, number>();
  for (const { path } of found) {
    uses.set(path.at(-1)!, (uses.get(path.at(-1)!) ?? 0) + 1);
  }
  return new Map(
    found.map((one) => [
      uses.get(one.path.at(-1)!) === 1 ? one.path.at(-1)! : one.path.filter((name) => nameable.test(name)).join(':'),
      one,
    ]),
  );
};

/**
 * The value of an attribute, as a parameter takes it.
 *
 * @param value - A USD value.
 * @returns The value, or `undefined` when no parameter can hold it.
 */
export const parameterValue = (value: UsdValue | undefined): PlainValue | undefined => plainValue(value);

/** Whether two values are the same. */
export const sameValue = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

const kindOf = (value: PlainValue): string => (Array.isArray(value) ? `list of ${value.length}` : typeof value);

/**
 * Whether a parameter can take a value: it is of the kind it has, and one of the choices if there are any. The model's
 * own kernel judges the rest.
 *
 * @param parameter - The parameter.
 * @param value - The value.
 * @returns Whether it fits.
 */
export const fits = ({ schema, initial }: PartParameter, value: PlainValue): boolean => {
  if (schema.enum) {
    return schema.enum.some((choice) => sameValue(choice, value));
  }
  const choices = schema.oneOf ?? schema.anyOf;
  const constants = choices?.flatMap((choice) =>
    typeof choice === 'object' && 'const' in choice ? [choice.const] : [],
  );
  if (constants && constants.length > 0 && constants.length === choices?.length) {
    return constants.some((choice) => sameValue(choice, value));
  }
  return kindOf(initial) === kindOf(value);
};

/**
 * The parameters to build a part with: those that the assembly sets and that differ from the model's own.
 *
 * @param declared - The model's values.
 * @param set - What the assembly sets, by name.
 * @returns The values in the model's own groups, and what is wrong with the others.
 */
export const partOverrides = (
  declared: PartParameters,
  set: ReadonlyMap<string, UsdValue>,
): Readonly<{ parameters: Record<string, unknown>; problems: string[] }> => {
  const parameters: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [name, written] of [...set].toSorted(([left], [right]) => (left < right ? -1 : 1))) {
    const parameter = declared.get(name);
    const value = parameterValue(written);
    if (!parameter) {
      problems.push(`has no value called “${name}”`);
    } else if (value === undefined || !fits(parameter, value)) {
      problems.push(`cannot take what was given for “${name}”`);
    } else if (!sameValue(value, parameter.initial)) {
      let group = parameters;
      for (const key of parameter.path.slice(0, -1)) {
        group[key] ??= {};
        group = group[key] as Record<string, unknown>;
      }
      group[parameter.path.at(-1)!] = value;
    }
  }
  return { parameters, problems };
};
