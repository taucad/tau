/**
 * The JSON header of face-table-v1.md § 3 and the shape check rule V1 runs on it. Fields owned by a later rule (build,
 * tolerance, ids, frame, component fields) are checked by that rule, so V1 only refuses what makes the header
 * unreadable: a wrong type of a container, an unknown key, a malformed section directory or counts.
 */

import { sectionInfo } from '#constants.js';
import type { SectionElement, SectionName } from '#constants.js';
import { sha256Hex } from '#sha256.js';

/**
 * A box `[min x, y, z, max x, y, z]`.
 *
 * @public
 */
export type Box3 = readonly [number, number, number, number, number, number];

/**
 * Counts of a part, restating the word directory (face-table-v1.md § 3).
 *
 * @public
 */
export type PartCounts = Readonly<{
  faces: number;
  loops: number;
  curves: number;
  trimPoles: number;
  surfaceWords: number;
  edges: number;
  edgePoints: number;
}>;

/**
 * One entry of the JSON section directory. `part` is −1 for a top-level section; `offset` is in bytes from the body.
 *
 * @public
 */
export type SectionEntry = Readonly<{
  name: SectionName;
  part: number;
  offset: number;
  length: number;
  element: SectionElement;
}>;

/**
 * The JSON header of a face table (face-table-v1.md § 3).
 *
 * @public
 */
export type FaceTableHeader = Readonly<{
  format: 'tau.face-table/1';
  frame: Readonly<{ length: 'mm'; up: '+z'; handedness: 'right' }>;
  build: Readonly<{ kernel: string; kernelVersion: string; extractor: string; extractorVersion: string; id?: string }>;
  structure: string;
  tolerance: Readonly<{
    surfaceFit: number;
    trimApproximation: number;
    // oxlint-disable-next-line typescript/no-restricted-types -- The JSON header writes `null` here (face-table-v1.md § 3).
    edge: Readonly<{ linear: number; angular: number }> | null;
  }>;
  ids: Readonly<{ scheme: 'tau-cad-topology'; complete: boolean }>;
  bounds: Box3;
  parts: ReadonlyArray<
    Readonly<{
      name: string;
      componentId: string;
      selector: string;
      closed: boolean;
      material: number;
      bounds: Box3;
      counts: PartCounts;
    }>
  >;
  instances: ReadonlyArray<Readonly<{ part: number; componentId?: string; name?: string }>>;
  /**
   * The build's mechanism. `value` is the resolved mechanism as `@taucad/kinematics` admits it, in the table's own frame,
   * its links naming parts by `componentId`; this package does not look inside it. `ref` is its hash
   * (`mechanismReference`). Without `value` the build has a mechanism that the table does not carry.
   */
  mechanism?: TableMechanism;
  booleans?: Readonly<{
    leaves: ReadonlyArray<Readonly<{ instance: number; provenance: 'source' | 'post-boolean'; operation?: string }>>;
    /** The result instances each tree stands in for during a program-lane preview (provisional; W36 finalises it). */
    trees: ReadonlyArray<Readonly<{ replaces: readonly number[] }>>;
  }>;
  sections: readonly SectionEntry[];
  blocks: Readonly<{
    surface: Readonly<{ offset: number; length: number }>;
    lines?: Readonly<{ offset: number; length: number }>;
  }>;
}>;

/**
 * A mechanism as a table's header carries it.
 *
 * @public
 */
export type TableMechanism = Readonly<{ ref: string; value?: Readonly<Record<string, unknown>> }>;

/**
 * Names a resolved mechanism for a table's header.
 *
 * @param value - The mechanism, as plain JSON.
 * @returns The value with its `ref`: `sha256:` and the SHA-256 of the UTF-8 of `JSON.stringify(value)`. The text in a header
 *   can be spelled another way: a reader parses it, and hashes what ECMAScript's `JSON.stringify` makes of the result.
 * @public
 */
export const mechanismReference = (value: Readonly<Record<string, unknown>>): Required<TableMechanism> => ({
  ref: `sha256:${sha256Hex(new TextEncoder().encode(JSON.stringify(value)))}`,
  value,
});

const allowedKeys = {
  top: [
    'format',
    'frame',
    'build',
    'structure',
    'tolerance',
    'ids',
    'bounds',
    'parts',
    'instances',
    'mechanism',
    'booleans',
    'sections',
    'blocks',
  ],
  frame: ['length', 'up', 'handedness'],
  build: ['kernel', 'kernelVersion', 'extractor', 'extractorVersion', 'id'],
  tolerance: ['surfaceFit', 'trimApproximation', 'edge'],
  edge: ['linear', 'angular'],
  ids: ['scheme', 'complete'],
  part: ['name', 'componentId', 'selector', 'closed', 'material', 'bounds', 'counts'],
  counts: ['faces', 'loops', 'curves', 'trimPoles', 'surfaceWords', 'edges', 'edgePoints'],
  instance: ['part', 'componentId', 'name'],
  section: ['name', 'part', 'offset', 'length', 'element'],
  blocks: ['surface', 'lines'],
  block: ['offset', 'length'],
  booleans: ['leaves', 'trees'],
  leaf: ['instance', 'provenance', 'operation'],
  tree: ['replaces'],
  mechanism: ['ref', 'value'],
} as const;

/**
 * Whether a value is a plain JSON object.
 *
 * @param value - Any value.
 * @returns True for a non-null, non-array object.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether a value is a non-negative safe integer.
 *
 * @param value - Any value.
 * @returns True for a count.
 */
export function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

const isBox = (value: unknown): boolean =>
  Array.isArray(value) && value.length === 6 && value.every((entry) => typeof entry === 'number');

const knownSections = new Set<string>(Object.keys(sectionInfo));

/**
 * Checks the header's keys and the types V1 needs to read the table. Returns the problems found, as messages.
 *
 * @param header - The parsed header object.
 * @returns One message a problem; empty when the header can be read.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- One pass over the header shape of § 3.
export function headerShapeProblems(header: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const keys = (object: Record<string, unknown>, allowed: readonly string[], where: string): void => {
    const unknown = Object.keys(object).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      problems.push(`unknown key ${unknown.join(', ')} in ${where}`);
    }
  };
  keys(header, allowedKeys.top, 'the header');
  for (const key of ['frame', 'build', 'tolerance', 'ids', 'blocks'] as const) {
    if (!isObject(header[key])) {
      problems.push(`${key} is not an object`);
    }
  }
  for (const key of ['parts', 'instances', 'sections'] as const) {
    if (!Array.isArray(header[key])) {
      problems.push(`${key} is not an array`);
    }
  }
  if (problems.length > 0) {
    return problems;
  }
  keys(header['frame'] as Record<string, unknown>, allowedKeys.frame, 'frame');
  keys(header['build'] as Record<string, unknown>, allowedKeys.build, 'build');
  const tolerance = header['tolerance'] as Record<string, unknown>;
  keys(tolerance, allowedKeys.tolerance, 'tolerance');
  if (isObject(tolerance['edge'])) {
    keys(tolerance['edge'], allowedKeys.edge, 'tolerance.edge');
  }
  keys(header['ids'] as Record<string, unknown>, allowedKeys.ids, 'ids');
  if (typeof header['structure'] !== 'string') {
    problems.push('structure is not a string');
  }
  if (!isBox(header['bounds'])) {
    problems.push('bounds is not 6 numbers');
  }
  const blocks = header['blocks'] as Record<string, unknown>;
  keys(blocks, allowedKeys.blocks, 'blocks');
  for (const name of ['surface', 'lines'] as const) {
    const block = blocks[name];
    if (block === undefined && name === 'lines') {
      continue;
    }
    if (!isObject(block) || !isCount(block['offset']) || !isCount(block['length'])) {
      problems.push(`blocks.${name} is not { offset, length }`);
    } else {
      keys(block, allowedKeys.block, `blocks.${name}`);
    }
  }
  for (const [index, part] of (header['parts'] as unknown[]).entries()) {
    if (!isObject(part) || !isObject(part['counts']) || !isBox(part['bounds'])) {
      problems.push(`parts[${index}] is malformed`);
      continue;
    }
    keys(part, allowedKeys.part, `parts[${index}]`);
    keys(part['counts'], allowedKeys.counts, `parts[${index}].counts`);
    for (const key of allowedKeys.counts) {
      if (!isCount(part['counts'][key])) {
        problems.push(`parts[${index}].counts.${key} is not a count`);
      }
    }
  }
  for (const [index, instance] of (header['instances'] as unknown[]).entries()) {
    if (!isObject(instance) || !isCount(instance['part'])) {
      problems.push(`instances[${index}] is malformed`);
    } else {
      keys(instance, allowedKeys.instance, `instances[${index}]`);
    }
  }
  for (const [index, section] of (header['sections'] as unknown[]).entries()) {
    if (
      !isObject(section) ||
      typeof section['name'] !== 'string' ||
      !Number.isSafeInteger(section['part']) ||
      (section['part'] as number) < -1 ||
      !isCount(section['offset']) ||
      !isCount(section['length']) ||
      typeof section['element'] !== 'string'
    ) {
      problems.push(`sections[${index}] is malformed`);
      continue;
    }
    keys(section, allowedKeys.section, `sections[${index}]`);
    if (!knownSections.has(section['name'])) {
      problems.push(`sections[${index}] has an unknown name ${section['name']}`);
    }
  }
  if (header['mechanism'] !== undefined) {
    if (isObject(header['mechanism']) && typeof header['mechanism']['ref'] === 'string') {
      const { ref, value } = header['mechanism'];
      keys(header['mechanism'], allowedKeys.mechanism, 'mechanism');
      if (value !== undefined && !(isObject(value) && mechanismReference(value).ref === ref)) {
        problems.push('mechanism.ref is not the hash of mechanism.value');
      }
    } else {
      problems.push('mechanism is not { ref, value? }');
    }
  }
  if (header['booleans'] !== undefined) {
    problems.push(...booleanShapeProblems(header['booleans'], keys));
  }
  return problems;
}

const booleanShapeProblems = (
  booleans: unknown,
  keys: (object: Record<string, unknown>, allowed: readonly string[], where: string) => void,
): string[] => {
  if (!isObject(booleans) || !Array.isArray(booleans['leaves']) || !Array.isArray(booleans['trees'])) {
    return ['booleans is not { leaves, trees }'];
  }
  const problems: string[] = [];
  keys(booleans, allowedKeys.booleans, 'booleans');
  for (const [index, leaf] of (booleans['leaves'] as unknown[]).entries()) {
    if (
      isObject(leaf) &&
      isCount(leaf['instance']) &&
      (leaf['provenance'] === 'source' || leaf['provenance'] === 'post-boolean') &&
      (leaf['operation'] === undefined || typeof leaf['operation'] === 'string')
    ) {
      keys(leaf, allowedKeys.leaf, `booleans.leaves[${index}]`);
    } else {
      problems.push(`booleans.leaves[${index}] is malformed`);
    }
  }
  for (const [index, tree] of (booleans['trees'] as unknown[]).entries()) {
    if (isObject(tree) && Array.isArray(tree['replaces']) && tree['replaces'].every(isCount)) {
      keys(tree, allowedKeys.tree, `booleans.trees[${index}]`);
    } else {
      problems.push(`booleans.trees[${index}] is malformed`);
    }
  }
  return problems;
};
