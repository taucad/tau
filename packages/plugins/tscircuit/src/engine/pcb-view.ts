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
 * - Copper is painted in the order the electrical document hits it ({@link withCopperInHitOrder}): a trace inside its
 *   pour is drawn over it, and a pad over a via, so what is seen on top is what a pointer finds there (D5, gate G2).
 * - In Tau's vocabulary (electronics viewer charter W3, D7): the root says which side it shows (`data-tau-side`), every
 *   drawn element names its layer in the board's electrical document (`data-tau-layer`), and
 *   {@link withElectricalDocument} adds the document itself as a metadata block, the same bytes as the board GLB's.
 *   All are attributes and a metadata element that renderers ignore, so the picture does not change (I3).
 */

import {
  admitElectrical,
  electricalSvgAttributes,
  electricalSvgMajorVersion,
  electricalSvgMetadataType,
  serializeElectrical,
} from '@taucad/electrical';
import type { KernelIssue } from '@taucad/runtime/types';
import { convertCircuitJsonToPcbSvg } from 'circuit-to-svg';
import type { AnyCircuitElement } from 'circuit-json';

import { electricalLayersOf, sharedElectricalModel } from '#engine/electrical-model.js';
import type { ElectricalProducer } from '#engine/electrical-model.js';
import { strokeAlphabetText } from '#engine/stroke-font.js';
import { parseCssColor } from '#board-colors.js';
import type { Rgb } from '#board-colors.js';
import { pcbPaletteOptions } from '#svg-themes.js';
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
    `<svg data-real-to-screen-transform="matrix(${matrix})" data-stroke-scaling="physical" ${electricalSvgAttributes.boardExtent}="${extent}" `,
  );
};

/** The circuit-to-svg element families whose `data-pcb-layer` names a side, and the layer kind each draws on. */
const sidedFamilies: ReadonlyArray<readonly [RegExp, string]> = [
  [/^pcb_silkscreen_/u, 'silkscreen'],
  [/^pcb_courtyard_(?!overlap_error)/u, 'courtyard'],
  [/^pcb_solder_paste$/u, 'paste'],
  [/^pcb_soldermask_opening/u, 'mask'],
];

/**
 * The electrical document's layer name for an element circuit-to-svg drew, from its `data-type` and
 * `data-pcb-layer`: the plugin translates the converter's vocabulary here so readers only see Tau's (D3).
 *
 * - The board, its surround and cutouts are the edge; drill holes are `drill`.
 * - A via or plated hole is drawn once for the whole stack, so its ring is `through`.
 * - Silkscreen, courtyard, paste and mask openings take their side's layer; the mask fill takes its side's mask.
 * - Fabrication and user notes are `fabrication`: the converter draws them on both sides and names no side.
 * - Anything else names its copper layer: pads, pin numbers, traces (also where the mask covers them) and pours.
 *
 * @param element - The element's `data-type` and `data-pcb-layer`.
 * @returns The layer name, without the `layer:` prefix.
 */
const tauLayerName = ([type, pcbLayer]: readonly [string, string]): string => {
  if (/^pcb_(?:board|background|cutout|panel|boundary)/u.test(type) || pcbLayer === 'board' || pcbLayer === 'global') {
    return 'edge';
  }
  if (pcbLayer === 'drill') {
    return 'drill';
  }
  if (pcbLayer === 'through' || type === 'pcb_via' || type === 'pcb_plated_hole') {
    return 'through';
  }
  const maskSide = /^soldermask-(top|bottom)$/u.exec(pcbLayer)?.[1];
  if (maskSide !== undefined) {
    return `${maskSide}-mask`;
  }
  if (/^pcb_(?:fabrication_)?note_/u.test(type)) {
    return 'fabrication';
  }
  const kind = sidedFamilies.find(([family]) => family.test(type))?.[1];
  return kind !== undefined && (pcbLayer === 'top' || pcbLayer === 'bottom') ? `${pcbLayer}-${kind}` : pcbLayer;
};

/**
 * Names every element circuit-to-svg drew with the layer it belongs to in the board's electrical document
 * (`data-tau-layer`). An element whose layer the document does not declare (an overlay the view never draws, such as a
 * check error) is left unnamed, so every name a reader meets is one the document defines.
 *
 * @param svg - The PCB SVG.
 * @param circuitJson - The circuit it was drawn from, for its layer stack.
 * @returns The SVG with its elements' layers named.
 */
export const withTauLayers = (svg: string, circuitJson: ReadonlyArray<{ type: string }>): string => {
  const declared = new Set<string>(electricalLayersOf(circuitJson)?.map(({ id }) => id));
  return svg.replaceAll(/<([a-z]+)\b([^>]*)>/gu, (tag: string, name: string, attributes: string) => {
    const type = /\sdata-type="([^"]+)"/u.exec(attributes)?.[1];
    const pcbLayer = /\sdata-pcb-layer="([^"]+)"/u.exec(attributes)?.[1];
    if (type === undefined || pcbLayer === undefined) {
      return tag;
    }
    const id = `layer:${tauLayerName([type, pcbLayer])}`;
    return declared.has(id) ? `<${name} ${electricalSvgAttributes.layer}="${id}"${attributes}>` : tag;
  });
};

/**
 * Declares the side the drawing shows on its root (`data-tau-side`).
 *
 * @param svg - The PCB SVG.
 * @param side - The side it is seen from.
 * @returns The SVG with its side declared.
 */
const withTauSide = (svg: string, side: PcbSide): string =>
  svg.replace('<svg ', `<svg ${electricalSvgAttributes.side}="${side}" `);

/**
 * Adds the board's electrical document to a PCB SVG (charter D7): the root declares the document's major version and
 * the board drawn, and the document's canonical serialization, the same bytes the board GLB carries (I5), is the root's
 * first child, in `<metadata data-tau-electrical="application/json">`, outside any mirroring group. The text is ASCII
 * with `<`, `>` and `&` escaped, so it needs no XML escaping. The document is admitted as a reader would admit it
 * before it is written; a document that would be refused or warned about is left out with a kernel warning, and the
 * drawing is returned as it was (D9).
 *
 * @param svg - The PCB SVG, with its layers named.
 * @param circuit - The settled circuit JSON it was drawn from and the document's provenance.
 * @returns The SVG and any warning; a circuit without a board returns the SVG unchanged.
 */
export const withElectricalDocument = (
  svg: string,
  { circuitJson, producer }: { readonly circuitJson: ReadonlyArray<{ type: string }>; producer: ElectricalProducer },
): { readonly content: string; readonly issues: KernelIssue[] } => {
  const model = sharedElectricalModel(circuitJson, producer);
  if (!model) {
    return { content: svg, issues: [] };
  }
  const text = serializeElectrical(model.payload);
  const outcome = admitElectrical(text);
  const problems =
    outcome.status === 'admitted'
      ? outcome.warnings.map(({ code, path, message }) => `${code} at ${path}: ${message}`)
      : outcome.issues.map(({ code, path, message }) => `${code} at ${path}: ${message}`);
  if (problems.length > 0) {
    return {
      content: svg,
      issues: [
        {
          message: `The PCB view's electrical metadata was left out: ${problems.slice(0, 5).join('; ')}.`,
          code: 'RUNTIME',
          type: 'runtime',
          severity: 'warning',
          details: { producer: 'tscircuit', kind: 'electrical-metadata', problems },
        },
      ],
    };
  }
  const board = model.payload.boards[0]!.id;
  const root = svg.replace(
    '<svg ',
    `<svg ${electricalSvgAttributes.electrical}="${electricalSvgMajorVersion}" ${electricalSvgAttributes.board}="${board}" `,
  );
  const open = root.indexOf('>') + 1;
  const block = `<metadata ${electricalSvgAttributes.electrical}="${electricalSvgMetadataType}">${text}</metadata>`;
  return { content: `${root.slice(0, open)}${block}${root.slice(open)}`, issues: [] };
};

/** The copper classes in the order they are painted on one layer, first at the bottom: the reverse of the hit order. */
const copperPaintRank = { pour: 0, trace: 1, via: 2, pad: 3 } as const;
type CopperClass = keyof typeof copperPaintRank;

/** One child of an SVG element, as text: an element with its content, or text between elements. */
type SvgChild = { readonly text: string; readonly openTag: string | undefined };

/**
 * Splits an element's content into its children. The converter's output is well formed and escapes `<` and `>` in
 * text and attribute values, so tags can be matched one by one.
 *
 * @param content - The element's content.
 * @returns Its children, in order.
 */
const svgChildren = (content: string): SvgChild[] => {
  const children: SvgChild[] = [];
  let depth = 0;
  let start = 0;
  let cursor = 0;
  let openTag: string | undefined;
  for (const match of content.matchAll(/<(\/?)[a-z][^>]*?(\/?)>/giu)) {
    const [tag, closing, selfClosing] = match;
    if (depth === 0) {
      if (match.index > cursor) {
        children.push({ text: content.slice(cursor, match.index), openTag: undefined });
      }
      start = match.index;
      openTag = tag;
    }
    depth += closing === '/' ? -1 : selfClosing === '/' ? 0 : 1;
    if (depth === 0) {
      cursor = match.index + tag.length;
      children.push({ text: content.slice(start, cursor), openTag });
    }
  }
  if (cursor < content.length) {
    children.push({ text: content.slice(cursor), openTag: undefined });
  }
  return children;
};

/**
 * The copper class of a drawn element, as the electrical document's hit test ranks it: the pour with the mask the
 * converter lays over it, traces (alone, masked by the pour or covered by mask), vias, and pads with plated holes.
 *
 * @param openTag - The element's opening tag.
 * @returns The class, or `undefined` for anything that is not copper.
 */
const copperClassOf = (openTag: string): CopperClass | undefined => {
  const type = /\sdata-type="([^"]+)"/u.exec(openTag)?.[1];
  const className = /\sclass="([^"]+)"/u.exec(openTag)?.[1];
  if (type === 'pcb_copper_pour' || className === 'pcb-soldermask-covered-pour') {
    return 'pour';
  }
  if (type === 'pcb_trace' || type === 'pcb_trace_soldermask' || className === 'pcb-trace-mask-group') {
    return 'trace';
  }
  if (type === 'pcb_via') {
    return 'via';
  }
  return type === 'pcb_smtpad' || type === 'pcb_plated_hole' || type === 'pcb_plated_hole_drill' ? 'pad' : undefined;
};

/**
 * How near a copper layer lies to the side the view looks at: 0 for the outer layer of the other side, growing toward
 * the viewed side. A via or plated hole, drawn once for the stack (`through`), is on the viewed side's outer layer.
 *
 * @param pcbLayer - The converter's `data-pcb-layer`.
 * @param side - The side seen.
 * @returns The nearness; a later layer is painted over an earlier one.
 */
const layerNearness = (pcbLayer: string | undefined, side: PcbSide): number => {
  if (pcbLayer === 'through') {
    return 1000;
  }
  const inner = /^inner(\d+)$/u.exec(pcbLayer ?? '')?.[1];
  const fromTop = pcbLayer === 'bottom' ? 1000 : inner === undefined ? 0 : Number(inner);
  return side === 'top' ? 1000 - fromTop : fromTop;
};

/**
 * Puts one element's copper children in the order the document hits them, and recurses into the copper the converter
 * clips to the mask openings of one side. See {@link withCopperInHitOrder}.
 *
 * @param content - The element's content.
 * @param side - The side seen.
 * @returns The content, its copper reordered.
 */
const copperInHitOrder = (content: string, side: PcbSide): string => {
  const children = svgChildren(content).flatMap((child): SvgChild[] => {
    const tag = child.openTag ?? '';
    // The traces are painted over the pour now, so the mask that hid them inside it, and its definition, go.
    if (tag.startsWith('<defs') && tag.includes('class="copper-pour-trace-mask-defs"')) {
      return [];
    }
    if (tag.includes('class="pcb-trace-mask-group"')) {
      const openTag = tag.replace(/\smask="url\(#copper-pour-trace-mask-[^"]*\)"/u, '');
      return [{ openTag, text: openTag + child.text.slice(tag.length) }];
    }
    if (tag.includes('data-type="pcb_soldermask_opening_layer"')) {
      // The copper seen through one side's mask openings is a clipped group of its own.
      return [
        {
          openTag: tag,
          text: child.text.replace(
            /<g clip-path="url\(#pcb-soldermask-openings-[^"]*\)">.*(?=<\/g><\/g>$)/su,
            (match: string) => {
              const open = match.indexOf('>') + 1;
              return `${match.slice(0, open)}${copperInHitOrder(match.slice(open), side)}`;
            },
          ),
        },
      ];
    }
    return [child];
  });
  const copper = children.flatMap((child, index) => {
    const copperClass = child.openTag === undefined ? undefined : copperClassOf(child.openTag);
    return copperClass === undefined
      ? []
      : [
          {
            child,
            index,
            rank: copperPaintRank[copperClass],
            // A group of masked traces names no layer itself; its paths do.
            nearness: layerNearness(/\sdata-pcb-layer="([^"]+)"/u.exec(child.text)?.[1], side),
          },
        ];
  });
  if (copper.length === 0) {
    return children.map(({ text }) => text).join('');
  }
  const first = copper[0]!.index;
  const last = copper.at(-1)!.index;
  const painted = copper
    .toSorted((left, right) => left.nearness - right.nearness || left.rank - right.rank || left.index - right.index)
    .map(({ child }) => child);
  const copperIndices = new Set(copper.map(({ index }) => index));
  const between = children.slice(first, last + 1).filter((_, offset) => !copperIndices.has(first + offset));
  return [...children.slice(0, first), ...painted, ...between, ...children.slice(last + 1)]
    .map(({ text }) => text)
    .join('');
};

/**
 * Paints the copper in the order the board's electrical document hits it (electronics viewer charter D5, gate G2), so
 * what a person sees on top is what a pointer there finds. Seen from `side`, a nearer layer is painted over a farther
 * one, and on one layer pours first, then traces, vias and pads. Vias and plated holes, drawn once for the stack, are
 * on the viewed side's outer layer. Within a class the converter's order is kept.
 *
 * The converter differs in three ways, which this undoes: it paints a layer's pour over its traces and masks the
 * traces out inside the pour, so a same-net trace there could not be seen; it paints vias and plated holes over every
 * layer's pads; and it orders inner layers by number whichever side is seen. Anything between the first and last
 * copper element that is not copper (silkscreen, paste, mask over pads, pin numbers, check markers) is painted after
 * the copper, in its own order, so it stays above all of it. The masks and clips of the pour and the mask openings are
 * kept; only the pour's trace mask goes.
 *
 * @param svg - The PCB SVG from the converter.
 * @param side - The side the view looks at.
 * @returns The SVG with its copper in hit order.
 */
export const withCopperInHitOrder = (svg: string, side: PcbSide): string => {
  const open = svg.indexOf('>') + 1;
  const close = svg.lastIndexOf('</svg>');
  return close < open
    ? svg
    : `${svg.slice(0, open)}${copperInHitOrder(svg.slice(open, close), side)}${svg.slice(close)}`;
};

/**
 * Draws the PCB view of a settled circuit.
 *
 * Fabrication notes are off by default in the fabrication palette, which shows the board as fabricated, and on in the
 * engineering palette. The copper is painted in hit order for the side seen. The bottom side is mirrored; its
 * declared `data-real-to-screen-transform` is mirrored with it. Every drawn element names its layer and the root its
 * side; the electrical document is added by {@link withElectricalDocument}, after the kernel has the producer it shares
 * with the board GLB.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param options - The view's options.
 * @returns The PCB SVG, without a `viewBox`.
 */
export const renderPcbView = (circuitJson: ReadonlyArray<{ type: string }>, options: PcbViewOptions = {}): string => {
  const { palette = 'fabrication', side = 'top', layer } = options;
  const converted = convertCircuitJsonToPcbSvg(circuitJson as AnyCircuitElement[], {
    ...pcbPaletteOptions({ palette, side, layer }, circuitJson),
    showPinNumbers: options.pinNumbers,
    showCourtyards: options.courtyards,
    showSolderPaste: options.paste,
    showFabricationNotes: options.fabricationNotes ?? palette === 'engineering',
    matchBoardAspectRatio: true,
    drawPaddingOutsideBoard: true,
  });
  const drawn = withCopperInHitOrder(converted, side);
  const scaled = strokeAlphabetText(withPcbScale(withoutContentFrame(withOpaqueBoardMask(drawn)), circuitJson));
  const themed = withTauSide(withTauLayers(withStyle(scaled, pinNumberCss(scaled)), circuitJson), side);
  return side === 'bottom' ? mirrored(themed) : themed;
};
