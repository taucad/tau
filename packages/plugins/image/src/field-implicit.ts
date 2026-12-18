/**
 * The Tau side of NanoRaster's implicit-surface input: a field envelope (`model/vnd.tau.field+json`, contract v0)
 * becomes NanoRaster's generic `{ implicit }` render source. Everything specific to Tau stops here: the MIME type, the
 * manifest, entry names, the slot layout, parameter pointers, `sources`, hashes, units and the Z-up frame. NanoRaster
 * receives WGSL text, a box, a matrix, named numbers, images and a step cap (blueprint sections 4.6 and 4.11).
 *
 * The module text goes first, unmodified, so NanoRaster's line numbers are the module's. The shim after it declares
 * one `override` per slot component and one for the clock, assigns them to the module's private slots in
 * `tau_bind()`, and defines NanoRaster's `sdf` and `material` over the module's entries, passing NanoRaster's images
 * in `textures` order, each followed by its sampler.
 */

import type * as Nanoraster from 'nanoraster';
import type { FieldBox, FieldProgram, FieldUniform } from '@taucad/field-core';
import { decodeFieldTexels, fieldLimits, fieldMarchProfile, fieldUniformComponents } from '@taucad/field-core';

/**
 * Tau's surface where a module has no `material` entry: the viewer's field grey (linear 0.6, roughness 0.5, not
 * metallic), so a picture matches the workbench. A module's own `material(p)` always wins (blueprint Q18).
 */
export const fieldDefaultMaterial = {
  color: [0.6, 0.6, 0.6],
  roughness: 0.5,
  metallic: 0,
} as const;

/** Prefix of every name the shim declares; `tau_` is reserved for host glue by the contract. */
const overridePrefix = 'tau_o';
/** Outside the slot overrides' `tau_o<index>_` names, so no slot can share it. */
const clockOverride = 'tau_clock';

/**
 * The field frame (millimetres, +Z up, -Y forward) in NanoRaster's glTF scene (metres, +Y up, +Z forward): (x, y, z)
 * mm becomes (x, z, -y) m. Column-major, as a glTF node `matrix`. The meshed `model` view uses the same placement.
 */
export const fieldFrameTransform: readonly number[] = [0.001, 0, 0, 0, 0, 0, -0.001, 0, 0, 0.001, 0, 0, 0, 0, 0, 1];

/** Options of {@link fieldToImplicitSurface}. */
export type FieldImplicitOptions = Readonly<{
  /** The clock value in seconds; `time.default` when absent (every still draws the default). */
  time?: number;
  /** The box rays march inside, in the field frame; the envelope's `bounds` when absent. */
  bounds?: FieldBox;
  /** The step cap; `fieldMarchProfile.maxSteps` (256), the viewer's, when absent. */
  maxSteps?: number;
  /** Texels already decoded, by texture index, so a probe and a picture decode the base64 once. */
  texels?: ReadonlyArray<Uint8Array<ArrayBuffer>>;
}>;

/** A field module that defines a name the shim must define for NanoRaster. */
export class FieldImplicitNameError extends TypeError {
  public constructor(name: string) {
    super(
      `The field module defines "${name}" at module scope, which NanoRaster reserves for the surface it draws; rename it.`,
    );
    this.name = 'FieldImplicitNameError';
  }
}

const wgslNumber = (value: number): string => {
  const text = String(value);
  return /[.e]/u.test(text) ? text : `${text}.0`;
};

/**
 * The override names of one slot: keyed by its member index, so a vector `size` and a scalar `size_0` stay distinct.
 *
 * @param slot - The slot's name and type.
 * @param member - The slot's index in `uniforms.members`.
 * @returns One name per component.
 */
const slotOverrideNames = (slot: Pick<FieldUniform, 'name' | 'type'>, member: number): readonly string[] => {
  const base = `${overridePrefix}${String(member)}_${slot.name}`;
  const components = fieldUniformComponents(slot.type);
  return components === 1 ? [base] : Array.from({ length: components }, (_, index) => `${base}_${String(index)}`);
};

const overrideType = (type: FieldUniform['type']): string =>
  type === 'bool' || type === 'i32' || type === 'u32' ? type : 'f32';

const slotAssignment = (slot: Pick<FieldUniform, 'name' | 'type'>, member: number): string => {
  const names = slotOverrideNames(slot, member);
  return names.length === 1 ? `${slot.name} = ${names[0]!};` : `${slot.name} = ${slot.type}(${names.join(', ')});`;
};

/**
 * The numbers NanoRaster sets as pipeline constants for one slot's value.
 *
 * @param slot - The slot's name and type.
 * @param member - The slot's index in `uniforms.members`.
 * @param value - The slot's current value from the envelope.
 * @returns Each override name with its number.
 */
const slotConstants = (
  slot: Pick<FieldUniform, 'name' | 'type'>,
  member: number,
  value: unknown,
): ReadonlyArray<[string, number]> => {
  const names = slotOverrideNames(slot, member);
  const components = Array.isArray(value) ? (value as readonly unknown[]) : [value];
  return names.map((name, index) => {
    const component = components[index];
    const number = typeof component === 'boolean' ? Number(component) : component;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new TypeError(`Slot "${slot.name}" has no finite value.`);
    }
    return [name, number];
  });
};

/**
 * The module's WGSL with every comment blanked; block comments nest, as WGSL allows.
 *
 * @param code - The module's WGSL.
 * @returns The code outside comments.
 */
const stripComments = (code: string): string => {
  let text = '';
  let depth = 0;
  for (let index = 0; index < code.length; index += 1) {
    const pair = code.slice(index, index + 2);
    if (pair === '/*') {
      depth += 1;
      index += 1;
      text += ' ';
    } else if (depth > 0 && pair === '*/') {
      depth -= 1;
      index += 1;
    } else if (depth > 0) {
      continue;
    } else if (pair === '//') {
      const end = code.indexOf('\n', index);
      index = end === -1 ? code.length : end - 1;
      text += ' ';
    } else {
      text += code[index];
    }
  }
  return text;
};

/**
 * Whether the module declares `name` at module scope: comments are skipped and only declarations outside every
 * brace count, so a local `let material` or a `// fn sdf` comment is not a conflict.
 *
 * @param code - The module's WGSL.
 * @param name - The name NanoRaster reserves.
 * @returns Whether a module-scope declaration takes the name.
 */
const definesAtModuleScope = (code: string, name: string): boolean => {
  const text = stripComments(code);
  const declaration = new RegExp(`^(?:fn|var|let|const|override|struct|alias)(?:\\s*<[^>]*>)?\\s+${name}\\b`, 'u');
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth = Math.max(0, depth - 1);
    } else if (
      depth === 0 &&
      /[a-z]/u.test(character!) &&
      !/[\w.]/u.test(text[index - 1] ?? ' ') &&
      declaration.test(text.slice(index, index + 64 + name.length))
    ) {
      return true;
    }
  }
  return false;
};

/**
 * The texels of every texture of a checked program, decoded from base64 once, in `textures` order.
 *
 * @param program - A program that passed `parseFieldProgram`.
 * @returns Each texture's texels.
 */
export const decodeFieldImages = (program: FieldProgram): Array<Uint8Array<ArrayBuffer>> =>
  (program.textures ?? []).map((texture) => decodeFieldTexels(texture));

/**
 * The clock value a still draws: the caller's `time`, else the envelope's `time.default`, else 0 for a module with no
 * clock (whose value is then unused).
 *
 * @param program - The program drawn.
 * @param time - The caller's clock value in seconds, if any.
 * @returns The clock value in seconds.
 */
export const resolveFieldTime = (program: FieldProgram, time: number | undefined): number => {
  const value = time ?? program.time?.default ?? 0;
  if (!Number.isFinite(value)) {
    throw new RangeError(`time must be finite, got ${String(value)}`);
  }
  return value;
};

/**
 * Whether a picture shades with the module's analytic gradient: the module has a `gradient` entry and leaves the name
 * `gradient`, which NanoRaster reads, free at module scope for the shim's wrapper. The field contract does not reserve
 * that name, so a module that declares `gradient` itself is still drawn, with the four-tap normal.
 *
 * @param program - The field program drawn.
 * @returns Whether the shim wraps the gradient entry and the march reads it.
 */
const usesFieldGradient = (program: Pick<FieldProgram, 'module'>): boolean =>
  program.module.entries.gradient !== undefined && !definesAtModuleScope(program.module.code, 'gradient');

/**
 * NanoRaster's `march` for a program: the shared profile, never over-relaxed for a distance of unknown quality, and
 * shaded with the module's gradient entry when {@link usesFieldGradient} allows it.
 *
 * @param program - A program that passed `parseFieldProgram`.
 * @returns The `march` member of a NanoRaster implicit surface.
 */
const fieldMarch = (program: FieldProgram): Nanoraster.RenderImplicitMarch => ({
  bisections: fieldMarchProfile.march.bisections,
  unresolved: fieldMarchProfile.march.unresolved,
  relaxation: program.distance.quality === 'unknown' ? 1 : fieldMarchProfile.march.relaxation,
  normalOffset: fieldMarchProfile.march.normalOffset,
  gradient: usesFieldGradient(program),
});

/**
 * NanoRaster's implicit surface for a checked field program.
 *
 * Throws {@link FieldImplicitNameError} when the module itself defines `sdf` or `material`, and `TypeError` when a
 * slot has no finite value or a texture's texels do not match its size.
 *
 * @param program - A program that passed `parseFieldProgram`.
 * @param options - Clock, march box, step cap and decoded texels.
 * @returns The `implicit` member of a NanoRaster render source.
 */
export const fieldToImplicitSurface = (
  program: FieldProgram,
  options: FieldImplicitOptions = {},
): Nanoraster.RenderImplicitSurface => {
  const { module, uniforms, distance } = program;
  const { entries } = module;
  for (const reserved of ['sdf', 'material']) {
    if (definesAtModuleScope(module.code, reserved)) {
      throw new FieldImplicitNameError(reserved);
    }
  }
  const textures = program.textures ?? [];
  const texels = options.texels ?? decodeFieldImages(program);
  const bounds = options.bounds ?? program.bounds;
  const textureArguments = textures
    .map((texture, index) => `, nr_image_${texture.dimension}_${String(index)}, nr_image_sampler_${String(index)}`)
    .join('');
  const assignments = uniforms.members.map((slot, member) => slotAssignment(slot, member));
  if (program.time) {
    assignments.push(`${program.time.name} = ${clockOverride};`);
  }
  // The slope rule (contract section 5, rule 4) with the viewer's taps: four at the profile's hit distance.
  const tap = fieldMarchProfile.hitDistance;
  const sdfBody =
    distance.quality === 'unknown'
      ? [
          '  let d = tau_field(p);',
          '  var g = vec3f(0.0);',
          '  for (var i = 0u; i < 4u; i++) {',
          '    let k = vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;',
          `    g += k * tau_field(p + k * ${wgslNumber(tap)});`,
          '  }',
          `  return d / max(1.0, length(g) / ${wgslNumber(4 * tap)});`,
        ]
      : ['  return tau_field(p);'];
  const shim = [
    '',
    '// ---- Tau field adapter: NanoRaster names over the field module ----',
    ...uniforms.members.flatMap((slot, member) =>
      slotOverrideNames(slot, member).map((name) => `override ${name}: ${overrideType(slot.type)};`),
    ),
    ...(program.time ? [`override ${clockOverride}: f32;`] : []),
    `fn tau_bind() {${assignments.map((line) => `\n  ${line}`).join('')}\n}`,
    `fn tau_field(p: vec3f) -> f32 { return ${entries.field}(p${textureArguments}); }`,
    'fn sdf(p: vec3f) -> f32 {',
    '  tau_bind();',
    ...sdfBody,
    '}',
    ...(entries.material === undefined
      ? []
      : [
          'struct tau_Surface { color: vec3f, roughness: f32, metallic: f32 }',
          'fn material(p: vec3f) -> tau_Surface {',
          '  tau_bind();',
          `  let m = ${entries.material}(p${textureArguments});`,
          '  return tau_Surface(m.color, m.roughness, m.metallic);',
          '}',
        ]),
    ...(entries.gradient === undefined || !usesFieldGradient(program)
      ? []
      : [
          'fn gradient(p: vec3f) -> vec4f {',
          '  tau_bind();',
          `  return ${entries.gradient}(p${textureArguments});`,
          '}',
        ]),
    '',
  ].join('\n');

  const parameters: Record<string, number> = {};
  for (const [member, slot] of uniforms.members.entries()) {
    for (const [name, value] of slotConstants(slot, member, uniforms.values[slot.name])) {
      parameters[name] = value;
    }
  }
  if (program.time) {
    parameters[clockOverride] = resolveFieldTime(program, options.time);
  }

  const images: Nanoraster.RenderImplicitImage[] = textures.map((texture, index) => {
    const common = {
      format: texture.format,
      texels: texels[index]!,
      filter: texture.filter,
      address: texture.address,
    } as const;
    return texture.dimension === '2d'
      ? {
          ...common,
          dimension: '2d',
          size: [texture.size[0], texture.size[1]],
        }
      : {
          ...common,
          dimension: '3d',
          size: [texture.size[0], texture.size[1], texture.size[2]],
        };
  });

  return {
    wgsl: module.code + shim,
    bounds: { min: [...bounds.min], max: [...bounds.max] },
    transform: fieldFrameTransform,
    ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
    ...(entries.material === undefined
      ? {
          material: {
            color: [...fieldDefaultMaterial.color],
            roughness: 0.5,
            metallic: 0,
          },
        }
      : {}),
    // The viewer's march, member by member from the shared profile, so a capture draws the surface the viewer draws.
    // A field whose distance quality is unknown is never over-relaxed.
    maxSteps: Math.min(options.maxSteps ?? fieldMarchProfile.maxSteps, fieldLimits.maximumSteps),
    stepScale: distance.stepScale,
    hitDistance: fieldMarchProfile.hitDistance,
    march: fieldMarch(program),
    ...(images.length === 0 ? {} : { images }),
  };
};
