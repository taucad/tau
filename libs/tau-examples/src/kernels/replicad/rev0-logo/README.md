# Rev0 Logo

Parametric 2D brandmark for Rev0, Tau's native iPhone and iPad app. "R0" on a pixel grid, on a near-black tile, with the slash that tells a zero from an O picked out in Tau's teal.

The letters are kept as two small bitmaps in `main.ts`. Each group of touching pixels is traced into one outline, so there are no seams between pixels at any size.

## Part Census

| Region  | Count | Construction                                             |
| ------- | ----: | -------------------------------------------------------- |
| Ground  |     1 | Rounded square, the corner of the Tau badge. `ground`    |
| Letters |     1 | Outlines of an R and a 0, 13 × 19 pixels each            |
| Slash   |     1 | Six blocks of 2 × 2 pixels, each one pixel further along |

The ground is off unless `ground` is set, because the runtime's 2D preview strokes the first drawing it is given. There are no BRep parts, interfaces, or GeoSpec selectors.

## Construction Datums

| Datum                   | Value                                                      |
| ----------------------- | ---------------------------------------------------------- |
| Brand coordinate system | `512 × 512` SVG view box, shared with the Tau logo         |
| Pixel                   | `13`, so every edge is a whole pixel of a 1024 px app icon |
| Letter grid             | `28 × 19` pixels, two of them the gap, centred             |
| Stroke                  | `2` pixels                                                 |
| Tile corner             | `111` (`0.2167` of the side)                               |
| Letters                 | `#ffffff` on `#0d0f0f`                                     |
| Slash                   | `#1fc0a0`, or `#00836b` where the mark stands on white     |

## Letterforms

The letters are read cell by cell from Geist Pixel Square, the pixel face of the Geist family, whose zero carries the slash. One pixel is added at the R's waist, where bowl and leg would otherwise meet at a bare corner, and the slash is a colour of its own.

Geist Pixel is Copyright (c) 2023 Vercel, in collaboration with basement.studio, under the [SIL Open Font License 1.1](https://openfontlicense.org), which allows artwork made with the font. No font file is included here. This is Rev0's own mark and has no connection with Vercel or its products.

## Verification

Regenerate the SVG artifact, then check that it has not drifted:

```bash
pnpm exec tsx libs/tau-examples/src/kernels/replicad/rev0-logo/generate-logo.ts
pnpm exec tsx libs/tau-examples/src/kernels/replicad/rev0-logo/generate-logo.ts --check
pnpm nx check-thumbnails tau-examples
```

`--app <directory>` writes the files the app uses instead: `icon.png`, `icon-dark.png` and `icon-tinted.png` for the Home Screen, and `mark.svg` and `mark-dark.svg` for its own screens.

GeoSpec currently accepts mesh and BRep evidence, not 2D SVG drawings; the generated-asset check and runtime thumbnail drift gate cover this example instead.

## Benchmark Prompt

> Draw the letters R0 as a parametric 2D Replicad drawing in a 512 by 512 coordinate system, as pixel lettering, with an optional near-black rounded square behind it. Keep each letter as a bitmap of 13 by 19 cells with strokes two cells wide, and trace each group of touching cells into a single closed outline with its holes cut out. Give the zero a diagonal slash made of six blocks of two by two cells, as a separate drawing in teal; the letters are white. Return only the 2D drawing and export it as SVG.

## Render Packet

- `rev0.svg` - canonical generated vector render: the tile, the two letters and the slash.
- `thumbnail.webp` - preview rasterized from the runtime's 2D SVG artifact, which strokes the letters rather than filling them, and verified by the thumbnail drift gate.
