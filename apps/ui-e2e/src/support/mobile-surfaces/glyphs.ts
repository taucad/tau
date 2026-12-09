import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/**
 * D26 (OP30): every Close, chip remove and search clear draws `CloseIcon`, the UI sprite's one-path ×, in place of
 * Lucide's two-path `X`. The geometry is the same; the anti-aliased pixels where the strokes cross are not, at every
 * size from 14px and at every device pixel ratio. Both glyphs carry `lucide-x`, so the region is the glyph's own box
 * in either build and nothing around it. The Close, remove or clear control that holds it is still hovered and
 * focused by the sweep, which compares everything around the glyph.
 */
export const closeGlyphChanges: readonly IntendedDesktopChange[] = [
  { id: 'D26', selector: 'svg.lucide-x', keepsSweep: true },
];

/**
 * A surface with the × glyph's change added to its own. The pixel diff applies it to every surface it shoots, as it
 * does the sidebar's and Home's, because a Close, a chip remove or a clear can be drawn on any of them.
 *
 * @param surface - A surface the pixel diff shoots.
 * @returns The surface, with the glyph's change after its own.
 */
export const withCloseGlyphChanges = (surface: MobileSurface): MobileSurface => ({
  ...surface,
  intendedDesktopChanges: [...surface.intendedDesktopChanges, ...closeGlyphChanges],
});
