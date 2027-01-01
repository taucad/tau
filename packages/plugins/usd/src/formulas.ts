/**
 * Values that parts of an assembly share. The assembly has a value of its own, and says at the others what they are:
 *
 * ```usda
 * custom double tau:part:params:shaft = 5.8
 * double tau:part:params:bore = 6.2 ( customData = { dictionary tau = { string is = "shaft + fit" } } )
 * ```
 *
 * A name in a formula is a value of the same prim, or of the nearest one that it stands in. No part knows of another, so
 * they can be written in different languages. The number that is written is a copy for other programs.
 */

import { orderOf, parametersIn, valueOf } from '@taucad/params/facts';
import type { Term } from '@taucad/params/facts';
import { readFormula } from '@taucad/params/openscad';

import { parameterPrefix } from '#part-layer.js';
import { parameterValue } from '#part-parameters.js';
import type { Stage } from '#stage.js';
import { ancestorsOf } from '#usd-path.js';
import { isKind } from '#usda-layer.js';
import type { UsdValue } from '#usda-layer.js';

/**
 * What `customData.tau` says of an attribute.
 *
 * @param stage - The stage.
 * @param path - The prim.
 * @param name - The attribute.
 * @param key - Such as `is`, `unit` or `least`.
 * @returns The value.
 */
// oxlint-disable-next-line max-params -- A stage and a place in it.
export const tauData = (stage: Stage, path: string, name: string, key: string): UsdValue | undefined => {
  const customData = stage.attributeMetadata(path, name, 'customData');
  const tau = isKind(customData, 'dictionary') ? customData.entries.get('tau') : undefined;
  return isKind(tau, 'dictionary') ? tau.entries.get(key) : undefined;
};

/** The formula of a value that follows others. */
export const formulaOf = (stage: Stage, path: string, name: string): string | undefined => {
  const formula = tauData(stage, path, name, 'is');
  return typeof formula === 'string' ? formula : undefined;
};

type Follower = Readonly<{
  path: string;
  name: string;
  terms: readonly Term[];
  /** What a millimetre of the formula is there. */
  scale: number;
}>;

const mapNames = (term: Term, rename: (name: string) => string | undefined): Term | undefined => {
  if (term[0] === 'p') {
    const name = rename(term[1]);
    return name === undefined ? undefined : ['p', name];
  }
  const parts: unknown[] = [];
  for (const part of term) {
    const mapped = Array.isArray(part) ? mapNames(part as unknown as Term, rename) : part;
    if (mapped === undefined) {
      return undefined;
    }
    parts.push(mapped);
  }
  return parts as unknown as Term;
};

const separator = '.';
const keyOf = (path: string, name: string): string => `${path}${separator}${name}`;

/**
 * Work out every value that follows others, and set it on the stage.
 *
 * @param stage - The stage.
 * @returns What is wrong with the formulas.
 */
export const workOutFormulas = (stage: Stage): string[] => {
  const problems: string[] = [];
  const followers = new Map<string, Follower>();
  for (const path of stage.prims()) {
    for (const name of stage.propertyNames(path)) {
      const formula = formulaOf(stage, path, name);
      if (formula === undefined) {
        continue;
      }
      /** The nearest value of that name. One that is worked out from its own name means the assembly's. */
      const meant = (wanted: string): string | undefined => {
        const attribute = `${parameterPrefix}${wanted}`;
        const at = ancestorsOf(path).find(
          (prim) => !(prim === path && name === attribute) && stage.value(prim, attribute) !== undefined,
        );
        return at === undefined ? undefined : keyOf(at, attribute);
      };
      const terms = readFormula(formula)?.map((term) => mapNames(term, meant));
      if (terms?.every((term) => term !== undefined)) {
        // Values of parts are in millimetres, and where parts stand is in the assembly's own unit.
        const isPlace = name.startsWith('xformOp:translate') || name.startsWith('physics:localPos');
        followers.set(keyOf(path, name), { path, name, terms, scale: isPlace ? 0.001 / stage.metersPerUnit : 1 });
      } else {
        problems.push(
          `${path}: “${name.replace(parameterPrefix, '')}” follows “${formula}”, and that cannot be read. It takes names of values here or further out, numbers, + - * /, and functions such as min and sqrt`,
        );
      }
    }
  }
  const waits = new Map(
    [...followers].map(([key, { terms }]) => [
      key,
      [...new Set(terms.flatMap((term) => parametersIn(term)))].filter((name) => followers.has(name)),
    ]),
  );
  let order = orderOf(waits);
  if (order.status === 'stuck') {
    const names = order.stuck.map((key) => key.replace(`${separator}${parameterPrefix}`, separator));
    problems.push(`These follow each other in a circle, so none of them is worked out: ${names.join(', ')}`);
    const { stuck } = order;
    order = orderOf(new Map([...waits].filter(([key]) => !stuck.includes(key))));
  }
  for (const key of order.status === 'ok' ? order.order : []) {
    const { path, name, terms, scale } = followers.get(key)!;
    const values = terms.map((term) =>
      valueOf(term, (wanted) => {
        const at = wanted.indexOf(separator);
        return parameterValue(stage.value(wanted.slice(0, at), wanted.slice(at + 1)));
      }),
    );
    const attribute = stage.attribute(path, name);
    const was = attribute?.value;
    const found = values.map((value) => (typeof value === 'number' ? value * scale : value));
    const [first] = found;
    const isList = Array.isArray(was) && (attribute?.typeName.endsWith('[]') === true || was.length === found.length);
    const isWhole = attribute?.typeName !== 'int' || (typeof first === 'number' && Number.isInteger(first));
    if (isList && found.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      stage.set(path, name, attribute!.typeName, found as number[]);
    } else if (
      typeof was === 'number' &&
      found.length === 1 &&
      typeof first === 'number' &&
      Number.isFinite(first) &&
      isWhole
    ) {
      stage.set(path, name, attribute!.typeName, first);
    } else if (typeof was === 'boolean' && found.length === 1 && first !== undefined) {
      stage.set(path, name, 'bool', Boolean(first));
    } else {
      problems.push(`${path}: “${name.replace(parameterPrefix, '')}” does not come to a value of its own kind`);
    }
  }
  return problems;
};
