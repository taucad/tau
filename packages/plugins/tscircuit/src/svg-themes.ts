/**
 * Colour themes for the schematic and PCB views.
 *
 * circuit-to-svg defaults to KiCad's engineering colours: a beige schematic with maroon symbols,
 * and a PCB with red top copper and magenta drills. Tau's themes keep that palette one option
 * away and default to cleaner looks:
 *
 * - Schematic `light` and `dark`: neutral paper or ink-dark background, slate symbols, green wires
 *   and blue reference designators.
 * - PCB `fabrication`: the board as fabricated, in its own solder mask colour, with gold (ENIG)
 *   pads, mask-tinted traces, white silkscreen and dark drills.
 */

import type { Rgb } from '#board-colors.js';
import { boardColorsOf, lighten } from '#board-colors.js';

/** The schematic view's colour theme. @public */
export type SchematicTheme = 'light' | 'dark' | 'engineering';

/** The PCB view's palette. @public */
export type PcbPalette = 'fabrication' | 'engineering';

type SchematicColors = Record<string, string>;

/* eslint-disable @typescript-eslint/naming-convention -- circuit-to-svg's schematic colour map keys are snake_case. */
const lightSchematic: SchematicColors = {
  background: 'rgb(250, 250, 248)',
  component_body: 'rgb(253, 249, 236)',
  component_outline: 'rgb(42, 52, 69)',
  pin: 'rgb(42, 52, 69)',
  pin_name: 'rgb(42, 52, 69)',
  pin_number: 'rgb(120, 129, 143)',
  reference: 'rgb(29, 94, 176)',
  value: 'rgb(88, 98, 114)',
  wire: 'rgb(23, 128, 92)',
  wire_crossing: 'rgb(23, 128, 92)',
  junction: 'rgb(23, 128, 92)',
  bus: 'rgb(29, 94, 176)',
  bus_junction: 'rgb(29, 94, 176)',
  net_name: 'rgb(88, 98, 114)',
  label_local: 'rgb(42, 52, 69)',
  label_global: 'rgb(171, 68, 36)',
  label_hier: 'rgb(132, 96, 12)',
  label_background: 'rgba(255, 255, 255, 0.7)',
  no_connect: 'rgb(171, 68, 36)',
  note: 'rgb(29, 94, 176)',
  sheet: 'rgb(178, 184, 194)',
  sheet_label: 'rgb(88, 98, 114)',
  sheet_name: 'rgb(42, 52, 69)',
  worksheet: 'rgb(178, 184, 194)',
  grid: 'rgb(226, 228, 232)',
};

const darkSchematic: SchematicColors = {
  background: 'rgb(23, 25, 30)',
  component_body: 'rgb(38, 42, 52)',
  component_outline: 'rgb(203, 210, 222)',
  pin: 'rgb(203, 210, 222)',
  pin_name: 'rgb(203, 210, 222)',
  pin_number: 'rgb(128, 138, 154)',
  reference: 'rgb(122, 178, 255)',
  value: 'rgb(160, 169, 184)',
  wire: 'rgb(74, 201, 148)',
  wire_crossing: 'rgb(74, 201, 148)',
  junction: 'rgb(74, 201, 148)',
  bus: 'rgb(122, 178, 255)',
  bus_junction: 'rgb(122, 178, 255)',
  net_name: 'rgb(160, 169, 184)',
  label_local: 'rgb(203, 210, 222)',
  label_global: 'rgb(255, 152, 118)',
  label_hier: 'rgb(230, 190, 90)',
  label_background: 'rgba(23, 25, 30, 0.7)',
  no_connect: 'rgb(255, 152, 118)',
  note: 'rgb(122, 178, 255)',
  sheet: 'rgb(74, 80, 92)',
  sheet_label: 'rgb(160, 169, 184)',
  sheet_name: 'rgb(203, 210, 222)',
  worksheet: 'rgb(74, 80, 92)',
  grid: 'rgb(44, 48, 56)',
};
/* eslint-enable @typescript-eslint/naming-convention -- the snake_case colour maps end here. */

/**
 * The converter writes a few colours into its own `<style>` block (text, symbol strokes, chip
 * fill) rather than reading the colour map; this CSS restyles those classes to the theme.
 *
 * `.boundary` is the sheet's background rectangle. Its outline, in the theme's sheet colour and a
 * constant width on screen, sets the sheet apart from the viewer's grid behind it.
 */
const schematicCss = (colors: SchematicColors): string => `
  .boundary { stroke: ${colors['sheet']}; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }
  .component, .component-pin { stroke: ${colors['component_outline']}; }
  .chip { fill: ${colors['component_body']}; stroke: ${colors['component_outline']}; }
  .text { fill: ${colors['value']}; }
  .pin-number { fill: ${colors['pin_number']}; }
  .port-label, .component-name { fill: ${colors['reference']}; }
`;

/** The circuit-to-svg schematic options for a theme; `engineering` keeps circuit-to-svg's defaults. */
export const schematicThemeOptions = (
  theme: SchematicTheme = 'light',
): { colorOverrides: { schematic: SchematicColors }; css?: string } => {
  if (theme === 'engineering') {
    return { colorOverrides: { schematic: { junction: 'rgb(0, 105, 0)', wire: 'rgb(0, 105, 0)' } } };
  }
  const colors = theme === 'dark' ? darkSchematic : lightSchematic;
  return { colorOverrides: { schematic: colors }, css: schematicCss(colors) };
};

const css = ([r, g, b]: Rgb): string => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;

/** ENIG gold for exposed pads, as the 3D board's default finish. */
const enigPad: Rgb = [0.86, 0.68, 0.32];

/** The side of the board the PCB view looks at; `bottom` is seen from below, so it reads mirrored left to right. @public */
export type PcbSide = 'top' | 'bottom';

/** A copper layer the engineering palette can show alone, or `all` for every layer at once. @public */
export type PcbCopperLayer = 'all' | 'top' | 'inner1' | 'inner2' | 'inner3' | 'inner4' | 'inner5' | 'inner6' | 'bottom';

/** What the PCB view's palette draws: the palette, the side it looks at and, for `engineering`, one copper layer. */
export type PcbPaletteView = { palette?: PcbPalette; side?: PcbSide; layer?: PcbCopperLayer };

/**
 * The PCB view's surround: the page around the board, so silkscreen, connectors and labels that overhang the board's
 * edge read against a neutral grey, never against the viewer's page, and a non-rectangular board shows its shape.
 */
export const pcbSurroundColor = 'rgb(92, 94, 98)';

type PcbPaletteOptions = {
  colorOverrides?: Record<string, unknown>;
  showSolderMask?: boolean;
  layer?: Exclude<PcbCopperLayer, 'all'>;
  backgroundColor?: string;
};

/**
 * The circuit-to-svg PCB options for a palette. `fabrication` draws one side as fabricated: solder mask over the
 * traces, so only pads show copper, on the side's own mask and silkscreen colours. `engineering` keeps circuit-to-svg's
 * layer colours, with every layer at once or the one copper layer asked for.
 *
 * circuit-to-svg fills the board's mask outline with the top mask colour whichever side it draws, so the bottom side
 * passes its own mask colour in that slot.
 *
 * @param view - The palette, side and engineering copper layer.
 * @param circuitJson - The circuit JSON, for the board's mask and silkscreen colours.
 * @returns The palette's circuit-to-svg options.
 */
export const pcbPaletteOptions = (
  view: PcbPaletteView = {},
  circuitJson: ReadonlyArray<{ type: string }> = [],
): PcbPaletteOptions => {
  const { palette = 'fabrication', side = 'top', layer = 'all' } = view;
  if (palette === 'engineering') {
    return layer === 'all' ? {} : { layer };
  }
  const board = circuitJson.find((element) => element.type === 'pcb_board') as Record<string, unknown> | undefined;
  const { maskColor, bottomMaskColor, silkColor, bottomSilkColor } = boardColorsOf(board);
  const sideMask = side === 'bottom' ? bottomMaskColor : maskColor;
  const colorOverrides = {
    copper: { top: css(enigPad), bottom: css(lighten(enigPad, 0.15)) },
    soldermask: { top: css(sideMask), bottom: css(bottomMaskColor) },
    soldermaskOverCopper: { top: css(lighten(maskColor, 0.16)), bottom: css(lighten(bottomMaskColor, 0.16)) },
    soldermaskWithCopperUnderneath: { top: css(lighten(maskColor, 0.16)), bottom: css(lighten(bottomMaskColor, 0.16)) },
    silkscreen: { top: css(silkColor), bottom: css(bottomSilkColor) },
    substrate: 'rgb(201, 172, 120)',
    drill: 'rgb(28, 28, 30)',
    boardOutline: 'rgba(255, 255, 255, 0.35)',
  };
  return { colorOverrides, showSolderMask: true, layer: side, backgroundColor: pcbSurroundColor };
};

type BoardExtent = { width?: number; height?: number; center?: { x: number; y: number } };
type BoardOutline = { outline?: ReadonlyArray<{ x: number; y: number }> };

/**
 * Declares the PCB SVG's scale as the schematic SVG declares its own: `data-real-to-screen-transform`, the matrix
 * from board millimetres to SVG pixels. The SVG viewer reads it to size its grid in millimetres.
 *
 * When the converter drew the board's edge (`drawPaddingOutsideBoard`), the matrix comes from that edge: the board's
 * extent in millimetres against the drawn outline's extent in pixels, wherever overhanging content placed the board in
 * the SVG. Without a drawn edge the board fills the SVG edge to edge (`matchBoardAspectRatio`, no padding), so the scale
 * is the SVG width over the board width. Its strokes are board widths too (traces, outlines, silkscreen), so it also
 * declares `data-stroke-scaling="physical"`: the viewer then lets them scale with zoom instead of holding them at a
 * constant width on screen. It declares the board's own extent, `minX minY maxX maxY` in millimetres, as
 * `data-tau-board-extent`, so the viewer's bar shows the board's size rather than the padded drawing's. An SVG without
 * a sized board, or with the attribute already, is returned as is.
 *
 * @param svg - The PCB SVG from circuit-to-svg.
 * @param circuitJson - The circuit JSON it was drawn from.
 * @returns The SVG with its scale declared on the root element.
 */
export const withPcbScale = (svg: string, circuitJson: ReadonlyArray<{ type: string }>): string => {
  const rootTag = svg.slice(0, svg.indexOf('>'));
  const board = circuitJson.find((element) => element.type === 'pcb_board') as (BoardExtent & BoardOutline) | undefined;
  const svgWidth = Number(/\swidth="([\d.]+)"/.exec(rootTag)?.[1]);
  if (!board || !(svgWidth > 0) || rootTag.includes('data-real-to-screen-transform')) {
    return svg;
  }
  const xs = board.outline?.map((point) => point.x) ?? [];
  const ys = board.outline?.map((point) => point.y) ?? [];
  const [minX, maxX, minY, maxY] =
    xs.length > 0
      ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
      : [
          (board.center?.x ?? 0) - (board.width ?? 0) / 2,
          (board.center?.x ?? 0) + (board.width ?? 0) / 2,
          (board.center?.y ?? 0) - (board.height ?? 0) / 2,
          (board.center?.y ?? 0) + (board.height ?? 0) / 2,
        ];
  if (!(maxX > minX)) {
    return svg;
  }
  // The drawn edge: `M x y L x y … Z` in SVG pixels, y down.
  const edge = /<path\b[^>]*\bclass="pcb-board"[^>]*\sd="([^"]+)"/u.exec(svg)?.[1];
  const coordinates = edge?.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/giu)?.map(Number) ?? [];
  const edgeXs = coordinates.filter((_, index) => index % 2 === 0);
  const edgeYs = coordinates.filter((_, index) => index % 2 === 1);
  const [scale, offsetX, offsetY] =
    edgeXs.length >= 3
      ? [(Math.max(...edgeXs) - Math.min(...edgeXs)) / (maxX - minX), Math.min(...edgeXs), Math.min(...edgeYs)]
      : [svgWidth / (maxX - minX), 0, 0];
  const matrix = [scale, 0, 0, -scale, offsetX - minX * scale, offsetY + maxY * scale].join(',');
  const extent = [minX, minY, maxX, maxY].join(' ');
  return svg.replace(
    '<svg ',
    `<svg data-real-to-screen-transform="matrix(${matrix})" data-stroke-scaling="physical" data-tau-board-extent="${extent}" `,
  );
};
