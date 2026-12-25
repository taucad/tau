/**
 * Writes the Rev0 brand assets.
 *
 *   tsx generate-logo.ts                # write rev0.svg
 *   tsx generate-logo.ts --check        # fail if it has drifted
 *   tsx generate-logo.ts --app <dir>    # write the iOS app's icons and mark into <dir>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import openCascade from 'replicad-opencascadejs';
import { setOC } from 'replicad';
import sharp from 'sharp';
import { createRev0Logo, defaultParams, palette } from './main.js';

setOC(openCascade);

const brandBox = 512;
/** Apple's single-size app icon. */
const iconSize = 1024;

const formatPath = (path: string): string =>
  path.replaceAll(/-?\d+(?:\.\d+)?/g, (value) =>
    String(Number(Number(value).toFixed(3))),
  );

type Colours = { letters: string; slash: string };

/** The mark's paths, recoloured, on whatever ground the caller supplies. */
const markPaths = ({ letters, slash }: Colours, pixel?: number): string =>
  createRev0Logo({
    ...defaultParams,
    pixel: pixel ?? defaultParams.pixel,
  })
    .map(
      ({ shape, name }) =>
        `<path fill="${name === 'Slash' ? slash : letters}" fill-rule="evenodd" d="${shape
          .toSVGPaths()
          .flat()
          .map((path) => formatPath(path))
          .join(' ')}"/>`,
    )
    .join('');

const document = (
  body: string,
  viewBox = `0 0 ${brandBox} ${brandBox}`,
): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;

const groundPath = createRev0Logo({ ...defaultParams, ground: true })[0]!
  .shape.toSVGPaths()
  .flat()
  .map((path) => formatPath(path))
  .join(' ');

const logo = document(
  `<path fill="${palette.ground}" d="${groundPath}"/>${markPaths(palette)}`,
);

const appFlag = process.argv.indexOf('--app');
if (appFlag === -1) {
  const output = join(dirname(fileURLToPath(import.meta.url)), 'rev0.svg');
  if (process.argv.includes('--check')) {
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

  // The system rounds the corners itself, so the ground is square and full-bleed.
  const icon = async (
    name: string,
    colours: Colours,
    ground?: string,
  ): Promise<void> => {
    const background = ground
      ? `<rect width="${brandBox}" height="${brandBox}" fill="${ground}"/>`
      : '';
    const image = sharp(
      Buffer.from(document(background + markPaths(colours))),
      {
        density: (72 * iconSize) / brandBox,
      },
    ).resize(iconSize, iconSize);
    // An app icon with an alpha channel is refused by App Store Connect.
    await (ground ? image.removeAlpha() : image)
      .png()
      .toFile(join(directory, name));
  };
  await icon('icon.png', palette, palette.ground);
  // The system puts its own dark ground behind the dark icon.
  await icon('icon-dark.png', palette);
  // The tinted icon is a greyscale picture that iOS colours.
  await icon(
    'icon-tinted.png',
    { letters: '#ffffff', slash: '#8c8c8c' },
    '#000000',
  );

  // Cropped to the letters: 28 by 19 pixels, whatever the tile's margin was.
  const height = (brandBox * 19) / 28;
  const crop = `0 ${(brandBox - height) / 2} ${brandBox} ${height}`;
  const mark = (letters: string, slash: string): string =>
    document(markPaths({ letters, slash }, brandBox / 28), crop).replace(
      '<svg ',
      '<svg width="280" height="190" ',
    );
  writeFileSync(join(directory, 'mark.svg'), mark('#0d0f0f', '#00836b'));
  writeFileSync(join(directory, 'mark-dark.svg'), mark('#ffffff', '#1fc0a0'));
}
