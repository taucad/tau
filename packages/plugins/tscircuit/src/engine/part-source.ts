/**
 * What a part's shape is converted from: the part alone, at the origin, with nothing in its elements that tells one part
 * of its kind from another. Equal sources have equal shapes.
 */

import { isRecordObject } from '@taucad/runtime/kernel';

import type { Region } from '#engine/alignment.js';
import type { ResolverElement } from '#model-resolver.js';
import type { PartAppearance } from '#engine/presentation-materials.js';

/** Board millimetres. */
export type Point = { readonly x: number; readonly y: number };

const stringField = (element: ResolverElement | undefined, key: string): string | undefined => {
  const value: unknown = element && Reflect.get(element, key);
  return typeof value === 'string' ? value : undefined;
};

const numberField = (element: ResolverElement | undefined, key: string): number | undefined => {
  const value: unknown = element && Reflect.get(element, key);
  return typeof value === 'number' ? value : undefined;
};

/** A length or angle on the grid every part is modelled on: 1 nm, 1e-6 degrees. Two placements of a part agree there. */
export const onGrid = (value: number): number => Math.round(value * 1e6) / 1e6 || 0;

const fieldsOnGrid = (value: unknown): unknown =>
  isRecordObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, typeof entry === 'number' ? onGrid(entry) : entry]),
      )
    : value;

const pointOf = (value: unknown): Point | undefined =>
  isRecordObject(value) && typeof value['x'] === 'number' && typeof value['y'] === 'number'
    ? { x: value['x'], y: value['y'] }
    : undefined;

/** The `cad_component_id` of the one part of a conversion, and its other ids. */
const partId = 'part';

/** A part's elements for the converter with nothing in them that tells one part of its kind from another. */
export type ShapeSource = {
  readonly elements: readonly ResolverElement[];
  readonly appearance: PartAppearance | undefined;
  /** Where the part lies on the board (board frame, millimetres), or `undefined` when its elements still say so. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number } | undefined;
};

/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */
export const shapeSourceOf = (
  cad: ResolverElement,
  {
    pcbComponent,
    folds,
    board,
    appearance,
  }: {
    pcbComponent: ResolverElement | undefined;
    /** The elements a board that bends places its parts by. */
    folds: readonly ResolverElement[];
    board: ResolverElement | undefined;
    appearance: PartAppearance | undefined;
  },
): ShapeSource => {
  const at: unknown = Reflect.get(cad, 'position');
  const point = pointOf(at);
  const z: unknown = isRecordObject(at) ? at['z'] : undefined;
  const position =
    point && typeof z === 'number' && folds.length === 0 && Reflect.get(cad, 'is_on_folded_board') !== true
      ? { ...point, z }
      : undefined;
  const ids = {
    source_component_id: partId,
    ...(stringField(cad, 'pcb_component_id') === undefined ? {} : { pcb_component_id: partId }),
  };
  const model = Object.fromEntries(
    Object.entries(cad)
      .filter(([key]) => !key.endsWith('_id') && key !== 'position')
      .map(([key, value]) => [
        key,
        key === 'model_origin_position' || key === 'rotation' || key === 'size' ? fieldsOnGrid(value) : value,
      ]),
  );
  const body: ResolverElement = {
    ...model,
    type: 'cad_component',
    cad_component_id: partId,
    ...ids,
    // The side it stands on is all of its place that its materials read (`presentation-materials.ts`).
    ...(position ? { position: { x: 0, y: 0, z: position.z < 0 ? -1 : 1 } } : at === undefined ? {} : { position: at }),
  };
  const origin = pointOf(pcbComponent && Reflect.get(pcbComponent, 'footprint_origin'));
  const footprint: ResolverElement[] =
    pcbComponent === undefined
      ? []
      : position
        ? [
            {
              type: 'pcb_component',
              ...ids,
              center: { x: 0, y: 0 },
              layer: stringField(pcbComponent, 'layer'),
              width: onGrid(numberField(pcbComponent, 'width') ?? 2),
              height: onGrid(numberField(pcbComponent, 'height') ?? 2),
              ...(origin
                ? { footprint_origin: { x: onGrid(origin.x - position.x), y: onGrid(origin.y - position.y) } }
                : {}),
            },
          ]
        : [{ ...pcbComponent, ...ids }];
  // A part that does not say how high it lies stands on the board, whose thickness the converter reads.
  const ground = position ? [] : folds.length > 0 ? folds : board ? [board] : [];
  return { elements: [...ground, ...footprint, body], appearance, position };
};
/* eslint-enable @typescript-eslint/naming-convention -- end of circuit JSON field names. */

/** A region of copper as the part at `origin` sees it. */
export const regionFrom = (region: Region, origin: Point): Region =>
  region.shape === 'polygon'
    ? { ...region, points: region.points.map(({ x, y }) => ({ x: onGrid(x - origin.x), y: onGrid(y - origin.y) })) }
    : { ...region, x: onGrid(region.x - origin.x), y: onGrid(region.y - origin.y) };
