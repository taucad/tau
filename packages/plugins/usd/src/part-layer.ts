/**
 * The layer that stands for a model file, so that a reference can name `core.scad` as if it were USD:
 *
 * ```usda
 * def Xform "Model"
 * {
 *     custom asset tau:part:source = @/core.scad@
 *     custom double tau:part:params:width = 80
 * }
 * ```
 *
 * From there everything is ordinary USD: the prim that names the model can set `tau:part:params:width`, a variant can
 * switch it, and a stronger layer can override it. No geometry is made here.
 */

import type { PartParameters, PlainValue } from '#part-parameters.js';
import { createLayer, createPrimSpec } from '#usda-layer.js';
import type { Layer, UsdValue } from '#usda-layer.js';

/** The attribute that makes a prim a part. */
export const sourceAttribute = 'tau:part:source';
/** What the names of a part's values begin with. */
export const parameterPrefix = 'tau:part:params:';

/**
 * The USD type of a value.
 *
 * @param value - A parameter's value.
 * @returns Its type.
 */
export const typeOf = (value: PlainValue): string => {
  if (typeof value === 'number') {
    return 'double';
  }
  if (typeof value === 'boolean') {
    return 'bool';
  }
  return typeof value === 'string' ? 'string' : 'double[]';
};

/**
 * Make the layer that stands for a model file.
 *
 * @param path - Rooted path of the model.
 * @param parameters - The values it takes, or nothing while they are not known.
 * @returns The layer.
 */
export const partLayer = (path: string, parameters: PartParameters = new Map()): Layer => {
  const layer = createLayer(path);
  layer.metadata.set('defaultPrim', 'Model');
  const model = createPrimSpec('def', 'Xform');
  const declare = (name: string, typeName: string, value: UsdValue): void => {
    model.properties.set(name, { kind: 'attribute', typeName, value, connections: undefined, metadata: new Map() });
  };
  declare(sourceAttribute, 'asset', { kind: 'asset', path: `/${path}` });
  for (const [name, { initial }] of parameters) {
    declare(`${parameterPrefix}${name}`, typeOf(initial), initial);
  }
  layer.root.children.set('Model', model);
  return layer;
};
