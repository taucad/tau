/**
 * What a person can change in an assembly without editing it. An assembly offers the values that its own file sets on
 * its parts, with the range and the choices that the part's model gives them, and its variants. A value that the file
 * leaves to the part is not offered, so the author decides what matters by writing it down. Joints are offered too,
 * over the range of their limits.
 *
 * Controls are grouped by prim, and named after the way to it: `Core.cell`, or `Top/Cap.port_height`. The prim that
 * holds everything goes by its own name.
 */

import { titleOf } from '@taucad/params/document';
import { unitOf, units } from '@taucad/params/units';
import type { JSONSchema7 } from '@taucad/runtime/types';

import { formulaOf, tauData } from '#formulas.js';
import { jointRange, listJoints, positionAttribute, writtenPosition } from '#joints.js';
import { parameterPrefix } from '#part-layer.js';
import { fits, parameterValue, plainValue, sameValue } from '#part-parameters.js';
import type { PlainValue } from '#part-parameters.js';
import type { ProjectFiles } from '#project-files.js';
import type { Stage } from '#stage.js';

/** One value that a person can set. */
export type Control = Readonly<{
  /** What its group is called. */
  group: string;
  name: string;
  /** The prim, and what is set there. */
  path: string;
  sets: 'variant' | 'attribute';
  attribute: string;
  typeName: string;
  schema: JSONSchema7;
  initial: PlainValue;
}>;

/** `HeatExchanger` as “Heat Exchanger”, `Top/Cap` as “Top Cap” and `port_height` as “Port height”. */
const words = (name: string): string => {
  const spaced = name.replaceAll(/[/_]+/g, ' ').replaceAll(/(?<=[a-z])(?=[A-Z])/g, ' ');
  return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`;
};

/** The words of the parameter dialect are not in the type of plain JSON Schema. */
const dialect = (words: Readonly<Record<string, string | number>>): JSONSchema7 => words as JSONSchema7;

const unitWords = (unit: string | undefined): JSONSchema7 =>
  unit === undefined ? {} : dialect({ 'x-ogc-unit': unit });

/** A value that the assembly has for its parts to share, as a person sets it. */
// oxlint-disable-next-line max-params -- A stage, a place in it and what is there.
const ownSchema = (stage: Stage, path: string, attribute: string, value: PlainValue): JSONSchema7 => {
  const said = (key: string): unknown => tauData(stage, path, attribute, key);
  const description = stage.attributeMetadata(path, attribute, 'doc');
  const unitName = said('unit');
  const unit = typeof unitName === 'string' ? unitOf(unitName) : undefined;
  const [least, most, step] = [said('least'), said('most'), said('step')];
  const isRange = typeof least === 'number' && typeof most === 'number' && least < most;
  const type = Array.isArray(value) ? 'array' : (typeof value as 'number' | 'string' | 'boolean');
  return {
    type,
    ...(type === 'array' ? { items: { type: 'number' } } : {}),
    ...(typeof description === 'string' && description !== '' ? { description } : {}),
    ...(type === 'number' && isRange ? { minimum: least, maximum: most } : {}),
    ...(typeof step === 'number' && step > 0 ? dialect({ 'x-tau-step': step }) : {}),
    ...(type === 'number' && unit ? unitWords(units[unit].ucum) : {}),
  };
};

const lengthUnits: ReadonlyArray<readonly [metres: number, ucum: string]> = [
  [1e-6, 'um'],
  [1e-3, 'mm'],
  [1e-2, 'cm'],
  [1, 'm'],
  [0.0254, '[in_i]'],
  [0.3048, '[ft_i]'],
];

/**
 * The controls of a stage as it is now.
 *
 * @param stage - The stage, with nothing set but variants.
 * @param files - The files it is made of.
 * @returns The controls, in the order of the prims.
 */
export const listControls = (stage: Stage, files: ProjectFiles): Control[] => {
  const { top } = stage;
  if (top === undefined) {
    return [];
  }
  const found: Control[] = [];
  const called = (path: string): string => (path === top ? top.slice(1) : path.slice(top.length + 1));
  const add = (control: Omit<Control, 'group' | 'schema'> & { schema: JSONSchema7 }): void => {
    const { schema, name, initial, path } = control;
    found.push({
      ...control,
      group: called(path),
      schema: { title: titleOf(name), ...schema, default: initial as unknown as JSONSchema7['default'] },
    });
  };
  for (const path of stage.prims(top)) {
    if (stage.hasVariantSetsInRoot(path)) {
      for (const { name, variants, chosen } of stage.variantSets(path)) {
        if (variants.length > 0) {
          const schema: JSONSchema7 = { type: 'string', enum: [...variants] };
          const initial = chosen !== undefined && variants.includes(chosen) ? chosen : variants[0]!;
          add({ name, path, sets: 'variant', attribute: name, typeName: 'string', schema, initial });
        }
      }
    }
    const source = files.sourceOf(stage, path);
    const declared = source === undefined ? undefined : files.model(source)?.parameters;
    for (const attribute of stage.propertyNames(path)) {
      if (
        !attribute.startsWith(parameterPrefix) ||
        !stage.isWrittenInRoot(path, attribute) ||
        formulaOf(stage, path, attribute) !== undefined
      ) {
        continue;
      }
      const name = attribute.slice(parameterPrefix.length);
      const { value, typeName } = stage.attribute(path, attribute)!;
      const initial = parameterValue(value);
      const parameter = declared?.get(name);
      if (initial === undefined || (source !== undefined && (!parameter || !fits(parameter, initial)))) {
        continue;
      }
      const schema = parameter
        ? { ...parameter.schema, ...unitWords(parameter.unit) }
        : ownSchema(stage, path, attribute, initial);
      add({ name, path, sets: 'attribute', attribute, typeName, schema, initial });
    }
  }
  for (const joint of listJoints(stage).joints) {
    const range = jointRange(joint);
    if (range && (joint.path === top || joint.path.startsWith(`${top}/`))) {
      const { path, kind } = joint;
      const length = lengthUnits.find(([metres]) => Math.abs(stage.metersPerUnit / metres - 1) < 1e-6)?.[1];
      add({
        name: 'position',
        path,
        sets: 'attribute',
        attribute: positionAttribute,
        typeName: 'double',
        initial: writtenPosition(stage, path),
        schema: {
          type: 'number',
          minimum: range[0],
          maximum: range[1],
          ...unitWords(kind === 'turns' ? 'deg' : length),
          ...(kind === 'turns' ? dialect({ 'x-tau-step': 1 }) : {}),
        },
      });
    }
  }
  return found;
};

/**
 * Every control that an assembly has under any one of its variants. What a variant brings can only be offered while it
 * is chosen, and a list of parameters is given before anyone chooses, so the others are looked into one at a time.
 *
 * @param files - The files of the assembly.
 * @returns The controls, those of the file as it is written first.
 */
export const allControls = async (files: ProjectFiles): Promise<Control[]> => {
  const written = listControls(await files.compose(), files);
  const found = [...written];
  const known = new Set(written.map(({ group, name }) => `${group}.${name}`));
  for (const { sets, path, attribute, schema, initial } of written) {
    for (const variant of sets === 'variant' ? (schema.enum ?? []) : []) {
      if (variant === initial) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- model calls run one after another in the caller's operation
      const stage = await files.compose((one) => {
        one.choose(path, attribute, typeof variant === 'string' ? variant : '');
      });
      for (const control of listControls(stage, files)) {
        const key = `${control.group}.${control.name}`;
        if (!known.has(key)) {
          known.add(key);
          found.push(control);
        }
      }
    }
  }
  return found;
};

/** Controls as a parameter schema: an object for each prim. */
export const controlSchema = (
  controls: readonly Control[],
): Readonly<{ schema: JSONSchema7; defaults: Record<string, Record<string, unknown>> }> => {
  const defaults: Record<string, Record<string, unknown>> = {};
  const groups = new Map<string, Record<string, JSONSchema7>>();
  for (const { group, name, schema, initial } of controls) {
    (defaults[group] ??= {})[name] = initial;
    const properties = groups.get(group) ?? {};
    properties[name] = schema;
    groups.set(group, properties);
  }
  const properties = Object.fromEntries(
    [...groups].map(([group, own]): [string, JSONSchema7] => [
      group,
      { type: 'object', title: words(group), properties: own, additionalProperties: false },
    ]),
  );
  return { schema: { type: 'object', properties, additionalProperties: false }, defaults };
};

/** One control that a person has moved. */
export type Setting = Readonly<{ control: Control; value: PlainValue }>;

/**
 * What a person has changed. A value that is what the file says is no change, so that a variant can still bring its own.
 *
 * @param controls - The controls.
 * @param parameters - The values, by group and name.
 * @returns The changed ones.
 */
export const settingsOf = (controls: readonly Control[], parameters: Readonly<Record<string, unknown>>): Setting[] =>
  controls.flatMap((control) => {
    const group = parameters[control.group];
    const value = plainValue(
      typeof group === 'object' && group !== null ? Reflect.get(group, control.name) : undefined,
    );
    return value === undefined || sameValue(value, control.initial) ? [] : [{ control, value }];
  });

/**
 * Set on a stage what a person has changed.
 *
 * @param stage - The stage; the files stay as they are.
 * @param settings - The changes.
 */
export const applySettings = (stage: Stage, settings: readonly Setting[]): void => {
  const chosen = new Set<Setting>();
  // One variant can bring the set of another, so this goes on until none is added.
  for (let before = -1; before !== chosen.size; ) {
    before = chosen.size;
    for (const setting of settings) {
      const { sets, path, attribute } = setting.control;
      if (sets === 'variant' && !chosen.has(setting)) {
        const set = stage.variantSets(path).find(({ name }) => name === attribute);
        if (set?.variants.includes(String(setting.value)) === true) {
          stage.choose(path, attribute, String(setting.value));
          chosen.add(setting);
        }
      }
    }
  }
  for (const { control, value } of settings) {
    const { sets, path, attribute, typeName } = control;
    // A value of a variant that is not chosen has nothing to be set on.
    if (sets === 'attribute' && (stage.attribute(path, attribute) ?? attribute === positionAttribute)) {
      stage.set(path, attribute, stage.attribute(path, attribute)?.typeName ?? typeName, value);
    }
  }
};
