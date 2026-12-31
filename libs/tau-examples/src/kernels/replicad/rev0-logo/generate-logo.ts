/**
 * Writes the Rev0 brand assets.
 *
 *   tsx generate-logo.ts                # write rev0.svg and the wordmarks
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

/** The mark, and the whole name. Each has a fine pixel with which it fits the brand box. */
const lettering = {
  mark: defaultParams,
  word: { ...defaultParams, word: true, pixel: 3 },
};
type Lettering = keyof typeof lettering;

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
  spelling: Lettering = 'mark',
): string => {
  const drawings = createRev0Logo({ ...lettering[spelling], depth });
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

/** Cropped to the letters, whatever the tile's margin was. Points are fine pixels times two. */
const cropped = (
  tones: Tones,
  depth: number,
  spelling: Lettering = 'mark',
): string => {
  const { pixel, word } = lettering[spelling];
  const [width, height] = extent(depth, word);
  const crop = [...origin(depth, pixel, word), width * pixel, height * pixel]
    .map((value) => formatPath(String(value)))
    .join(' ');
  return document(
    markPaths(tones, depth, undefined, spelling),
    crop,
    `width="${width * 2}" height="${height * 2}" `,
  );
};

/** The wordmark for a light ground and for a dark one. */
const wordmarks = {
  'wordmark.svg': cropped(paletteOnLight, defaultParams.depth, 'word'),
  'wordmark-dark.svg': cropped(palette, defaultParams.depth, 'word'),
};

const appFlag = process.argv.indexOf('--app');
const check = process.argv.includes('--check');
if (appFlag !== -1 && check) {
  throw new Error(
    '--check reads the files beside this one only; leave it out with --app',
  );
}

if (appFlag === -1) {
  const directory = dirname(fileURLToPath(import.meta.url));
  for (const [name, content] of Object.entries({
    'rev0.svg': logo,
    ...wordmarks,
  })) {
    const output = join(directory, name);
    if (!check) {
      writeFileSync(output, content);
    } else if (readFileSync(output, 'utf8') !== content) {
      throw new Error(`Generated logo differs: ${output}`);
    }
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

  const { depth } = defaultParams;
  writeFileSync(join(directory, 'mark.svg'), cropped(paletteOnLight, depth));
  writeFileSync(join(directory, 'mark-dark.svg'), cropped(palette, depth));
  // The flat mark, for small sizes and one-colour uses.
  writeFileSync(join(directory, 'mark-flat.svg'), cropped(paletteOnLight, 0));
  writeFileSync(join(directory, 'mark-flat-dark.svg'), cropped(palette, 0));
  for (const [name, content] of Object.entries(wordmarks)) {
    writeFileSync(join(directory, name), content);
  }
}
