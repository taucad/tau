import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

/*
 * The installed-app icons `src/kernels/replicad/logo/generate-logo.ts` writes. The test lives outside the example's
 * directory because every file there ships with the example.
 */
const publicDirectory = join(import.meta.dirname, '../../../apps/ui/public');

type Raster = { readonly width: number; readonly height: number; readonly data: Uint8Array<ArrayBuffer> };

const readIcon = async (file: string): Promise<Raster> => {
  const { data, info } = await sharp(join(publicDirectory, file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
};

const pixelAt = ({ width, data }: Raster, x: number, y: number): number[] => {
  const offset = (y * width + x) * 4;
  return [...data.subarray(offset, offset + 4)];
};

const cornerPixels = (raster: Raster): number[][] => {
  const last = raster.width - 1;
  return [pixelAt(raster, 0, 0), pixelAt(raster, last, 0), pixelAt(raster, 0, last), pixelAt(raster, last, last)];
};

const opaqueWhite = [255, 255, 255, 255];

/** Counts pixels that are not opaque white and whose centre lies outside the centred circle of radius `fraction` × side. */
const markPixelsOutsideCircle = (raster: Raster, fraction: number): number => {
  const centre = raster.width / 2;
  const radius = raster.width * fraction;
  let count = 0;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      const outside = Math.hypot(x + 0.5 - centre, y + 0.5 - centre) > radius;
      if (outside && pixelAt(raster, x, y).some((channel) => channel !== 255)) {
        count++;
      }
    }
  }
  return count;
};

describe('Tau installed-app icons', () => {
  it('should give iOS a 180 px touch icon on opaque white with square corners', async () => {
    const icon = await readIcon('apple-touch-icon.png');

    expect([icon.width, icon.height]).toStrictEqual([180, 180]);
    expect(cornerPixels(icon)).toStrictEqual([opaqueWhite, opaqueWhite, opaqueWhite, opaqueWhite]);
  });

  it.each([
    ['android-chrome-192x192.png', 192],
    ['android-chrome-512x512.png', 512],
  ])('should keep the `any` icon %s transparent at its corners', async (file, size) => {
    const icon = await readIcon(file);

    expect([icon.width, icon.height]).toStrictEqual([size, size]);
    expect(cornerPixels(icon).map((pixel) => pixel[3])).toStrictEqual([0, 0, 0, 0]);
  });

  it.each([
    ['android-chrome-maskable-192x192.png', 192],
    ['android-chrome-maskable-512x512.png', 512],
  ])('should keep the maskable icon %s white to its edges with the mark inside the safe circle', async (file, size) => {
    const icon = await readIcon(file);

    expect([icon.width, icon.height]).toStrictEqual([size, size]);
    expect(cornerPixels(icon)).toStrictEqual([opaqueWhite, opaqueWhite, opaqueWhite, opaqueWhite]);
    // The maskable safe zone is the centred circle with a diameter of 80% of the side.
    expect(markPixelsOutsideCircle(icon, 0.4)).toBe(0);
  });
});
