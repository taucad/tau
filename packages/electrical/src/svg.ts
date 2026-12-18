/**
 * The attribute names of the SVG carrier: what a PCB drawing adds so a reader finds the electrical document, the
 * board and side it shows, the board's extent and each drawn element's layer. Every name is a `data-*` attribute that
 * renderers ignore, so the picture is unchanged in any SVG viewer.
 *
 * - `electrical` (`data-tau-electrical`): on the root, the document's major version,
 *   {@link electricalSvgMajorVersion}, when a metadata block is present; on the `<metadata>` block, its media type,
 *   {@link electricalSvgMetadataType}. A reader admits the block only when the root carries the major it understands,
 *   so a plain SVG, or one of a newer major, is left alone without a warning.
 * - `board`: on the root, the id of the board drawn (`board:0`).
 * - `side`: on the root, `top` or `bottom`, the side the drawing is seen from.
 * - `boardExtent`: on the root, the board's own extent as four space-separated numbers, `minX minY maxX maxY`, in
 *   board millimetres and in the unmirrored board frame (x right, y up, seen from the top), also on a bottom view;
 *   independent of the drawing's padding. It needs no metadata block.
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
 * const selector = `metadata[${electricalSvgAttributes.electrical}="${electricalSvgMetadataType}"]`;
 * console.log(selector); // 'metadata[data-tau-electrical="application/json"]'
 * ```
 */
export const electricalSvgAttributes = {
  electrical: 'data-tau-electrical',
  board: 'data-tau-board',
  side: 'data-tau-side',
  boardExtent: 'data-tau-board-extent',
  layer: 'data-tau-layer',
  id: 'data-tau-id',
} as const;

/**
 * The value of the root's `data-tau-electrical` attribute: the major version of the document the metadata block
 * carries. A reader compares it before admitting the block.
 *
 * @public
 */
export const electricalSvgMajorVersion = '1';

/**
 * The media type the SVG metadata block declares in its `data-tau-electrical` attribute; the block's text is the
 * document's canonical serialization.
 *
 * @public
 */
export const electricalSvgMetadataType = 'application/json';
