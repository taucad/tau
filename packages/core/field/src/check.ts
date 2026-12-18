import { base64DecodedLength } from '#base64.js';
import type { FieldProgram, FieldTextureFormat, FieldUniformType } from '#field-program.js';
import { fieldFeatures, fieldLimits, fieldTexelBytes, reservedFieldFeatures } from '#field-program.js';
import { computeFieldModuleHash, computeFieldTextureHash, computeFieldValuesHash } from '#hash.js';
import { fieldUniformComponents, layoutFieldUniforms } from '#layout.js';
import { decodeFieldTexels } from '#texels.js';

/** One reason an envelope is refused, at a JSON pointer into it. @public */
export type FieldProgramIssue = Readonly<{ path: string; message: string }>;

/** Thrown by `parseFieldProgram` with every issue found. @public */
export class FieldProgramError extends TypeError {
  public readonly issues: readonly FieldProgramIssue[];

  public constructor(issues: readonly FieldProgramIssue[]) {
    super(
      `Invalid field program: ${issues
        .slice(0, 3)
        .map((issue) => `${issue.path || '/'} ${issue.message}`)
        .join('; ')}${issues.length > 3 ? ` (and ${String(issues.length - 3)} more)` : ''}`,
    );
    this.name = 'FieldProgramError';
    this.issues = issues;
  }
}

const identifier = /^[A-Za-z_][\w]*$/u;
const hashPattern = /^sha256:[\da-f]{64}$/u;
const uniformTypes = new Set<string>(['f32', 'i32', 'u32', 'bool', 'vec2f', 'vec3f', 'vec4f']);
const textureFormats = new Set(Object.keys(fieldTexelBytes));
const knownFeatures = new Set<string>(fieldFeatures);
const reservedFeatures = new Set<string>(reservedFieldFeatures);
const encoder = new TextEncoder();

type UnknownRecord = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPositiveInteger = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isVector = (value: unknown): value is readonly [number, number, number] =>
  Array.isArray(value) && value.length === 3 && value.every((component) => isFiniteNumber(component));

/** Collects issues while walking an untrusted envelope. */
class Checker {
  public readonly issues: FieldProgramIssue[] = [];

  public fail(path: string, message: string): false {
    this.issues.push({ path, message });
    return false;
  }

  public record(value: unknown, path: string): value is UnknownRecord {
    return isRecord(value) || this.fail(path, 'must be an object');
  }

  public name(value: unknown, path: string): value is string {
    return (typeof value === 'string' && identifier.test(value)) || this.fail(path, 'must be a WGSL identifier');
  }

  public hash(value: unknown, path: string): void {
    if (typeof value !== 'string' || !hashPattern.test(value)) {
      this.fail(path, 'must be "sha256:" and 64 lowercase hex digits');
    }
  }

  public oneOf(value: unknown, path: string, allowed: readonly string[]): void {
    if (typeof value !== 'string' || !allowed.includes(value)) {
      this.fail(path, `must be one of ${allowed.map((entry) => `"${entry}"`).join(', ')}`);
    }
  }
}

const checkValue = (check: Checker, slot: Readonly<{ value: unknown; type: FieldUniformType; path: string }>): void => {
  const { value, type, path } = slot;
  if (type === 'bool') {
    if (typeof value !== 'boolean') {
      check.fail(path, 'must be a boolean for a bool slot');
    }
    return;
  }
  const components = fieldUniformComponents(type);
  if (components === 1) {
    if (!isFiniteNumber(value) || (type !== 'f32' && !Number.isInteger(value))) {
      check.fail(path, `must be a finite ${type === 'f32' ? 'number' : 'integer'} for a ${type} slot`);
    } else if (type === 'u32' && value < 0) {
      check.fail(path, 'must not be negative for a u32 slot');
    }
    return;
  }
  if (!Array.isArray(value) || value.length !== components || !value.every((entry) => isFiniteNumber(entry))) {
    check.fail(path, `must be ${String(components)} finite numbers for a ${type} slot`);
  }
};

const checkModule = (check: Checker, module: unknown): void => {
  if (!check.record(module, '/module')) {
    return;
  }
  if (typeof module['code'] !== 'string' || module['code'].length === 0) {
    check.fail('/module/code', 'must be nonempty WGSL text');
  } else if (encoder.encode(module['code']).length > fieldLimits.moduleBytes) {
    check.fail('/module/code', `exceeds ${String(fieldLimits.moduleBytes)} bytes`);
  }
  const { entries } = module;
  if (check.record(entries, '/module/entries')) {
    check.name(entries['field'], '/module/entries/field');
    for (const key of ['material', 'gradient'] as const) {
      if (entries[key] !== undefined) {
        check.name(entries[key], `/module/entries/${key}`);
      }
    }
  }
  check.hash(module['hash'], '/module/hash');
};

const checkUniforms = (check: Checker, uniforms: unknown): void => {
  if (!check.record(uniforms, '/uniforms')) {
    return;
  }
  const { members, values } = uniforms;
  if (!Array.isArray(members)) {
    check.fail('/uniforms/members', 'must be an array');
    return;
  }
  if (members.length > fieldLimits.uniformMembers) {
    check.fail('/uniforms/members', `has more than ${String(fieldLimits.uniformMembers)} slots`);
    return;
  }
  const slots: Array<{ name: string; type: FieldUniformType }> = [];
  const names = new Set<string>();
  for (const [index, member] of members.entries()) {
    const path = `/uniforms/members/${String(index)}`;
    if (!check.record(member, path)) {
      continue;
    }
    const valid = check.name(member['name'], `${path}/name`);
    if (valid && names.has(member['name'] as string)) {
      check.fail(`${path}/name`, 'repeats another slot name');
    }
    if (typeof member['type'] !== 'string' || !uniformTypes.has(member['type'])) {
      check.fail(`${path}/type`, 'must be a field uniform type');
    } else if (valid) {
      names.add(member['name'] as string);
      slots.push({ name: member['name'] as string, type: member['type'] as FieldUniformType });
    }
    if (typeof member['pointer'] !== 'string' || !member['pointer'].startsWith('/')) {
      check.fail(`${path}/pointer`, 'must be a JSON pointer');
    }
    if (!isFiniteNumber(member['scale']) || member['scale'] === 0) {
      check.fail(`${path}/scale`, 'must be a finite nonzero number');
    }
  }
  if (slots.length !== members.length) {
    return;
  }
  const layout = layoutFieldUniforms(slots);
  for (const [index, expected] of layout.members.entries()) {
    const member = members[index] as UnknownRecord;
    if (member['offset'] !== expected.offset || member['size'] !== expected.size) {
      check.fail(
        `/uniforms/members/${String(index)}`,
        `must have offset ${String(expected.offset)} and size ${String(expected.size)} by the WGSL uniform layout`,
      );
    }
  }
  if (uniforms['byteLength'] !== layout.byteLength) {
    check.fail('/uniforms/byteLength', `must be ${String(layout.byteLength)} by the WGSL uniform layout`);
  } else if (layout.byteLength > fieldLimits.uniformBytes) {
    check.fail('/uniforms/byteLength', `exceeds ${String(fieldLimits.uniformBytes)} bytes`);
  }
  if (check.record(values, '/uniforms/values')) {
    const keys = Object.keys(values);
    if (keys.length !== slots.length || keys.some((key, index) => key !== slots[index]!.name)) {
      check.fail('/uniforms/values', 'must hold one value per slot, keyed by slot name in member order');
    }
    for (const slot of slots) {
      if (slot.name in values) {
        checkValue(check, { value: values[slot.name], type: slot.type, path: `/uniforms/values/${slot.name}` });
      }
    }
  }
  check.hash(uniforms['hash'], '/uniforms/hash');
};

const checkGeometry = (check: Checker, program: UnknownRecord): void => {
  const { frame, bounds, distance, parts } = program;
  if (!isRecord(frame) || frame['length'] !== 'mm' || frame['up'] !== '+z') {
    check.fail('/frame', 'must be { "length": "mm", "up": "+z" }');
  }
  if (check.record(bounds, '/bounds')) {
    const { min, max } = bounds;
    if (!isVector(min) || !isVector(max)) {
      check.fail('/bounds', 'min and max must each be three finite numbers');
    } else if (min.some((component, axis) => component > max[axis]!)) {
      check.fail('/bounds', 'min must not exceed max on any axis');
    }
    if (bounds['quality'] !== undefined) {
      check.oneOf(bounds['quality'], '/bounds/quality', ['proven', 'declared']);
    }
  }
  if (check.record(distance, '/distance')) {
    check.oneOf(distance['quality'], '/distance/quality', ['bound', 'unknown']);
    const { stepScale } = distance;
    if (!isFiniteNumber(stepScale) || stepScale <= 0 || stepScale > 1) {
      check.fail('/distance/stepScale', 'must be in (0, 1]');
    }
  }
  if (!Array.isArray(parts) || parts.length !== 1) {
    check.fail('/parts', 'must hold exactly one part in version 0');
  } else if (!isRecord(parts[0]) || typeof parts[0]['id'] !== 'string' || typeof parts[0]['name'] !== 'string') {
    check.fail('/parts/0', 'must be { id, name } strings');
  }
};

const checkTextures = (check: Checker, textures: unknown): void => {
  if (!Array.isArray(textures) || textures.length === 0) {
    check.fail('/textures', 'must be a nonempty array when "textures" is required');
    return;
  }
  if (textures.length > fieldLimits.textures) {
    check.fail('/textures', `has more than ${String(fieldLimits.textures)} textures`);
    return;
  }
  const names = new Set<string>();
  let texelBytes = 0;
  for (const [index, texture] of textures.entries()) {
    const path = `/textures/${String(index)}`;
    if (!check.record(texture, path)) {
      continue;
    }
    if (typeof texture['name'] !== 'string' || texture['name'].length === 0 || names.has(texture['name'])) {
      check.fail(`${path}/name`, 'must be a nonempty name unique in the artifact');
    } else {
      names.add(texture['name']);
    }
    check.oneOf(texture['dimension'], `${path}/dimension`, ['2d', '3d']);
    if (typeof texture['format'] !== 'string' || !textureFormats.has(texture['format'])) {
      check.fail(`${path}/format`, 'must be a field texture format');
    }
    check.oneOf(texture['filter'], `${path}/filter`, ['nearest', 'linear']);
    check.oneOf(texture['address'], `${path}/address`, ['repeat', 'mirror', 'clamp']);
    check.hash(texture['hash'], `${path}/hash`);
    const { size, data } = texture;
    if (!Array.isArray(size) || size.length !== 3 || !size.every((side) => isPositiveInteger(side))) {
      check.fail(`${path}/size`, 'must be three positive integers');
      continue;
    }
    const side = texture['dimension'] === '3d' ? fieldLimits.texture3dSide : fieldLimits.texture2dSide;
    if (texture['dimension'] === '2d' && size[2] !== 1) {
      check.fail(`${path}/size`, 'must have z = 1 for a 2d texture');
    }
    if (size.some((extent) => extent > side)) {
      check.fail(`${path}/size`, `exceeds ${String(side)} texels a side`);
      continue;
    }
    const format = String(texture['format']);
    const texelSize = textureFormats.has(format) ? fieldTexelBytes[format as FieldTextureFormat] : 0;
    const [x, y, z] = size as [number, number, number];
    const expected = x * y * z * texelSize;
    texelBytes += expected;
    // The base64 length is checked against the texel count before anything is decoded or allocated.
    if (typeof data !== 'string' || base64DecodedLength(data) !== expected) {
      check.fail(`${path}/data`, `must be padded base64 of exactly ${String(expected)} bytes`);
    }
  }
  if (texelBytes > fieldLimits.texelBytes) {
    check.fail('/textures', `hold more than ${String(fieldLimits.texelBytes)} texel bytes`);
  }
};

const checkTime = (check: Checker, time: unknown, slotNames: ReadonlySet<string>): void => {
  if (!check.record(time, '/time')) {
    return;
  }
  if (check.name(time['name'], '/time/name') && slotNames.has(time['name'])) {
    check.fail('/time/name', 'must not be a uniform slot');
  }
  if (!isFiniteNumber(time['default']) || time['default'] < 0) {
    check.fail('/time/default', 'must be a finite number of seconds, at least 0');
  }
  if (time['loop'] !== undefined && (!isFiniteNumber(time['loop']) || time['loop'] <= 0)) {
    check.fail('/time/loop', 'must be a positive number of seconds');
  }
};

const checkRequires = (check: Checker, program: UnknownRecord): Set<string> => {
  const { requires } = program;
  const features = new Set<string>();
  if (!Array.isArray(requires) || !requires.every((entry) => typeof entry === 'string')) {
    check.fail('/requires', 'must be an array of feature names');
    return features;
  }
  for (const feature of requires) {
    if (features.has(feature)) {
      check.fail('/requires', `lists "${feature}" twice`);
    } else if (reservedFeatures.has(feature)) {
      check.fail('/requires', `names "${feature}", which is reserved for a later version`);
    } else if (!knownFeatures.has(feature)) {
      check.fail('/requires', `names "${feature}", which version 0 does not define`);
    }
    features.add(feature);
  }
  for (const feature of fieldFeatures) {
    if (features.has(feature) !== (program[feature] !== undefined)) {
      check.fail(`/${feature}`, `must be present exactly when "requires" lists "${feature}"`);
    }
  }
  return features;
};

const checkSources = (check: Checker, sources: unknown): void => {
  if (!Array.isArray(sources)) {
    check.fail('/sources', 'must be an array');
    return;
  }
  for (const [index, span] of sources.entries()) {
    const path = `/sources/${String(index)}`;
    if (
      !isRecord(span) ||
      typeof span['file'] !== 'string' ||
      !isPositiveInteger(span['at']) ||
      !isPositiveInteger(span['line']) ||
      !isPositiveInteger(span['count'])
    ) {
      check.fail(path, 'must be { file, at, line, count } with positive integer lines');
    }
  }
};

/**
 * Every structural issue of a parsed envelope: version, features, limits, layout consistency, value types and
 * texture sizes. It never parses WGSL and never decodes texels; hashes are checked for shape only here, and
 * `parseFieldProgram` recomputes them with `checkFieldProgramHashes`.
 * @public
 */
export function checkFieldProgram(value: unknown): readonly FieldProgramIssue[] {
  const check = new Checker();
  if (!check.record(value, '')) {
    return check.issues;
  }
  if (value['version'] !== 0) {
    check.fail('/version', 'must be 0');
    return check.issues;
  }
  const features = checkRequires(check, value);
  checkModule(check, value['module']);
  checkUniforms(check, value['uniforms']);
  checkGeometry(check, value);
  if (features.has('textures') && value['textures'] !== undefined) {
    checkTextures(check, value['textures']);
  }
  if (features.has('time') && value['time'] !== undefined) {
    const members = isRecord(value['uniforms']) ? value['uniforms']['members'] : undefined;
    const slotNames = new Set(
      Array.isArray(members) ? members.flatMap((member) => (isRecord(member) ? [String(member['name'])] : [])) : [],
    );
    checkTime(check, value['time'], slotNames);
  }
  if (value['sources'] !== undefined) {
    checkSources(check, value['sources']);
  }
  return check.issues;
}

/**
 * Recompute the three identities of a structurally valid program and name each that differs from the envelope's:
 * `module.hash`, `uniforms.hash` and each texture's `hash`. A host adopts by `module.hash` and caches textures by
 * hash, so a stale one would keep an old pipeline or old texels with nothing reported (stage-1 review, bug B6).
 * Costs one SHA-256 over the module text and one over each texture's texels.
 * @public
 */
export function checkFieldProgramHashes(program: FieldProgram): readonly FieldProgramIssue[] {
  const issues: FieldProgramIssue[] = [];
  const stale = (path: string, expected: string): void => {
    issues.push({ path, message: `does not match the program; its content hashes to ${expected}` });
  };
  const moduleHash = computeFieldModuleHash({
    code: program.module.code,
    entries: program.module.entries,
    members: program.uniforms.members,
    textures: program.textures,
    time: program.time,
  });
  if (moduleHash !== program.module.hash) {
    stale('/module/hash', moduleHash);
  }
  const valuesHash = computeFieldValuesHash(program.uniforms.values);
  if (valuesHash !== program.uniforms.hash) {
    stale('/uniforms/hash', valuesHash);
  }
  for (const [index, texture] of (program.textures ?? []).entries()) {
    const textureHash = computeFieldTextureHash(texture, decodeFieldTexels(texture));
    if (textureHash !== texture.hash) {
      stale(`/textures/${String(index)}/hash`, textureHash);
    }
  }
  return issues;
}

/**
 * Parse `Artifact.content` of a field artifact and check its structure and its hashes. Throws `FieldProgramError` (a `TypeError`)
 * listing every issue, so a host reports the envelope as `FIELD_PROGRAM_INVALID` and draws nothing from it.
 * @public
 */
export function parseFieldProgram(content: string): FieldProgram {
  // Nothing is parsed past the cap: a reader must not allocate for an envelope no host could take.
  if (content.length > fieldLimits.envelopeCharacters) {
    throw new FieldProgramError([
      {
        path: '',
        message: `must be at most ${String(fieldLimits.envelopeCharacters)} characters, not ${String(content.length)}`,
      },
    ]);
  }
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new FieldProgramError([{ path: '', message: 'must be JSON text' }]);
  }
  const issues = checkFieldProgram(value);
  if (issues.length > 0) {
    throw new FieldProgramError(issues);
  }
  const program = value as FieldProgram;
  const stale = checkFieldProgramHashes(program);
  if (stale.length > 0) {
    throw new FieldProgramError(stale);
  }
  return program;
}
