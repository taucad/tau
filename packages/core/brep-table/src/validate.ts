/* oxlint-disable no-bitwise -- Instance, material and boolean records pack flags into 32-bit words. */
/**
 * `readFaceTable` and `validateFaceTable`: rules V1 to V15 of face-table-v1.md § 14 with their issue codes. No GPU and
 * no kernel (T8, V12): this module imports only the package's own modules.
 */

import {
  booleanOperator,
  faceTableFormat,
  faceTableLimits,
  faceTableMagic,
  instanceFlag,
  materialAuthoredFlag,
  none,
  programSections,
  recordWords,
} from '#constants.js';
import { readContainer } from '#container.js';
import { headerShapeProblems, isObject } from '#header.js';
import type { FaceTableHeader } from '#header.js';
import { toRead } from '#issues.js';
import type { Read, TableIssue } from '#issues.js';
import { booleanTreesOf, structureSignature } from '#signature.js';
import { createFaceTable } from '#table.js';
import type { FaceTable } from '#table.js';
import { checkLimits, checkSectionDirectory, checkWordDirectory } from '#validate-directory.js';
import { checkPartRecords } from '#validate-records.js';

/**
 * Options of the validator.
 *
 * @public
 */
export type ValidateOptions = Readonly<{
  /** Rule V8: also recompute the derived boxes and check that each written box contains its recomputed box. */
  strict?: boolean;
  /**
   * The table's bytes are what this package's writer returned in this process, which validated them: read the header
   * and the section directory only, not every record again. Never for bytes from a store or a wire.
   */
  trusted?: boolean;
}>;

/**
 * Decodes and validates a `TFT1` face table (rules V1 to V15). No GPU, no kernel.
 *
 * @param bytes - The container bytes.
 * @param options - Validation options.
 * @returns The table over the bytes (no copy when they are 4-byte aligned), or the issues in report order.
 * @public
 */
export function readFaceTable(bytes: Uint8Array<ArrayBuffer>, options: ValidateOptions = {}): Read<FaceTable> {
  const { container, issues } = readContainer(bytes);
  if (!container) {
    return toRead(undefined as unknown as FaceTable, issues);
  }
  if (container.magic !== faceTableMagic.table) {
    const message = 'magic TPA0: a parametric artifact; its reader validates the table inside it';
    return toRead(undefined as unknown as FaceTable, [...issues, { code: 'TABLE_MAGIC_INVALID', rule: 1, message }]);
  }
  const body = readFaceTableBody(bytes, container.header, container.bodyOffset, options);
  return body.ok ? toRead(body.value, issues) : toRead(undefined as unknown as FaceTable, [...issues, ...body.issues]);
}

/**
 * Validates a decoded table again, for example after a host wrote program outputs into it.
 *
 * @param table - The table.
 * @param options - Validation options.
 * @returns The issues in report order; empty when the table is valid.
 * @public
 */
export function validateFaceTable(table: FaceTable, options: ValidateOptions = {}): readonly TableIssue[] {
  const artifact =
    new DataView(table.bytes.buffer, table.bytes.byteOffset, 4).getUint32(0, true) === faceTableMagic.artifact;
  const read = artifact
    ? readTableBody(table.bytes, table.header, table.bodyOffset, options, table.header.sections.some(isProgramEntry))
    : readFaceTable(table.bytes, options);
  return read.ok ? [] : read.issues;
}

const isProgramEntry = (entry: Readonly<{ name: string }>): boolean =>
  (programSections as readonly string[]).includes(entry.name);

/**
 * Rules V2 to V15 on a table header and the body it describes. The artifact reader calls this on the table nested in
 * a `TPA0` container after its own V1 (face-table-v1.md § 14, G2 ruling 17, D20); `readFaceTable` calls it for `TFT1`.
 *
 * @param bytes - The container bytes.
 * @param header - The table header: checked here against § 3's shape.
 * @param bodyOffset - The body's byte offset in `bytes`.
 * @param options - Validation options.
 * @returns The table, or the issues in report order.
 * @public
 */
// oxlint-disable-next-line max-params -- Bytes, header, body offset and options mirror readFaceTable's split.
export function readFaceTableBody(
  bytes: Uint8Array<ArrayBuffer>,
  header: unknown,
  bodyOffset: number,
  options: ValidateOptions = {},
): Read<FaceTable> {
  return readTableBody(bytes, header, bodyOffset, options, false);
}

/**
 * {@link readFaceTableBody}, also admitting the program sections of a `TPA0` artifact when `program` is set: then all
 * six are required, top-level and outside both blocks (parametric-v0.md § 2).
 *
 * @param bytes - The container bytes.
 * @param header - The table header.
 * @param bodyOffset - The body's byte offset in `bytes`.
 * @param options - Validation options.
 * @param program - Whether the body holds the program sections.
 * @returns The table, or the issues in report order.
 */
// oxlint-disable-next-line max-params -- readFaceTableBody's four, and whether program sections follow.
export function readTableBody(
  bytes: Uint8Array<ArrayBuffer>,
  header: unknown,
  bodyOffset: number,
  options: ValidateOptions,
  program: boolean,
): Read<FaceTable> {
  if (!isObject(header)) {
    return toRead(undefined as unknown as FaceTable, [
      { code: 'TABLE_HEADER_INVALID', rule: 1, message: 'the table header is not an object' },
    ]);
  }
  const { format } = header;
  if (format !== faceTableFormat) {
    const version = typeof format === 'string' && format.startsWith('tau.face-table/');
    return toRead(undefined as unknown as FaceTable, [
      {
        code: version ? 'TABLE_VERSION_UNSUPPORTED' : 'TABLE_HEADER_INVALID',
        rule: 1,
        message: `table format ${JSON.stringify(format)}`,
      },
    ]);
  }
  const problems = headerShapeProblems(header);
  if (problems.length > 0) {
    return toRead(undefined as unknown as FaceTable, [
      { code: 'TABLE_HEADER_INVALID', rule: 1, message: problems.join('; ') },
    ]);
  }
  const typed = header as FaceTableHeader;
  const issues: TableIssue[] = [...checkHeaderRules(typed)];
  const directory = checkSectionDirectory(typed, bytes.subarray(bodyOffset), program);
  if (directory.length > 0) {
    return toRead(undefined as unknown as FaceTable, [...issues, ...directory]);
  }
  const table = createFaceTable(bytes, typed, bodyOffset);
  if (options.trusted) {
    return toRead(table, issues);
  }
  const sections = [...checkWordDirectory(table), ...checkLimits(table)];
  if (sections.length > 0) {
    return toRead(undefined as unknown as FaceTable, [...issues, ...sections]);
  }
  issues.push(...checkTableRules(table, options));
  return toRead(table, issues);
}

const nonEmpty = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
const finiteNonNegative = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The rules that read only the header: V6 (scheme), V7 (frame), V11, V13 (components). */
// oxlint-disable-next-line complexity -- One check a header field.
const checkHeaderRules = (header: FaceTableHeader): TableIssue[] => {
  const issues: TableIssue[] = [];
  // The header is parsed JSON typed as trusted; read its literal fields as unknown values.
  const ids: Readonly<Record<string, unknown>> = header.ids;
  if (ids['scheme'] !== 'tau-cad-topology' || typeof ids['complete'] !== 'boolean') {
    issues.push({ code: 'TABLE_IDS_INVALID', rule: 6, message: `ids ${JSON.stringify(header.ids)}` });
  }
  const frame: Readonly<Record<string, unknown>> = header.frame;
  if (frame['length'] !== 'mm' || frame['up'] !== '+z' || frame['handedness'] !== 'right') {
    issues.push({ code: 'TABLE_FRAME_INVALID', rule: 7, message: `frame ${JSON.stringify(frame)}` });
  }
  for (const key of ['kernel', 'kernelVersion', 'extractor', 'extractorVersion'] as const) {
    if (!nonEmpty(header.build[key])) {
      issues.push({ code: 'TABLE_BUILD_MISSING', rule: 11, message: `build.${key} is empty or absent` });
    }
  }
  for (const key of ['surfaceFit', 'trimApproximation'] as const) {
    if (!finiteNonNegative(header.tolerance[key])) {
      issues.push({
        code: 'TABLE_TOLERANCE_INVALID',
        rule: 11,
        message: `tolerance.${key} is ${String(header.tolerance[key])}`,
      });
    }
  }
  const edge = header.tolerance.edge as unknown;
  if (header.blocks.lines) {
    if (!isObject(edge) || !finiteNonNegative(edge['linear']) || !finiteNonNegative(edge['angular'])) {
      issues.push({ code: 'TABLE_TOLERANCE_INVALID', rule: 11, message: 'a lines block without tolerance.edge' });
    }
  } else if (edge !== null) {
    issues.push({ code: 'TABLE_TOLERANCE_INVALID', rule: 11, message: 'tolerance.edge without a lines block' });
  }
  for (const [part, meta] of header.parts.entries()) {
    if (
      !nonEmpty(meta.componentId) ||
      !nonEmpty(meta.selector) ||
      typeof meta.closed !== 'boolean' ||
      typeof meta.name !== 'string'
    ) {
      issues.push({
        code: 'TABLE_COMPONENT_INVALID',
        rule: 13,
        message: 'name, componentId, selector or closed',
        part,
      });
    }
  }
  for (const [index, instance] of header.instances.entries()) {
    if (
      (instance.componentId !== undefined && !nonEmpty(instance.componentId)) ||
      (instance.name !== undefined && typeof instance.name !== 'string')
    ) {
      issues.push({ code: 'TABLE_COMPONENT_INVALID', rule: 13, message: `instance ${index} componentId or name` });
    }
  }
  return issues;
};

/** The rules that read sections: V4 to V10 and V13 to V15. */
const checkTableRules = (table: FaceTable, options: ValidateOptions): TableIssue[] => {
  const issues: TableIssue[] = [];
  const materialCount = table.words(-1, 'materials').length / recordWords.material;
  issues.push(...checkIds(table), ...checkMaterials(table, materialCount));
  const operands = checkInstances(table, materialCount, issues);
  for (let part = 0; part < table.header.parts.length; part++) {
    issues.push(...checkPartRecords(table, part, { strict: options.strict === true, materialCount }));
  }
  if (table.header.booleans !== undefined || operands.length > 0) {
    issues.push(...checkBooleans(table, operands));
  }
  const structure = structureSignature(table);
  if (structure !== table.header.structure) {
    issues.push({
      code: 'TABLE_STRUCTURE_MISMATCH',
      rule: 4,
      message: `structure ${table.header.structure}, recomputed ${structure}`,
    });
  }
  return issues;
};

/** V6: id sections present exactly when `ids.complete` is false, one entry an ordinal, every id at least −1. */
const checkIds = (table: FaceTable): TableIssue[] => {
  const { header } = table;
  const issues: TableIssue[] = [];
  const listed = (name: string, part: number): boolean =>
    header.sections.some((entry) => entry.name === name && entry.part === part);
  for (const [part, meta] of header.parts.entries()) {
    for (const [name, count] of [
      ['faceIds', meta.counts.faces],
      ['edgeIds', meta.counts.edges],
    ] as const) {
      const present = listed(name, part);
      if (header.ids.complete) {
        if (present) {
          issues.push({
            code: 'TABLE_IDS_INVALID',
            rule: 6,
            message: `${name} with ids.complete true`,
            part,
            section: name,
          });
        }
        continue;
      }
      if (!present) {
        issues.push({
          code: 'TABLE_IDS_MISSING',
          rule: 6,
          message: `${name} absent with ids.complete false`,
          part,
          section: name,
        });
        continue;
      }
      const ids = new Int32Array(
        table.words(part, name).buffer,
        table.words(part, name).byteOffset,
        table.words(part, name).length,
      );
      if (ids.length !== count || ids.some((id) => id < -1)) {
        issues.push({
          code: 'TABLE_IDS_INVALID',
          rule: 6,
          message: `${name} has ${ids.length} entries for ${count} ordinals, or an id below −1`,
          part,
          section: name,
        });
      }
    }
  }
  return issues;
};

/** V9 and V13 on materials: finite words, opacity in [0, 1], flag and reserved bits. */
const checkMaterials = (table: FaceTable, materialCount: number): TableIssue[] => {
  const words = table.words(-1, 'materials');
  const floats = table.floats(-1, 'materials');
  const issues: TableIssue[] = [];
  for (let material = 0; material < materialCount; material++) {
    const base = material * recordWords.material;
    const at = { section: 'materials', word: base };
    if (!floats.subarray(base, base + 6).every((value) => Number.isFinite(value))) {
      issues.push({ code: 'TABLE_NONFINITE', rule: 9, message: `material ${material}`, ...at });
      continue;
    }
    if ((words[base + 6]! & ~materialAuthoredFlag) !== 0 || words[base + 7] !== 0) {
      issues.push({
        code: 'TABLE_RESERVED_NONZERO',
        rule: 9,
        message: `material ${material} flag bits or word 7`,
        ...at,
      });
    }
    const opacity = floats[base + 3]!;
    if (!(opacity >= 0 && opacity <= 1)) {
      issues.push({
        code: 'TABLE_MATERIAL_INVALID',
        rule: 13,
        message: `material ${material} opacity ${opacity}`,
        ...at,
      });
    }
  }
  for (const [part, meta] of table.header.parts.entries()) {
    if (!Number.isSafeInteger(meta.material) || meta.material < 0 || meta.material >= materialCount) {
      issues.push({
        code: 'TABLE_MATERIAL_INVALID',
        rule: 13,
        message: `part material ${meta.material} of ${materialCount}`,
        part,
      });
    }
  }
  return issues;
};

/** V13 and V7 on instances; returns the operand instances. */
const checkInstances = (table: FaceTable, materialCount: number, issues: TableIssue[]): number[] => {
  const { header } = table;
  const words = table.words(-1, 'instances');
  const floats = table.floats(-1, 'instances');
  const operands: number[] = [];
  for (let instance = 0; instance < header.instances.length; instance++) {
    const base = instance * recordWords.instance;
    const at = { section: 'instances', word: base };
    const part = words[base]!;
    const flags = words[base + 1]!;
    const material = words[base + 2]!;
    if (part >= header.parts.length || header.instances[instance]!.part !== part) {
      issues.push({
        code: 'TABLE_INSTANCE_INVALID',
        rule: 13,
        message: `instance ${instance} names part ${part}`,
        ...at,
      });
    }
    if ((flags & ~(instanceFlag.hidden | instanceFlag.operand)) !== 0 || words[base + 3] !== 0) {
      issues.push({
        code: 'TABLE_RESERVED_NONZERO',
        rule: 9,
        message: `instance ${instance} flag bits or word 3`,
        ...at,
      });
    }
    if ((flags & instanceFlag.operand) !== 0) {
      operands.push(instance);
    }
    if (material !== none && material >= materialCount) {
      issues.push({
        code: 'TABLE_MATERIAL_INVALID',
        rule: 13,
        message: `instance ${instance} material ${material}`,
        ...at,
      });
    }
    const transform = floats.subarray(base + 4, base + 16);
    if (!transform.every((value) => Number.isFinite(value))) {
      issues.push({ code: 'TABLE_NONFINITE', rule: 9, message: `instance ${instance} transform`, ...at });
      continue;
    }
    // oxlint-disable-next-line unicorn-js/prevent-abbreviations -- Matrix entries a to k, as in the determinant formula.
    const [a, b, c, d, e, f, g, h, k] = transform;
    const determinant = a! * (e! * k! - f! * h!) - d! * (b! * k! - c! * h!) + g! * (b! * f! - c! * e!);
    if (!(determinant > 0)) {
      issues.push({
        code: 'TABLE_FRAME_INVALID',
        rule: 7,
        message: `instance ${instance} determinant ${determinant}`,
        ...at,
      });
    }
  }
  return operands;
};

/** V14: the `booleans` sidecar (face-table-v1.md § 7.3). */
// oxlint-disable-next-line max-lines-per-function, complexity -- The rules of § 7.3 in order.
const checkBooleans = (table: FaceTable, operands: readonly number[]): TableIssue[] => {
  const { header } = table;
  const issues: TableIssue[] = [];
  const bad = (message: string): void => {
    issues.push({ code: 'TABLE_BOOLEAN_TREE_INVALID', rule: 14, message, section: 'booleans' });
  };
  if (!header.booleans) {
    bad(`operand instances ${operands.join(', ')} without a booleans section`);
    return issues;
  }
  const words = table.words(-1, 'booleans');
  const floats = table.floats(-1, 'booleans');
  const treeCount = words[0] ?? 0;
  const postfixWords = words[1] ?? 0;
  const head = recordWords.booleanHead + recordWords.booleanTree * treeCount;
  if (words.length < recordWords.booleanHead || words.length !== head + postfixWords) {
    bad(`${words.length} words for ${treeCount} trees and ${postfixWords} postfix words`);
    return issues;
  }
  if (words[2] !== 0 || words[3] !== 0) {
    issues.push({
      code: 'TABLE_RESERVED_NONZERO',
      rule: 9,
      message: 'booleans words 2 and 3',
      section: 'booleans',
      word: 2,
    });
  }
  if (treeCount !== header.booleans.trees.length) {
    bad(`${treeCount} trees, the header lists ${header.booleans.trees.length}`);
  }
  const operandSet = new Set(operands);
  const leafTree = new Map<number, number>();
  let cursor = head;
  for (const [tree, postfix] of booleanTreesOf(words).entries()) {
    const at = recordWords.booleanHead + recordWords.booleanTree * tree;
    const eps = floats[at + 2]!;
    if (words[at] !== cursor || words[at] + words[at + 1]! > words.length || !(eps >= 0) || !Number.isFinite(eps)) {
      bad(`tree ${tree}: offset, length or eps`);
      continue;
    }
    if (words[at + 3] !== 0) {
      issues.push({
        code: 'TABLE_RESERVED_NONZERO',
        rule: 9,
        message: `tree ${tree} flags`,
        section: 'booleans',
        word: at + 3,
      });
    }
    cursor += postfix.length;
    let depth = 0;
    let leaves = 0;
    for (const [index, value] of postfix.entries()) {
      if (value >= 0) {
        depth++;
        leaves++;
        if (!operandSet.has(value)) {
          bad(`tree ${tree} leaf ${value} is not an operand instance`);
        }
        if (leafTree.has(value)) {
          bad(`instance ${value} is a leaf twice`);
        }
        leafTree.set(value, tree);
      } else if (value === booleanOperator.halfSpace) {
        depth++;
      } else if (value >= booleanOperator.intersect) {
        depth--;
        if (depth < 1) {
          bad(`tree ${tree} underflows at word ${index}`);
          break;
        }
      } else {
        bad(`tree ${tree} has operator ${value}`);
        break;
      }
    }
    if (depth !== 1) {
      bad(`tree ${tree} ends at depth ${depth}`);
    }
    if (leaves > faceTableLimits.booleanLeaves) {
      issues.push({
        code: 'TABLE_BOOLEAN_LIMIT',
        rule: 14,
        message: `tree ${tree} has ${leaves} leaves`,
        section: 'booleans',
      });
    }
  }
  for (const operand of operands) {
    if (!leafTree.has(operand)) {
      bad(`operand instance ${operand} is in no tree`);
    }
  }
  const headerLeaves = new Set(header.booleans.leaves.map((leaf) => leaf.instance));
  if (
    headerLeaves.size !== header.booleans.leaves.length ||
    headerLeaves.size !== leafTree.size ||
    [...leafTree.keys()].some((leaf) => !headerLeaves.has(leaf))
  ) {
    bad("the header's leaves differ from the trees' leaves");
  }
  const replaced = new Set<number>();
  for (const [tree, entry] of header.booleans.trees.entries()) {
    for (const instance of entry.replaces) {
      if (instance >= header.instances.length || operandSet.has(instance) || replaced.has(instance)) {
        bad(`tree ${tree} replaces instance ${instance}`);
      }
      replaced.add(instance);
    }
  }
  return issues;
};
