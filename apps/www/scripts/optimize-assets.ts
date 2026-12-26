import { loadPlaywright, loadSharp } from '#tools/tooling.js';
import { droneImages } from '#www/content.js';
import type { DroneImage } from '#www/content.js';
import { wordmark } from '#www/wordmark.js';
/**
 * Rebuild responsive assets from Tau sources; no image service is used.
 *
 * The drone families are derived from masters that are not in this repository (`asset-provenance.json` records
 * their hashes and how each was made). Point `WWW_DRONE_MASTERS` at their directory to re-derive them; without it
 * the committed drone files are left as they are and only the other assets and the social card are rebuilt.
 */
import { resolve, join } from 'node:path';
import { readFile } from 'node:fs/promises';
const sharp = await loadSharp();
const { chromium } = await loadPlaywright();
const app = resolve(import.meta.dirname, '..');
const sources = {
  workspace: 'docs/assets/tau-desktop-light.webp',
  'workspace-dark': 'docs/assets/tau-desktop-dark.webp',
  quadcopter: 'libs/tau-examples/src/kernels/openscad/arq5-racing-quadcopter/thumbnail.webp',
  engine: 'libs/tau-examples/src/kernels/replicad/v8-engine/thumbnail.webp',
  'heat-exchanger': 'libs/tau-examples/src/kernels/replicad/heat-exchanger/thumbnail.webp',
};
await Promise.all(
  Object.entries(sources).map(async ([name, source]) => {
    const bytes = await readFile(resolve(app, '../..', source));
    // The workspace capture is small UI text shown about 1260 CSS px wide, so it needs retina widths and a
    // higher quality without chroma subsampling to stay sharp.
    const workspace = name.startsWith('workspace');
    await Promise.all(
      (workspace ? [640, 1280, 1920, 2560] : [480, 768]).map(async (width) => {
        await sharp(bytes)
          .resize({ width, withoutEnlargement: true })
          .webp(workspace ? { quality: 90, smartSubsample: true } : { quality: 80 })
          .toFile(join(app, 'public', `${name}-${width}.webp`));
      }),
    );
  }),
);
type Region = { left: number; top: number; width: number; height: number };
/** One drone family: its master, the region of the master it shows, and for an SVG master the raster scale. */
type DroneRecipe = {
  image: DroneImage;
  master: string;
  region: Region;
  svgScale?: number;
};
/**
 * Renders are 2400 x 1500; the schematic SVG is 1200 x 600 units and the board SVG 800 x 250. The schematic family
 * is a detail of the sheet around the flight controller's MCU, because the whole sheet is unreadable at this size.
 */
const droneRecipes: DroneRecipe[] = [
  {
    image: droneImages.hero,
    master: 'open-nose',
    region: { left: 0, top: 60, width: 2400, height: 1350 },
  },
  {
    image: droneImages.heroPhone,
    master: 'open-nose',
    region: { left: 330, top: 60, width: 1740, height: 1305 },
  },
  {
    image: droneImages.assembly,
    master: 'open-tail',
    region: { left: 75, top: 0, width: 2250, height: 1500 },
  },
  {
    image: droneImages.closed,
    master: 'closed-nose',
    region: { left: 0, top: 0, width: 2400, height: 1500 },
  },
  {
    image: droneImages.board,
    master: 'pcb',
    region: { left: 0, top: 0, width: 800, height: 250 },
    svgScale: 4,
  },
  {
    image: droneImages.schematic,
    master: 'schematic',
    region: { left: 456, top: 36, width: 300, height: 168.75 },
    svgScale: 8,
  },
];
const masters = process.env['WWW_DRONE_MASTERS'];
if (masters) {
  await Promise.all(
    droneRecipes.flatMap(({ image, master, region, svgScale }) =>
      (image.themed ? (['light', 'dark'] as const) : [undefined]).map(async (theme) => {
        const suffix = theme ? `-${theme}` : '';
        const file = join(masters, `wren-85-${master}${suffix}.${svgScale ? 'svg' : 'webp'}`);
        const scale = svgScale ?? 1;
        const crop = await sharp(file, svgScale ? { density: 72 * svgScale } : {})
          .extract({
            left: Math.round(region.left * scale),
            top: Math.round(region.top * scale),
            width: Math.round(region.width * scale),
            height: Math.round(region.height * scale),
          })
          .toBuffer();
        await Promise.all(
          image.widths.flatMap((width) => {
            const resized = sharp(crop).resize({
              width,
              height: Math.round((width * image.height) / image.width),
            });
            const base = join(app, 'public', `${image.name}${suffix}-${width}`);
            // Line art keeps full chroma so thin coloured traces and labels stay sharp.
            return [
              resized
                .clone()
                .avif(svgScale ? { quality: 62, chromaSubsampling: '4:4:4' } : { quality: 55 })
                .toFile(`${base}.avif`),
              resized
                .clone()
                .webp(svgScale ? { quality: 86, smartSubsample: true } : { quality: 80 })
                .toFile(`${base}.webp`),
            ];
          }),
        );
      }),
    ),
  );
}
const browser = await chromium.launch({
  ...(process.env['CHROME_CHANNEL']
    ? { channel: process.env['CHROME_CHANNEL'] }
    : { executablePath: process.env['CHROME_PATH'] }),
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
  });
  const fontBytes = await readFile(join(app, 'public/geist.woff2'));
  const font = fontBytes.toString('base64');
  const artBytes = await readFile(join(app, 'public/drone-closed-light-1280.webp'));
  const art = artBytes.toString('base64');
  await page.setContent(
    `<html><head><style>@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font})}body{margin:0;background:#fff;font-family:Geist,sans-serif;color:#1c1c1c;overflow:hidden}.frame{position:absolute;inset:0 40px;border-left:1px solid #e3e3e3;border-right:1px solid #e3e3e3}.rule{position:absolute;left:0;right:0;top:86px;border-top:1px solid #e3e3e3}main{position:absolute;left:84px;top:148px;width:560px}p{margin:0;font:500 16px/1 monospace;letter-spacing:2px;color:#6b6b6b;text-transform:uppercase}h1{font-size:76px;line-height:.98;letter-spacing:-3.5px;font-weight:600;margin:28px 0 0}em{font-style:normal;color:#0f7f78}.mark{position:absolute;left:84px;top:28px;height:32px;width:auto;fill:#1c1c1c}.mark .symbol{fill:#0f7f78}img{position:absolute;left:520px;top:110px;width:800px;height:500px;-webkit-mask-image:linear-gradient(to right,transparent,#000 22%),linear-gradient(to top,transparent,#000 14%);-webkit-mask-composite:source-in;mask-image:linear-gradient(to right,transparent,#000 22%),linear-gradient(to top,transparent,#000 14%);mask-composite:intersect}</style></head><body><img src="data:image/webp;base64,${art}"><div class="frame"></div><div class="rule"></div><svg class="mark" viewBox="${wordmark.viewBox}"><path class="symbol" fill-rule="evenodd" d="${wordmark.symbol}"/><path fill-rule="evenodd" d="${wordmark.letters}"/></svg><main><p>AI-native CAD</p><h1>Design hardware by <em>describing it.</em></h1></main></body></html>`,
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(app, 'public/social.png') });
} finally {
  await browser.close();
}
