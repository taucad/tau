/* oxlint-disable unicorn-js/prevent-abbreviations -- `ParamSpec`, `ParamSchema` and `ParamValues` are SolidCraft Code's public names. */
/**
 * SolidCraft Code parameters: `defineParams` declares them, `model` opts a component into symbolic inputs, and `Lin`
 * is a number that remembers which parameters it follows. Mirrors the upstream `solidcraft` TypeScript client (MIT OR
 * Apache-2.0, tangency-labs/solidcraft `typescript/src/params.ts`); Tau evaluates numbers and keeps no expressions.
 */

import { isRecordObject } from '@taucad/runtime/kernel';
import type { Child } from '#authoring/element.js';

/** One parameter. @public */
export type ParamSpec =
  | {
      type: 'number';
      default: number;
      min?: number;
      max?: number;
      step?: number;
      unit?: string;
      label?: string;
      comment?: string;
    }
  | { type: 'int'; default: number; min?: number; max?: number; label?: string; comment?: string }
  | { type: 'boolean'; default: boolean; label?: string; comment?: string }
  | { type: 'choice'; default: string; options: readonly string[]; label?: string; comment?: string };

/** A model's parameters by name. @public */
export type ParamSchema = Record<string, ParamSpec>;

/** The values a component receives for a schema. @public */
export type ParamValues<S extends ParamSchema> = {
  [K in keyof S]: S[K] extends { type: 'boolean' }
    ? boolean
    : S[K] extends { type: 'choice'; options: ReadonlyArray<infer O> }
      ? O
      : number;
};

const parameterName = /^[A-Za-z_]\w*$/u;

/**
 * Declare a model's parameters.
 * @param schema - Parameters by name.
 * @returns The same schema, checked.
 * @public
 */
export function defineParams<const S extends ParamSchema>(schema: S): S {
  for (const [name, spec] of Object.entries(schema)) {
    if (!parameterName.test(name)) {
      throw new TypeError(`Parameter "${name}": a name is a letter or _, then letters, digits or _.`);
    }
    if ((spec.type === 'number' || spec.type === 'int') && !Number.isFinite(spec.default)) {
      throw new TypeError(`Parameter "${name}": default must be a finite number.`);
    }
    if (spec.type === 'choice' && !spec.options.includes(spec.default)) {
      throw new TypeError(`Parameter "${name}": default is not one of the options.`);
    }
  }
  return schema;
}

/** A number in the tree that follows parameters; Tau reads its value. @public */
export class Lin {
  /**
   * Wrap a plain number.
   * @param value - The number.
   * @returns A number that follows no parameter.
   */
  public static of(value: number): Lin {
    return new Lin(value);
  }

  public readonly v: number;

  public constructor(value: number) {
    this.v = value;
  }

  public add(other: Lin | number): Lin {
    return new Lin(this.v + toNumber(other));
  }

  public sub(other: Lin | number): Lin {
    return new Lin(this.v - toNumber(other));
  }

  public scale(factor: number): Lin {
    return new Lin(this.v * factor);
  }

  public mul(factor: number): Lin {
    return this.scale(factor);
  }

  public valueOf(): number {
    return this.v;
  }
}

/**
 * A scalar prop as a plain number.
 * @param value - A number or a {@link Lin}.
 * @returns Its value.
 */
export function toNumber(value: Lin | number): number {
  return value instanceof Lin ? value.v : value;
}

type NumericInputs = Record<string, ParamSpec & { type: 'number' | 'int' }>;

/**
 * A component drawn with symbolic numeric inputs.
 * @param params - The numeric parameters it reads.
 * @param draw - Draws the model from {@link Lin} inputs.
 * @returns A component that takes parameter values.
 * @public
 */
export function model<S extends NumericInputs>(
  params: S,
  draw: (inputs: { [K in keyof S]: Lin }) => Child,
): (values: Record<string, unknown>) => Child {
  return function solidcraftModel(values: Record<string, unknown>) {
    const inputs: Record<string, Lin> = {};
    for (const [name, spec] of Object.entries(params)) {
      const value = values[name] ?? spec.default;
      if (typeof value !== 'number' || !Number.isFinite(value) || (spec.type === 'int' && !Number.isInteger(value))) {
        throw new TypeError(`Invalid ${spec.type} parameter "${name}".`);
      }
      inputs[name] = new Lin(value);
    }
    return draw(inputs as { [K in keyof S]: Lin });
  };
}

const isParameterSpec = (value: unknown): value is ParamSpec =>
  isRecordObject(value) &&
  ((value['type'] === 'number' && typeof value['default'] === 'number') ||
    (value['type'] === 'int' && typeof value['default'] === 'number') ||
    (value['type'] === 'boolean' && typeof value['default'] === 'boolean') ||
    (value['type'] === 'choice' && typeof value['default'] === 'string' && Array.isArray(value['options'])));

/** A parameter schema as Tau's defaults and JSON Schema. */
export type ParameterDescription = Readonly<{
  defaults: Record<string, unknown>;
  schema: Record<string, unknown>;
}>;

/** SolidCraft units as UCUM codes. */
const ucum: Readonly<Record<string, string>> = {
  mm: 'mm',
  cm: 'cm',
  m: 'm',
  in: '[in_i]',
  deg: 'deg',
  '°': 'deg',
  rad: 'rad',
};

/**
 * Describe a schema for Tau's parameter panel.
 * @param schema - The module's `params` export.
 * @returns Defaults and a JSON Schema with bounds, steps and units.
 */
export function describeParams(schema: unknown): ParameterDescription {
  const defaults: Record<string, unknown> = {};
  const properties: Record<string, unknown> = {};
  const entries = isRecordObject(schema) ? Object.entries(schema).filter((entry) => isParameterSpec(entry[1])) : [];
  for (const [name, spec] of entries as Array<[string, ParamSpec]>) {
    defaults[name] = spec.default;
    const title = spec.label;
    const description = spec.comment;
    const common = {
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      default: spec.default,
    };
    switch (spec.type) {
      case 'number': {
        const unit = ucum[(spec.unit ?? 'mm').trim()];
        properties[name] = {
          type: 'number',
          ...common,
          ...(spec.min === undefined ? {} : { minimum: spec.min }),
          ...(spec.max === undefined ? {} : { maximum: spec.max }),
          ...(spec.step === undefined ? {} : { multipleOf: spec.step }),
          ...(unit ? { 'x-tau-unit': unit } : {}),
        };
        break;
      }
      case 'int': {
        properties[name] = {
          type: 'integer',
          ...common,
          ...(spec.min === undefined ? {} : { minimum: spec.min }),
          ...(spec.max === undefined ? {} : { maximum: spec.max }),
        };
        break;
      }
      case 'boolean': {
        properties[name] = { type: 'boolean', ...common };
        break;
      }
      case 'choice': {
        properties[name] = { type: 'string', enum: [...spec.options], ...common };
        break;
      }
    }
  }
  return {
    defaults,
    schema: { type: 'object', properties, additionalProperties: false },
  };
}
