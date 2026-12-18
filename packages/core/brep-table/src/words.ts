/* oxlint-disable no-bitwise -- Table words are 32-bit patterns; reading them needs bit operations. */
/**
 * 32-bit word helpers: `f32` bit casts and outward rounding of derived boxes (G2 ruling 17, D15).
 */

const scratchFloat = new Float32Array(1);
const scratchBits = new Uint32Array(scratchFloat.buffer);

/**
 * The `f32` bits of a number, rounded to nearest.
 *
 * @param value - Any number.
 * @returns The bits as an unsigned 32-bit integer.
 */
export function bitsOfFloat(value: number): number {
  scratchFloat[0] = value;
  return scratchBits[0]!;
}

/**
 * The `f32` value of 32 bits.
 *
 * @param bits - The bits.
 * @returns The value.
 */
export function floatOfBits(bits: number): number {
  scratchBits[0] = bits >>> 0;
  return scratchFloat[0]!;
}

/**
 * The largest `f32` at most `value`.
 *
 * @param value - A finite number.
 * @returns `value` rounded toward −∞ in `f32`.
 */
export function roundDown(value: number): number {
  const rounded = Math.fround(value);
  if (rounded <= value) {
    return rounded;
  }
  if (rounded === 0) {
    return -floatOfBits(1);
  }
  const bits = bitsOfFloat(rounded);
  return floatOfBits(rounded > 0 ? bits - 1 : bits + 1);
}

/**
 * The smallest `f32` at least `value`.
 *
 * @param value - A finite number.
 * @returns `value` rounded toward +∞ in `f32`.
 */
export function roundUp(value: number): number {
  return -roundDown(-value);
}
