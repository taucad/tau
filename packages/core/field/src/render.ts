import { encodeBase64 } from '#base64.js';
import { FieldProgramError, checkFieldProgram } from '#check.js';
import type {
  FieldBounds,
  FieldDistance,
  FieldEntries,
  FieldPart,
  FieldProgram,
  FieldSourceSpan,
  FieldTexture,
  FieldTime,
  FieldUniformType,
  FieldUniformValue,
} from '#field-program.js';
import { fieldTexelBytes } from '#field-program.js';
import { computeFieldModuleHash, computeFieldTextureHash, computeFieldValuesHash } from '#hash.js';
import { layoutFieldUniforms } from '#layout.js';

/** What a kernel knows about its field; the layout, sizes, encodings and hashes are computed for it. @public */
export type FieldRender = Readonly<{
  /** The module, after the kernel's own checks and the `m_` prefix. */
  code: string;
  entries: FieldEntries;
  /** Slots in block order, each with this rendering's value. */
  uniforms: ReadonlyArray<
    Readonly<{ name: string; type: FieldUniformType; pointer: string; scale?: number; value: FieldUniformValue }>
  >;
  bounds: FieldBounds;
  /** Default `{ quality: 'bound', stepScale: 1 }`. */
  distance?: FieldDistance;
  part: FieldPart;
  /** Raw texels per texture, in the order every entry takes them. */
  textures?: ReadonlyArray<Omit<FieldTexture, 'data' | 'hash'> & Readonly<{ texels: Uint8Array<ArrayBuffer> }>>;
  /** The clock slot, when the module reads one. */
  time?: FieldTime;
  sources?: readonly FieldSourceSpan[];
}>;

/** The value a kernel returns from `render` for its field view: the envelope as one JSON string. @public */
export type FieldRenderOutput = Readonly<{ content: string }>;

const identifier = /^[A-Za-z_]\w*$/u;

const requireName = (name: string, what: string): void => {
  if (!identifier.test(name)) {
    throw new TypeError(`${what} "${name}" is not a WGSL identifier.`);
  }
  if (name.startsWith('tau_')) {
    throw new TypeError(`${what} "${name}" uses the "tau_" prefix, which is reserved for host glue.`);
  }
};

const declaresPrivate = (code: string, name: string): boolean =>
  new RegExp(`\\bvar\\s*<\\s*private\\s*>\\s*${name}\\s*:`, 'u').test(code);

/**
 * The checked envelope for a field. Throws `TypeError` on a programming error: a name that is not a WGSL
 * identifier or uses `tau_`, a slot or clock the module does not declare as `var<private>`, texels that do not
 * match their size, or a breached limit. The result passes `checkFieldProgram`.
 * @public
 */
export function createFieldProgram(field: FieldRender): FieldProgram {
  for (const [key, name] of Object.entries(field.entries)) {
    requireName(name, `Entry ${key}`);
  }
  const seen = new Set<string>();
  for (const slot of field.uniforms) {
    requireName(slot.name, 'Slot');
    if (seen.has(slot.name)) {
      throw new TypeError(`Slot "${slot.name}" is declared twice.`);
    }
    seen.add(slot.name);
    if (!declaresPrivate(field.code, slot.name)) {
      throw new TypeError(`Slot "${slot.name}" is not declared as "var<private> ${slot.name}" in the module.`);
    }
  }
  if (field.time) {
    requireName(field.time.name, 'Clock');
    if (!declaresPrivate(field.code, field.time.name)) {
      throw new TypeError(`Clock "${field.time.name}" is not declared as "var<private>" in the module.`);
    }
  }

  const entries: FieldEntries = {
    field: field.entries.field,
    ...(field.entries.material === undefined ? {} : { material: field.entries.material }),
    ...(field.entries.gradient === undefined ? {} : { gradient: field.entries.gradient }),
  };
  const layout = layoutFieldUniforms(field.uniforms);
  const members = field.uniforms.map((slot, index) => ({
    ...layout.members[index]!,
    pointer: slot.pointer,
    scale: slot.scale ?? 1,
  }));
  const values = Object.fromEntries(field.uniforms.map((slot) => [slot.name, slot.value]));
  const textures = field.textures?.map(({ texels, ...texture }): FieldTexture => {
    const expected = texture.size[0] * texture.size[1] * texture.size[2] * fieldTexelBytes[texture.format];
    if (texels.length !== expected) {
      throw new TypeError(
        `Texture "${texture.name}" has ${String(texels.length)} bytes; its size needs ${String(expected)}.`,
      );
    }
    return { ...texture, data: encodeBase64(texels), hash: computeFieldTextureHash(texture, texels) };
  });
  const hasTextures = (textures?.length ?? 0) > 0;
  const requires = [...(hasTextures ? ['textures'] : []), ...(field.time ? ['time'] : [])];

  const program: FieldProgram = {
    version: 0,
    requires,
    module: {
      code: field.code,
      entries,
      hash: computeFieldModuleHash({ code: field.code, entries, members, textures, time: field.time }),
    },
    uniforms: { members, byteLength: layout.byteLength, values, hash: computeFieldValuesHash(values) },
    frame: { length: 'mm', up: '+z' },
    bounds: field.bounds,
    distance: field.distance ?? { quality: 'bound', stepScale: 1 },
    parts: [field.part],
    ...(hasTextures ? { textures } : {}),
    ...(field.time ? { time: field.time } : {}),
    ...(field.sources ? { sources: field.sources } : {}),
  };
  const issues = checkFieldProgram(program);
  if (issues.length > 0) {
    throw new FieldProgramError(issues);
  }
  return program;
}

/**
 * The value a kernel returns from `render` for a view declared with `fieldMimeType`. Synchronous and pure; throws
 * like `createFieldProgram`, which the runtime reports as `FIELD_PROGRAM_INVALID`.
 * @public
 */
export function createFieldRender(field: FieldRender): FieldRenderOutput {
  return { content: JSON.stringify(createFieldProgram(field)) };
}
