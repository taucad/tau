# Rev0 Logo

Parametric 2D brandmark for Rev0, Tau's native iPhone and iPad app. A heavy pixel "R0" in black and white, pushed one cell out of the page like an extruded solid, which is what the app does to a sentence. The zero carries the slash that tells it from an O. Two greys carry the sides; there is no other colour.

The letters are kept as small bitmaps in `main.ts`: two for the mark, and two more for the wordmark. They are laid on a grid of fine pixels, three to a cell, and every fine pixel is a letter, a side that looks right, a side that looks down, or nothing. Each group of touching pixels of one kind is traced into one outline, so there are no seams between pixels at any size.

## Part Census

| Region      | Count | Construction                                            |
| ----------- | ----: | ------------------------------------------------------- |
| Letters     |     1 | Outlines of an R, 11 × 15 cells, and a 0, 12 × 15 cells |
| Right sides |     1 | Fine pixels beside a letter, within the depth           |
| Undersides  |     1 | Fine pixels under a letter, within the depth            |
| Ground      |     1 | Rounded square, the corner of the Tau badge. `ground`   |

The letters come first, because the runtime's 2D preview strokes the first drawing it is given. The ground is off unless `ground` is set. With `depth` at 0 the mark is flat and the two sides are left out. There are no BRep parts, interfaces, or GeoSpec selectors.

## Construction Datums

| Datum                   | Value                                                             |
| ----------------------- | ----------------------------------------------------------------- |
| Brand coordinate system | `512 × 512` SVG view box, shared with the Tau logo                |
| Fine pixel              | `4.8`, so the letters are `360` wide                              |
| Placement               | Letters alone centred across, `76` each side; depth counted down  |
| Cell                    | `3` fine pixels                                                   |
| Letter grid             | `25 × 15` cells, two of them the gap                              |
| Stroke                  | `3` cells                                                         |
| Depth                   | `1` cell, down and to the right, stepped one fine pixel at a time |
| Tile corner             | `111` (`0.2167` of the side)                                      |
| On black                | Letters `#ffffff`, right sides `#9c9c9c`, undersides `#5a5a5a`    |
| On a light ground       | Letters `#000000`, right sides `#6f6f6f`, undersides `#a9a9a9`    |

## Design

- **One idea.** The letters stand out of the page. Nothing else is added, and the system's own shadows and highlights are left to the system.
- **Filled, heavy shapes.** A stroke is a fifth of the letter's height, so the mark holds at the 20-point size of a notification. Thin lines and fine detail do not.
- **The slash is part of the zero.** It runs from corner to corner of the counter and joins the ring at both ends, so the zero is one shape and the two slots beside it are its only openings.
- **Two versions.** The raised mark is for the icon and large uses. The flat mark, `depth` 0, is for small sizes and for one colour.
- **The letters are centred, not the letters and their sides.** The white part is what the eye reads as the mark, so it has the same space on its left and right. The sides stand in the space on the right.
- **Black and white only.** The greys are there to tell the sides apart. A tinted Home Screen colours all of it.

The letterforms are Rev0's own. They follow no font, and no font file is included here.

## Wordmark

`word` spells the whole name, "Rev0", for places with room for it: the head of a list, a first screen, a page about the product. It is not a second style. The R and the zero are the mark's own bitmaps, and between them stand an e and a v of 11 × 15 cells, with the same strokes, gap, sides and tones. They are small letters drawn as tall as the R and the zero, so that the name is one solid block. It is `51 × 15` cells and one more for the depth.

Use the R0 mark where the place is square or small, and the wordmark where it is wide. Under about 20 points of height, use the flat R0 mark.

## Verification

Regenerate the SVG artifact, then check that it has not drifted:

```bash
pnpm exec tsx libs/tau-examples/src/kernels/replicad/rev0-logo/generate-logo.ts
pnpm exec tsx libs/tau-examples/src/kernels/replicad/rev0-logo/generate-logo.ts --check
pnpm nx check-thumbnails tau-examples
```

`--app <directory>` writes the files the app uses instead:

- `icon.png`, `icon-dark.png` and `icon-tinted.png` for the Home Screen. The first and last are opaque; the dark one is clear around the mark, because the system supplies its ground.
- `layers/letters.svg`, `layers/right.svg` and `layers/under.svg`, one file a layer, for an Icon Composer document.
- `wordmark.svg` and `wordmark-dark.svg`, the wordmark for the app's own screens.
- `mark.svg` and `mark-dark.svg` for the app's own screens, and `mark-flat.svg` and `mark-flat-dark.svg` for small sizes.

GeoSpec currently accepts mesh and BRep evidence, not 2D SVG drawings; the generated-asset check and runtime thumbnail drift gate cover this example instead.

## Benchmark Prompt

> Draw the letters R0 as a parametric 2D Replicad drawing in a 512 by 512 coordinate system, as heavy pixel lettering that stands one cell out of the page. Keep the R as a bitmap of 11 by 15 cells and the zero as one of 12 by 15, with strokes three cells wide and a slash across the zero that joins its ring at both ends. Lay them two cells apart on a grid of fine pixels, three to a cell. A fine pixel off the letters is a side when a letter lies up and to the left of it within the depth: an underside if it is under that letter, a right side if it is beside it. Trace each group of touching fine pixels of one kind into a single closed outline with its holes cut out. Return the letters in white, the right sides and the undersides in two greys, and an optional black rounded square behind them, and export the drawing as SVG.

## Render Packet

- `wordmark.svg` and `wordmark-dark.svg` - the wordmark on nothing, for a light ground and for a dark one.
- `rev0.svg` - canonical generated vector render: the tile, the two sides and the letters.
- `thumbnail.webp` - preview rasterized from the runtime's 2D SVG artifact, which strokes the letters rather than filling them, and verified by the thumbnail drift gate.
