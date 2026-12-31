#!/usr/bin/env node
/**
 * Loads the built extension in Chromium and checks that it colours real GitHub pages, signed out.
 *
 * GitHub's markup is not ours and changes without notice, so this runs against the live site and not in CI.
 * Run it after changing the extension, or when highlighting stops working.
 *
 * Optional env vars:
 *   CHROMIUM_PATH  Chromium to use instead of Playwright's own
 *
 * Usage:
 *   pnpm nx check-github github-highlighter
 *
 * Exit codes:
 *   0  Every page is coloured as expected
 *   1  A page is not
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repository = 'https://github.com/taucad/tau';
const cjson = 'apps/ui/copy-files-from-to.cjson';
const anchor = `#diff-${createHash('sha256').update(cjson).digest('hex')}`;

/** Each page, and a class with text it must colour. A page without one must stay as GitHub made it. */
const pages: ReadonlyArray<Readonly<{ name: string; path: string; expected?: readonly [string, string] }>> = [
  {
    name: 'USD file',
    path: '/blob/main/apps/desktop/macos/fixtures/usda/cube.usda',
    expected: ['tok-meta', '#usda 1.0'],
  },
  {
    name: 'KCL file',
    path: '/blob/main/libs/tau-examples/src/standalone/zoo/main.kcl',
    expected: ['tok-meta', '@settings'],
  },
  { name: 'CJSON file', path: `/blob/main/${cjson}`, expected: ['tok-property', '"copyFiles"'] },
  {
    name: 'NDJSON file',
    path: '/blob/main/packages/agent-host/specs/SeamDelivery/seeded/crash-after-append.ndjson',
    expected: ['tok-string', '"send"'],
  },
  {
    name: 'template file',
    path: '/blob/main/.agents/skills/create-repo/templates/tsdown.config.ts__tmpl__',
    expected: ['tok-keyword', 'import'],
  },
  { name: 'TypeScript file', path: '/blob/main/libs/grammars/src/highlight.ts' },
  // This commit removes lines, so both sides of the diff are covered.
  {
    name: 'unified diff',
    path: `/commit/c6b64359a4${anchor}`,
    expected: ['tok-string', '"public/draco_decoder_gltf.wasm"'],
  },
  {
    name: 'split diff',
    path: `/commit/c6b64359a4?diff=split${anchor}`,
    expected: ['tok-string', '"public/draco_decoder_gltf.wasm"'],
  },
];

const extension = fileURLToPath(new URL('../dist', import.meta.url));
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  executablePath: process.env['CHROMIUM_PATH'],
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--load-extension=${extension}`],
});

const results = await Promise.all(
  pages.map(async ({ name, path, expected }) => {
    const page = await context.newPage();
    try {
      await page.goto(`${repository}${path}`, { waitUntil: 'domcontentloaded' });
      if (expected) {
        await page.waitForFunction(
          ([className, text]) =>
            [...(CSS.highlights.get(className) ?? [])].some((range) => (range as Range).toString() === text),
          expected,
          { timeout: 30_000 },
        );
      } else {
        await page.locator('.react-file-line [class^="pl-"]').first().waitFor();
        await page.waitForTimeout(1000);
        if (await page.evaluate(() => CSS.highlights.size > 0)) {
          throw new Error('GitHub highlights this page, and the extension coloured it too');
        }
      }
      console.log(`✓ ${name}`);
      return true;
    } catch (error) {
      console.error(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }),
);
await context.close();
process.exitCode = results.every(Boolean) ? 0 : 1;
