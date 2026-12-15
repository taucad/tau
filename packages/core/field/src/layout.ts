import type { FieldUniform, FieldUniformType } from '#field-program.js';

/** WGSL uniform layout of each slot type; a `bool` is stored as a `u32`. */
const slotLayout: Readonly<Record<FieldUniformType, Readonly<{ align: number; size: number }>>> = {
  f32: { align: 4, size: 4 },
  i32: { align: 4, size: 4 },
  u32: { align: 4, size: 4 },
  bool: { align: 4, size: 4 },
  vec2f: { align: 8, size: 8 },
  vec3f: { align: 16, size: 12 },
  vec4f: { align: 16, size: 16 },
};

/** Components of a slot type: 1 for scalars and `bool`. @public */
export function fieldUniformComponents(type: FieldUniformType): number {
  return type === 'vec2f' ? 2 : type === 'vec3f' ? 3 : type === 'vec4f' ? 4 : 1;
}

/** @public */
export type FieldUniformLayout = Readonly<{
  members: ReadonlyArray<Pick<FieldUniform, 'name' | 'type' | 'offset' | 'size'>>;
  byteLength: number;
}>;

const roundUp = (value: number, alignment: number): number => Math.ceil(value / alignment) * alignment;

/**
 * Offsets, sizes and the block size of slots in block order, by the WGSL rules for a structure in the uniform
 * address space. An empty list has a block of 0 bytes, and a host declares no block for it.
 * @public
 */
export function layoutFieldUniforms(
  slots: ReadonlyArray<Readonly<{ name: string; type: FieldUniformType }>>,
): FieldUniformLayout {
  let end = 0;
  let alignment = 0;
  const members = slots.map(({ name, type }) => {
    const { align, size } = slotLayout[type];
    const offset = roundUp(end, align);
    end = offset + size;
    alignment = Math.max(alignment, align);
    return { name, type, offset, size };
  });
  return { members, byteLength: alignment === 0 ? 0 : roundUp(end, alignment) };
}
