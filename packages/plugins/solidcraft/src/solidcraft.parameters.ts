/** SolidCraft Code's `defineParams` schema as Tau's defaults and JSON Schema. */

import { isRecordObject } from '@taucad/runtime/kernel';
import type { ParameterSchema, ParameterSpec } from '#solidcraft.client.js';

const isParameterSpec = (value: unknown): value is ParameterSpec =>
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
  for (const [name, spec] of entries as Array<[string, ParameterSpec]>) {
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

/**
 * A module's `params` export, keeping only entries that declare a parameter.
 * @param schema - The module's `params` export.
 * @returns The schema upstream's compiler takes.
 */
export function parameterSchemaOf(schema: unknown): ParameterSchema {
  return isRecordObject(schema)
    ? Object.fromEntries(
        Object.entries(schema).filter((entry): entry is [string, ParameterSpec] => isParameterSpec(entry[1])),
      )
    : {};
}
