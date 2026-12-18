/**
 * The PCB view: circuit-to-svg's PCB SVG, drawn as the whole board.
 *
 * - The board's edge is drawn on a neutral surround (`drawPaddingOutsideBoard`), so content that overhangs the edge
 *   reads against the surround and a non-rectangular board shows its shape: the converter fills only the outline with
 *   mask. The mask fill is made opaque, because the surround, not the mask, is now behind it.
 * - The view looks at one side. The bottom is seen from below, mirrored left to right, so its silkscreen reads.
 * - Pin numbers take the pad's own colour as a halo and the darker or lighter ink that contrasts most with it, in
 *   place of the converter's fixed grey.
 * - Silkscreen text is redrawn from the stroke font (`strokeAlphabetText`), before mirroring, at the declared scale.
 */

import { convertCircuitJsonToPcbSvg } from 'circuit-to-svg';
import type { AnyCircuitElement } from 'circuit-json';

import { strokeAlphabetText } from '#engine/stroke-font.js';
import { parseCssColor } from '#board-colors.js';
import type { Rgb } from '#board-colors.js';
import { pcbPaletteOptions, withPcbScale } from '#svg-themes.js';
import type { PcbCopperLayer, PcbPalette, PcbSide } from '#svg-themes.js';

/** The PCB view's options, as the kernel's `pcbViewOptionsSchema` declares them. */
export type PcbViewOptions = {
  palette?: PcbPalette | undefined;
  side?: PcbSide | undefined;
  layer?: PcbCopperLayer | undefined;
  pinNumbers?: boolean | undefined;
  courtyards?: boolean | undefined;
  fabricationNotes?: boolean | undefined;
  paste?: boolean | undefined;
};

/** The inks a pin number may take: whichever contrasts most with its pad. */
const darkInk: Rgb = [0.08, 0.08, 0.09];
const lightInk: Rgb = [1, 1, 1];

const channelLuminance = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/**
 * WCAG relative luminance of an sRGB colour.
 *
 * @param rgb - sRGB, 0–1 per channel.
 * @returns The relative luminance, 0–1.
 */
export const relativeLuminance = ([r, g, b]: Rgb): number =>
  0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);

/**
 * WCAG contrast ratio between two sRGB colours.
 *
 * @param colors - The two colours, in either order.
 * @returns The ratio, from 1 to 21.
 */
export const contrastRatio = ([first, second]: readonly [Rgb, Rgb]): number => {
  const [lighter, darker] = [relativeLuminance(first), relativeLuminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (lighter + 0.05) / (darker + 0.05);
};

/**
 * The darker or lighter ink, whichever contrasts most with a background.
 *
 * @param background - The background, sRGB 0–1 per channel.
 * @returns The ink.
 */
export const contrastingInk = (background: Rgb): Rgb =>
  contrastRatio([darkInk, background]) >= contrastRatio([lightInk, background]) ? darkInk : lightInk;

/**
 * Writes an sRGB colour as CSS.
 *
 * @param rgb - sRGB, 0–1 per channel.
 * @returns The CSS `rgb()` colour.
 */
export const cssRgb = ([r, g, b]: Rgb): string =>
  `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;

/**
 * The theme CSS for pin numbers: per copper layer, the ink that contrasts most with that layer's pads, haloed in the
 * pad colour so a number that runs past its pad's edge stays legible. Layers are read from the pads the SVG draws.
 *
 * @param svg - The PCB SVG.
 * @returns The CSS, empty when the SVG draws no pin numbers.
 */
const pinNumberCss = (svg: string): string => {
  if (!svg.includes('class="pcb-pad-pin-number"')) {
    return '';
  }
  const padColors = new Map<string, string>();
  for (const [tag] of svg.matchAll(/<[a-z]+\b[^>]*\bclass="pcb-pad(?: [^"]*)?"[^>]*>/gu)) {
    const fill = /\sfill="([^"]+)"/u.exec(tag)?.[1];
    const layer = /\sdata-pcb-layer="([^"]+)"/u.exec(tag)?.[1];
    if (fill !== undefined && layer !== undefined && !padColors.has(layer)) {
      padColors.set(layer, fill);
    }
  }
  // A plated hole's pin number sits on its ring, in the viewed side's copper.
  for (const [tag] of svg.matchAll(
    /<[a-z]+\b[^>]*\bclass="pcb-hole-outer\b[^"]*"[^>]*data-type="pcb_plated_hole"[^>]*>/gu,
  )) {
    const fill = /\sfill="([^"]+)"/u.exec(tag)?.[1];
    if (fill !== undefined && !padColors.has('through')) {
      padColors.set('through', fill);
    }
  }
  return [...padColors]
    .flatMap(([layer, fill]) => {
      const pad = parseCssColor(fill, {});
      if (pad === undefined) {
        return [];
      }
      const ink = contrastingInk(pad);
      return [
        `.pcb-pad-pin-number[data-pcb-layer="${layer}"] { fill: ${cssRgb(ink)}; stroke: ${fill}; stroke-width: 0.18em; paint-order: stroke; }`,
      ];
    })
    .join(' ');
};

/**
 * Makes the circuit-to-svg board-mask path opaque: the surround behind it is not mask.
 *
 * @param svg - The PCB SVG.
 * @returns The SVG with an opaque board mask.
 */
const withOpaqueBoardMask = (svg: string): string =>
  svg.replace(/(<path\b[^>]*\bclass="pcb-board-soldermask"[^>]*?)\sfill-opacity="[^"]*"/u, '$1');

/**
 * Drops the converter's frame around the drawing's content bounds: it is no part of the board.
 *
 * @param svg - The PCB SVG.
 * @returns The SVG without the frame.
 */
const withoutContentFrame = (svg: string): string => svg.replace(/<rect\b[^>]*\bclass="pcb-boundary"[^>]*\/>/u, '');

/**
 * Adds a `<style>` with the given CSS after the root's opening tag.
 *
 * @param svg - The PCB SVG.
 * @param css - The CSS; empty adds nothing.
 * @returns The styled SVG.
 */
const withStyle = (svg: string, css: string): string => {
  if (css === '') {
    return svg;
  }
  const open = svg.indexOf('>') + 1;
  return `${svg.slice(0, open)}<style data-tau-pcb-theme="">${css}</style>${svg.slice(open)}`;
};

/**
 * Mirrors the drawing left to right, as the bottom side is seen from below, and declares the mirrored matrix: x
 * becomes `width - x`, so the matrix's `a`, `c` and `e` become `-a`, `-c` and `width - e`. The assembly view mirrors
 * its bottom side the same way.
 *
 * @param svg - The SVG with its scale declared.
 * @returns The mirrored SVG.
 */
export const mirrored = (svg: string): string => {
  const open = svg.indexOf('>') + 1;
  const close = svg.lastIndexOf('</svg>');
  const rootTag = svg.slice(0, open);
  const width = Number(/\swidth="([\d.]+)"/u.exec(rootTag)?.[1]);
  if (!(width > 0) || close < open) {
    return svg;
  }
  const root = rootTag.replace(/data-real-to-screen-transform="matrix\(([^)]+)\)"/u, (_, values: string) => {
    const [a = 0, b = 0, c = 0, d = 0, translateX = 0, translateY = 0] = values.split(/[\s,]+/u).map(Number);
    return `data-real-to-screen-transform="matrix(${[-a, b, -c, d, width - translateX, translateY].join(',')})"`;
  });
  return `${root}<g transform="matrix(-1 0 0 1 ${width} 0)">${svg.slice(open, close)}</g>${svg.slice(close)}`;
};

/**
 * Draws the PCB view of a settled circuit.
 *
 * Fabrication notes are off by default in the fabrication palette, which shows the board as fabricated, and on in the
 * engineering palette. The bottom side is mirrored; its declared `data-real-to-screen-transform` is mirrored with it.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param options - The view's options.
 * @returns The PCB SVG, without a `viewBox`.
 */
export const renderPcbView = (circuitJson: ReadonlyArray<{ type: string }>, options: PcbViewOptions = {}): string => {
  const { palette = 'fabrication', side = 'top', layer } = options;
  const drawn = convertCircuitJsonToPcbSvg(circuitJson as AnyCircuitElement[], {
    ...pcbPaletteOptions({ palette, side, layer }, circuitJson),
    showPinNumbers: options.pinNumbers,
    showCourtyards: options.courtyards,
    showSolderPaste: options.paste,
    showFabricationNotes: options.fabricationNotes ?? palette === 'engineering',
    matchBoardAspectRatio: true,
    drawPaddingOutsideBoard: true,
  });
  const scaled = strokeAlphabetText(withPcbScale(withoutContentFrame(withOpaqueBoardMask(drawn)), circuitJson));
  const themed = withStyle(scaled, pinNumberCss(scaled));
  return side === 'bottom' ? mirrored(themed) : themed;
};
