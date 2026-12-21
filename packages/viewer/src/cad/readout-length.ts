/**
 * How the viewer bar writes a board length: in the display unit, to about one micrometre (a measurement to at most
 * one), with a typographic minus. Shared by the board readout and the 2D measure readout.
 */

/** The resolution a displayed length aims for, whatever the unit. */
const resolutionMeters = 1e-6;

/**
 * Decimals for the pointer readout: the power of ten nearest one micrometre in a unit (3 in mm, 1 in mil, 4 in inches).
 *
 * @param metersPerUnit - Metres per display unit.
 * @returns The number of decimals, at least 0.
 * @public
 */
export const readoutDecimals = (metersPerUnit: number): number =>
  Math.max(0, Math.round(Math.log10(metersPerUnit / resolutionMeters)));

/**
 * Decimals for a measurement: enough that the last digit is at most one micrometre in a unit (3 in mm, 2 in mil, 5 in
 * inches), so a measured length never reads coarser than 1 µm.
 *
 * @param metersPerUnit - Metres per display unit.
 * @returns The number of decimals, at least 0.
 * @public
 */
export const measurementDecimals = (metersPerUnit: number): number =>
  // The tolerance keeps an exact power of ten (one millimetre is 1000.0000000000001 µm in floating point) from rounding up.
  Math.max(0, Math.ceil(Math.log10(metersPerUnit / resolutionMeters) - 1e-9));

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
