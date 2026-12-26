/**
 * Writes the Rev0 brand assets.
 *
 *   tsx generate-logo.ts                # write rev0.svg
 *   tsx generate-logo.ts --check        # fail if it has drifted
 *   tsx generate-logo.ts --app <dir>    # write the iOS app's icons and marks into <dir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import openCascade from 'replicad-opencascadejs';
import { setOC } from 'replicad';
import sharp from 'sharp';
import {
  createRev0Logo,
  defaultParams,
  extent,
  faceNames,
  origin,
  palette,
  paletteOnLight,
  type Face,
} from './main.js';

setOC(openCascade);

const brandBox = 512;
/** Apple's single-size app icon. */
const iconSize = 1024;

const formatPath = (path: string): string =>
  path.replaceAll(/-?\d+(?:\.\d+)?/g, (value) =>
    String(Number(Number(value).toFixed(3))),
  );

type Tones = Record<Face, string>;
/** Back to front, the order they are painted in. */
const faces: Face[] = ['under', 'right', 'letters'];

/**
 * The mark's paths in the given tones, sides first so the letters lie on top.
 * `only` keeps one part, for a file that holds a single layer.
 */
const markPaths = (
  tones: Tones,
  depth = defaultParams.depth,
  only?: Face,
): string => {
  const drawings = createRev0Logo({ ...defaultParams, depth });
  return faces
    .filter((face) => !only || face === only)
    .flatMap((face) =>
      drawings
        .filter(({ name }) => name === faceNames[face])
        .map(
          ({ shape }) =>
            `<path fill="${tones[face]}" fill-rule="evenodd" d="${shape
              .toSVGPaths()
              .flat()
              .map((path) => formatPath(path))
              .join(' ')}"/>`,
        ),
    )
    .join('');
};

const document = (
  body: string,
  viewBox = `0 0 ${brandBox} ${brandBox}`,
  size = '',
): string =>
  `<svg ${size}xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;

const groundPath = createRev0Logo({ ...defaultParams, ground: true })
  .at(-1)!
  .shape.toSVGPaths()
  .flat()
  .map((path) => formatPath(path))
  .join(' ');

const logo = document(
  `<path fill="${palette.ground}" d="${groundPath}"/>${markPaths(palette)}`,
);

const appFlag = process.argv.indexOf('--app');
const check = process.argv.includes('--check');
if (appFlag !== -1 && check) {
  throw new Error('--check reads rev0.svg only; leave it out with --app');
}

if (appFlag === -1) {
  const output = join(dirname(fileURLToPath(import.meta.url)), 'rev0.svg');
  if (check) {
    if (readFileSync(output, 'utf8') !== logo) {
      throw new Error(`Generated logo differs: ${output}`);
    }
  } else {
    writeFileSync(output, logo);
  }
} else {
  const directory = process.argv[appFlag + 1];
  if (!directory) {
    throw new Error('--app needs a directory');
  }
  // One file a layer, for an Icon Composer document: the letters in front of their sides.
  const layers = join(directory, 'layers');
  mkdirSync(layers, { recursive: true });

  // The system rounds the corners itself, so the ground is square and full-bleed.
  const icon = async (name: string, ground?: string): Promise<void> => {
    const background = ground
      ? `<rect width="${brandBox}" height="${brandBox}" fill="${ground}"/>`
      : '';
    const image = sharp(
      Buffer.from(document(background + markPaths(palette))),
      {
        density: (72 * iconSize) / brandBox,
      },
    ).resize(iconSize, iconSize);
    // An app icon with an alpha channel is refused by App Store Connect.
    await (ground ? image.removeAlpha() : image)
      .png()
      .toFile(join(directory, name));
  };
  await icon('icon.png', palette.ground);
  // The system puts its own dark ground behind the dark icon.
  await icon('icon-dark.png');
  // The tinted icon is a greyscale picture that iOS colours, which the mark already is.
  await icon('icon-tinted.png', palette.ground);

  const square = `width="${iconSize}" height="${iconSize}" `;
  for (const part of faces) {
    writeFileSync(
      join(layers, `${part}.svg`),
      document(
        markPaths(palette, defaultParams.depth, part),
        undefined,
        square,
      ),
    );
  }

  // Cropped to the mark, whatever the tile's margin was. Points are fine pixels times two.
  const mark = (tones: Tones, depth: number): string => {
    const [width, height] = extent(depth).map(
      (count) => count * defaultParams.pixel,
    ) as [number, number];
    const crop = [...origin(depth, defaultParams.pixel), width, height]
      .map((value) => formatPath(String(value)))
      .join(' ');
    const points = (side: number): number => (side / defaultParams.pixel) * 2;
    return document(
      markPaths(tones, depth),
      crop,
      `width="${points(width)}" height="${points(height)}" `,
    );
  };
  const { depth } = defaultParams;
  writeFileSync(join(directory, 'mark.svg'), mark(paletteOnLight, depth));
  writeFileSync(join(directory, 'mark-dark.svg'), mark(palette, depth));
  // The flat mark, for small sizes and one-colour uses.
  writeFileSync(join(directory, 'mark-flat.svg'), mark(paletteOnLight, 0));
  writeFileSync(join(directory, 'mark-flat-dark.svg'), mark(palette, 0));
}
