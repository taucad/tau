import type { FieldTextureFormat, FieldVector } from '@taucad/field-core';

import { blankComments, braceDepths, createLocator } from '#scan.js';
import type { Position } from '#scan.js';

/** A problem in the author's entry file, before linking. */
export type SourceProblem = Readonly<{ message: string; position: Position; code?: 'RESOURCE_LIMIT' }>;

/** The WGSL types a parameter may have (contract section 4.1). */
export type ParameterType = 'f32' | 'i32' | 'u32' | 'bool';

/** One `override` the entry declares as a parameter. */
export type SourceParameter = Readonly<{
  name: string;
  type: ParameterType;
  default: number | boolean;
  description?: string;
  minimum?: number;
  maximum?: number;
  step?: number;
  unit?: string;
  label?: string;
  line: number;
}>;

/** One `// @texture` line. `file` is relative to the entry file. */
export type SourceTexture = Readonly<{
  name: string;
  file: string;
  /** Texels along x, y and z (1 for `2d`), and the dimension the size names; a PNG's own size when absent. */
  size?: FieldVector;
  dimension?: '2d' | '3d';
  format?: FieldTextureFormat;
  filter: 'nearest' | 'linear';
  address: 'repeat' | 'mirror' | 'clamp';
  line: number;
}>;

/** The `// @time` override. */
export type SourceClock = Readonly<{ name: string; default: number; loop?: number; line: number }>;

/** What the entry file declares, read from its text alone. */
export type SourceDeclarations = Readonly<{
  parameters: readonly SourceParameter[];
  textures: readonly SourceTexture[];
  clock: SourceClock | undefined;
  bounds: Readonly<{ min: FieldVector; max: FieldVector }> | undefined;
  stepScale: number;
  problems: readonly SourceProblem[];
}>;

const parameterTypes = new Set<string>(['f32', 'i32', 'u32', 'bool']);
const textureFormats = new Set<string>(['r8unorm', 'rgba8unorm', 'rgba8unorm-srgb', 'r16float', 'rgba16float']);
const overrideLine = /^override\s+([A-Za-z_]\w*)\s*(?::\s*([A-Za-z_][\w<>]*))?\s*(?:=\s*([^;]*))?;\s*$/u;
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

/** A WGSL literal's value and the type it implies: `40.0` is `f32`, `4` is `i32`, `true` is `bool`. */
const readLiteral = (text: string): Readonly<{ value: number | boolean; type: ParameterType }> | undefined => {
  const literal = text.trim();
  if (literal === 'true' || literal === 'false') {
    return { value: literal === 'true', type: 'bool' };
  }
  const suffix = /^(.*?)([fhiu])?$/u.exec(literal);
  const body = suffix?.[1] ?? literal;
  if (!number.test(body)) {
    return undefined;
  }
  const value = Number(body);
  const type: ParameterType =
    suffix?.[2] === 'u'
      ? 'u32'
      : suffix?.[2] === 'i'
        ? 'i32'
        : suffix?.[2] === 'f' || /[.eE]/u.test(body)
          ? 'f32'
          : 'i32';
  return { value, type };
};

/** `key=value` pairs of a `@param`, `@texture` or `@time` line; values end at whitespace. */
const readPairs = (text: string): Map<string, string> =>
  new Map([...text.matchAll(/([A-Za-z_]\w*)=(\S+)/gu)].map((match) => [match[1]!, match[2]!] as const));

const readVector = (text: string): FieldVector | undefined => {
  const parts = text.split(',').map((part) => Number(part.trim()));
  return parts.length === 3 && parts.every((part) => Number.isFinite(part))
    ? [parts[0]!, parts[1]!, parts[2]!]
    : undefined;
};

/**
 * Read the declarations of a raw `.wgsl` entry file (contract section 4): parameters (`override` with optional
 * `// @param` lines), textures (`// @texture`), the clock (`// @time`), `bounds_min`/`bounds_max` and `step_scale`.
 * Everything is read from the entry's text alone, before linking; problems carry the author's line and column.
 *
 * @param source - The entry file's text.
 * @returns The declarations and every problem found.
 */
export function readDeclarations(source: string): SourceDeclarations {
  const lines = source.split('\n');
  const blanked = blankComments(source);
  const depths = braceDepths(blanked);
  const locate = createLocator(source);
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const text of lines) {
    lineOffsets.push(offset);
    offset += text.length + 1;
  }
  const problems: SourceProblem[] = [];
  const parameters: SourceParameter[] = [];
  const textures: SourceTexture[] = [];
  let clock: SourceClock | undefined;
  const at = (line: number, column = 1): Position => ({ line, column });

  /** The `//` lines directly above line `index` (0-based), nearest last. */
  const commentAbove = (index: number): string[] => {
    const comments: string[] = [];
    for (let above = index - 1; above >= 0; above -= 1) {
      const text = lines[above]!.trim();
      if (!text.startsWith('//')) {
        break;
      }
      comments.unshift(text.replace(/^\/\/\/?\s?/u, ''));
    }
    return comments;
  };

  for (const [index, raw] of lines.entries()) {
    const text = raw.trim();
    const line = index + 1;
    const moduleScope = depths[lineOffsets[index]!] === 0;

    const textureMatch = /^\/\/\s*@texture\b(.*)$/u.exec(text);
    if (textureMatch && moduleScope) {
      const [, rest = ''] = textureMatch;
      const name = /^\s+([A-Za-z_]\w*)/u.exec(rest)?.[1];
      const pairs = readPairs(rest);
      const column = raw.indexOf('@texture') + 1;
      const file = pairs.get('file');
      const sizeText = pairs.get('size');
      const sides = sizeText?.split('x').map(Number);
      const size: FieldVector | undefined =
        sides && (sides.length === 2 || sides.length === 3) && sides.every((side) => Number.isInteger(side) && side > 0)
          ? [sides[0]!, sides[1]!, sides[2] ?? 1]
          : undefined;
      const format = pairs.get('format');
      const filter = pairs.get('filter') ?? 'linear';
      const address = pairs.get('address') ?? 'repeat';
      const issue = (message: string): void => {
        problems.push({ message, position: at(line, column) });
      };
      if (name === undefined) {
        issue('A @texture line starts with the texture name: "// @texture <name> file=<path> ...".');
      } else if (file === undefined) {
        issue(`Texture "${name}" needs file=<path>, relative to this file.`);
      } else if (sizeText !== undefined && size === undefined) {
        issue(`Texture "${name}": size must be WxH or WxHxD texels, for example size=64x64x64.`);
      } else if (format !== undefined && !textureFormats.has(format)) {
        issue(
          `Texture "${name}": format must be r8unorm, rgba8unorm, rgba8unorm-srgb, r16float or rgba16float; found "${format}".`,
        );
      } else if (filter !== 'linear' && filter !== 'nearest') {
        issue(`Texture "${name}": filter must be linear or nearest; found "${filter}".`);
      } else if (address !== 'repeat' && address !== 'mirror' && address !== 'clamp') {
        issue(`Texture "${name}": address must be repeat, mirror or clamp; found "${address}".`);
      } else if (textures.some((texture) => texture.name === name)) {
        issue(`Texture "${name}" is declared twice.`);
      } else {
        textures.push({
          name,
          file,
          ...(size === undefined ? {} : { size, dimension: sides?.length === 3 ? '3d' : '2d' }),
          ...(format === undefined ? {} : { format: format as FieldTextureFormat }),
          filter,
          address,
          line,
        });
      }
      continue;
    }

    const blankedLine = blanked.slice(lineOffsets[index], lineOffsets[index]! + raw.length).trim();
    if (!blankedLine.startsWith('override') || !moduleScope) {
      continue;
    }
    if (/@id\s*\(/u.test(raw)) {
      problems.push({
        message: 'A parameter takes no @id(...): Tau binds it by name.',
        position: at(line, raw.indexOf('@id') + 1),
      });
      continue;
    }
    const match = overrideLine.exec(blankedLine);
    const column = raw.indexOf('override') + 1;
    if (!match) {
      problems.push({
        message: 'Declare a parameter on one line: "override width: f32 = 60.0;".',
        position: at(line, column),
      });
      continue;
    }
    const [, name = '', declared, initialiser] = match;
    if (initialiser === undefined || initialiser.trim() === '') {
      problems.push({
        message: `Parameter "${name}" needs a literal default: "override ${name}: f32 = 1.0;".`,
        position: at(line, column),
      });
      continue;
    }
    const literal = readLiteral(initialiser);
    if (literal === undefined) {
      problems.push({
        message: `Parameter "${name}" needs a literal default (a number or true/false), not "${initialiser.trim()}".`,
        position: at(line, raw.indexOf(initialiser.trim()) + 1),
      });
      continue;
    }
    const type = (declared ?? literal.type) as ParameterType;
    if (!parameterTypes.has(type)) {
      problems.push({
        message: `Parameter "${name}" has type ${type}; a parameter is f32, i32, u32 or bool.`,
        position: at(line, raw.indexOf(type) + 1),
      });
      continue;
    }
    if ((type === 'bool') !== (typeof literal.value === 'boolean')) {
      problems.push({
        message: `Parameter "${name}" is ${type}, and its default ${initialiser.trim()} is not.`,
        position: at(line, column),
      });
      continue;
    }
    const comments = commentAbove(index);
    const timeLine = comments.find((comment) => comment.startsWith('@time'));
    if (timeLine !== undefined) {
      const loopText = readPairs(timeLine).get('loop');
      const loop = loopText === undefined ? undefined : Number(loopText);
      if (type !== 'f32') {
        problems.push({ message: `The clock "${name}" must be f32 seconds.`, position: at(line, column) });
      } else if (clock !== undefined) {
        problems.push({ message: 'A model has at most one @time clock.', position: at(line, column) });
      } else if (loop !== undefined && !(Number.isFinite(loop) && loop > 0)) {
        problems.push({
          message: `The clock's loop must be a number of seconds above 0; found "${loopText ?? ''}".`,
          position: at(line - 1, 1),
        });
      } else {
        clock = {
          name,
          default: literal.value as number,
          ...(loop === undefined ? {} : { loop }),
          line,
        };
      }
      continue;
    }
    const parameterLine = comments.find((comment) => comment.startsWith('@param'));
    const pairs = parameterLine === undefined ? new Map<string, string>() : readPairs(parameterLine);
    const description = comments
      .filter((comment) => !comment.startsWith('@'))
      .join(' ')
      .trim();
    const numeric = (key: string): number | undefined => {
      const value = pairs.get(key);
      if (value === undefined) {
        return undefined;
      }
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) {
        problems.push({
          message: `@param ${key} of "${name}" must be a number; found "${value}".`,
          position: at(line - 1, 1),
        });
        return undefined;
      }
      return parsed;
    };
    const minimum = numeric('min');
    const maximum = numeric('max');
    const step = numeric('step');
    const unit = pairs.get('unit');
    const label = pairs.get('label');
    parameters.push({
      name,
      type,
      default: literal.value,
      ...(description === '' ? {} : { description }),
      ...(minimum === undefined ? {} : { minimum }),
      ...(maximum === undefined ? {} : { maximum }),
      ...(step === undefined ? {} : { step }),
      ...(unit === undefined ? {} : { unit }),
      ...(label === undefined ? {} : { label: label.replaceAll('_', ' ') }),
      line,
    });
  }

  const readConst = (name: string): Readonly<{ text: string; offset: number }> | undefined => {
    const match = new RegExp(`\\bconst\\s+${name}\\s*(?::\\s*[\\w<>]+)?\\s*=\\s*([^;]*);`, 'u').exec(blanked);
    return match && depths[match.index] === 0 ? { text: match[1]!.trim(), offset: match.index } : undefined;
  };
  const readBoundsVector = (name: string): FieldVector | undefined => {
    const found = readConst(name);
    if (found === undefined) {
      problems.push({
        message: `Declare "const ${name} = vec3f(x, y, z);" with literal millimetres: the box must contain the surface for every parameter value.`,
        position: at(1),
      });
      return undefined;
    }
    const vector = /^vec3(?:f|<f32>)?\s*\(([^)]*)\)$/u.exec(found.text);
    const value = vector ? readVector(vector[1]!.replaceAll(/(\d)f\b/gu, '$1')) : undefined;
    if (value === undefined) {
      problems.push({
        message: `"${name}" must be vec3f with three literal numbers, for example vec3f(-10.0, -10.0, -10.0).`,
        position: locate(found.offset),
      });
    }
    return value;
  };
  const minimum = readBoundsVector('bounds_min');
  const maximum = readBoundsVector('bounds_max');
  let bounds: SourceDeclarations['bounds'];
  if (minimum && maximum) {
    if (minimum.every((value, axis) => value < maximum[axis]!)) {
      bounds = { min: minimum, max: maximum };
    } else {
      problems.push({
        message: 'bounds_min must be below bounds_max on every axis.',
        position: locate(readConst('bounds_min')!.offset),
      });
    }
  }
  let stepScale = 1;
  const declaredScale = readConst('step_scale');
  if (declaredScale !== undefined) {
    const literal = readLiteral(declaredScale.text);
    if (literal === undefined || typeof literal.value !== 'number' || !(literal.value > 0 && literal.value <= 1)) {
      problems.push({
        message: `step_scale must be a literal in (0, 1]; found "${declaredScale.text}".`,
        position: locate(declaredScale.offset),
      });
    } else {
      stepScale = literal.value;
    }
  }
  return { parameters, textures, clock, bounds, stepScale, problems };
}
