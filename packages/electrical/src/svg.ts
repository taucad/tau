/**
 * The attribute names of the SVG carrier: what a PCB drawing adds so a reader finds the electrical document, the
 * board and side it shows, the board's extent and each drawn element's layer. Every name is a `data-*` attribute that
 * renderers ignore, so the picture is unchanged in any SVG viewer.
 *
 * - `marker`: on the root, the document's major version (`"1"`) when a metadata block is present; on the block,
 *   its media type, {@link electricalSvgMetadataType}.
 * - `board`: on the root, the id of the board drawn (`board:0`).
 * - `side`: on the root, `top` or `bottom`, the side the drawing is seen from.
 * - `boardExtent`: on the root, the board's own extent as `minX minY maxX maxY` in board millimetres, independent of
 *   the drawing's padding. It needs no metadata block.
 * - `layer`: on every drawn element, the layer id it belongs to (`layer:top`).
 * - `id`: on a drawn element tied to exactly one object (`pad:u1.1`). Optional; readers must not depend on it.
 *
 * The board-to-drawing transform stays `data-real-to-screen-transform`, which is not Tau's own attribute.
 *
 * @public
 *
 * @example <caption>Find the metadata block of a sanitised PCB SVG</caption>
 * ```typescript
 * import { electricalSvgAttributes, electricalSvgMetadataType } from '@taucad/electrical';
 *
 * const selector = `metadata[${electricalSvgAttributes.marker}="${electricalSvgMetadataType}"]`;
 * console.log(selector); // 'metadata[data-tau-electrical="application/json"]'
 * ```
 */
export const electricalSvgAttributes = {
  marker: 'data-tau-electrical',
  board: 'data-tau-board',
  side: 'data-tau-side',
  boardExtent: 'data-tau-board-extent',
  layer: 'data-tau-layer',
  id: 'data-tau-id',
} as const;

/**
 * The media type the SVG metadata block declares in its `data-tau-electrical` attribute; the block's text is the
 * document's canonical serialization.
 *
 * @public
 */
export const electricalSvgMetadataType = 'application/json';
