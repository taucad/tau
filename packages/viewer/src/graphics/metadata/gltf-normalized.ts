/** The value a normalized integer component divides by to become a float, by glTF component type. */
const normalizedDivisors: Readonly<Record<number, number>> = {
  5120: 127,
  5121: 255,
  5122: 32_767,
  5123: 65_535,
};

/**
 * Convert an accessor's declared `min` or `max` into the units its decoded vertices have. glTF writes the bounds of a
 * normalized integer accessor as the stored integers, so a quantized position's bounds are not positions until scaled.
 *
 * @param accessor - The accessor the bounds came from.
 * @param bounds - The accessor's `min` or `max`, with at least three components.
 * @returns The first three components in decoded units.
 */
export function decodeAccessorBounds(
  accessor: { readonly componentType: number; readonly normalized?: boolean },
  bounds: readonly number[],
): [number, number, number] {
  const divisor = accessor.normalized ? (normalizedDivisors[accessor.componentType] ?? 1) : 1;
  return [bounds[0]! / divisor, bounds[1]! / divisor, bounds[2]! / divisor];
}
