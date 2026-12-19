/**
 * How the viewer bar writes a board length: in the display unit, resolved to one micrometre whatever the unit, with a
 * typographic minus. Shared by the board readout and the 2D measure readout.
 */

/** A displayed length resolves one micrometre, whatever the unit: 3 decimals in mm, 1 in mil, 4 in inches. */
const resolutionMeters = 1e-6;

/**
 * Decimals that resolve one micrometre in a unit.
 *
 * @param metersPerUnit - Metres per display unit.
 * @returns The number of decimals, at least 0.
 * @public
 */
export const readoutDecimals = (metersPerUnit: number): number =>
  Math.max(0, Math.round(Math.log10(metersPerUnit / resolutionMeters)));

/**
 * Formats a length in the display unit with a typographic minus, as the bar shows it.
 *
 * @param meters - The length in metres.
 * @param unit - Metres per display unit and the decimals to show.
 * @returns The formatted number, without the unit symbol.
 * @public
 */
export const formatReadoutLength = (
  meters: number,
  unit: Readonly<{ metersPerUnit: number; decimals: number }>,
): string => {
  const text = (meters / unit.metersPerUnit).toFixed(unit.decimals);
  // Negative zero prints as `-0.000`; it reads as zero.
  return Number(text) === 0 ? text.replace('-', '') : text.replace('-', '\u2212');
};
