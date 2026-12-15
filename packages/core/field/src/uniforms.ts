import type { FieldProgram, FieldUniformValue } from '#field-program.js';

/**
 * The uniform block's bytes for `values` (default: the artifact's own), little-endian as WebGPU reads them; a
 * `bool` is written as a `u32` 0 or 1. Written into `target` when given, which must hold `byteLength` bytes.
 * @public
 */
export function writeFieldUniforms(
  program: FieldProgram,
  values: Readonly<Record<string, FieldUniformValue>> = program.uniforms.values,
  target: ArrayBuffer = new ArrayBuffer(program.uniforms.byteLength),
): ArrayBuffer {
  if (target.byteLength < program.uniforms.byteLength) {
    throw new RangeError(
      `The target holds ${String(target.byteLength)} bytes; the block needs ${String(program.uniforms.byteLength)}.`,
    );
  }
  const view = new DataView(target);
  for (const member of program.uniforms.members) {
    const value = values[member.name];
    if (value === undefined) {
      throw new TypeError(`No value for slot "${member.name}".`);
    }
    const components = Array.isArray(value) ? (value as readonly number[]) : [Number(value)];
    for (const [index, component] of components.entries()) {
      const offset = member.offset + index * 4;
      if (member.type === 'i32') {
        view.setInt32(offset, component, true);
      } else if (member.type === 'u32' || member.type === 'bool') {
        view.setUint32(offset, component, true);
      } else {
        view.setFloat32(offset, component, true);
      }
    }
  }
  return target;
}
