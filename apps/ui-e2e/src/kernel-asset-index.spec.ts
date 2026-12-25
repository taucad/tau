/* oxlint-disable no-await-in-loop -- Each kernel is opened in turn: the oracle reads what that kernel's fixture transferred. */
import { describe, expect, inject, test } from 'vitest';
import { page as selectors } from 'vitest/browser';
import * as target from '#support/external-target.js';

/** The fields of `tau-kernel-assets.json` (`apps/ui/scripts/kernel-asset-index.ts`) this spec reads. */
type KernelAssetIndex = Readonly<{
  schema: string;
  packs: Readonly<
    Record<
      string,
      Readonly<{
        requires: readonly string[];
        variants: ReadonlyArray<
          Readonly<{
            target: Readonly<{ runtime: string; threads?: boolean }>;
            files: ReadonlyArray<Readonly<{ url: string; kind: string }>>;
          }>
        >;
      }>
    >
  >;
}>;

/**
 * One fixture per browser kernel that has one to open, by its runtime kernel id (the index's pack id,
 * `KernelPlugin.id`). Manifold, OpenCascade.js and Zoo have no builtin example or test fixture the fixture route seeds,
 * and PicoGK's browser host is a remote payload outside the index.
 */
const kernelFixtures = [
  ['replicad', 'replicad.hollow-box'],
  ['picovoxel', 'picovoxel.hello-world'],
  ['jscad', 'jscad.cube'],
  ['openrscad', 'openscad.fluted-vase'],
  ['smlib', 'smlib.parametric-plate'],
  ['tscircuit', 'tscircuit.led-board'],
] as const;

const isolated = inject('crossOriginIsolation');

/** Every file of a pack's variants. */
const packFiles = (index: KernelAssetIndex, id: string): Set<string> =>
  new Set(index.packs[id]?.variants.flatMap(({ files }) => files.map(({ url }) => url)));

/** The variant this host selects: the threaded build only where the page is cross-origin isolated. */
const selectedVariant = (index: KernelAssetIndex, id: string) => {
  const variants = index.packs[id]?.variants ?? [];
  return variants.find(({ target: { threads } }) => threads === undefined || threads === isolated);
};

/** Open a fixture as a server serving only the kernel's selected variant and the core pack would: every other indexed file is refused. */
const openFromPack = async (kernel: string, locator: string) => {
  await target.navigate('/');
  const index = await target.evaluate(async () => {
    const response = await fetch('/tau-kernel-assets.json');
    return response.json() as Promise<KernelAssetIndex>;
  });
  expect(index.schema).toBe('tau-kernel-assets-v1');

  const variant = selectedVariant(index, kernel);
  const allowed = new Set([...(variant?.files.map(({ url }) => url) ?? []), ...packFiles(index, 'core')]);
  const indexed = new Set(Object.keys(index.packs).flatMap((id) => [...packFiles(index, id)]));
  const refused = [...indexed].filter((url) => !allowed.has(url));
  expect(refused.length, 'other kernels have pack files to refuse').toBeGreaterThan(0);
  await target.refuseTargetPaths(refused);
  await target.startObservedRequests();

  await target.navigate(`/__e2e/example-fixture?locator=${locator}`);
  expect(await target.evaluate(() => globalThis.crossOriginIsolated)).toBe(isolated);
  await target.expectUrl(/\/w\/[^/]+\/[^/]+/u, 60_000);
  await target.expectVisible(selectors.getByTestId('cad-viewer-canvas-region').getByCss('canvas').first(), 120_000);
  await target.click(selectors.getByRole('button', { name: /^decline$/iu }), { timeout: 5000 }).catch(() => {
    /* No consent prompt on this profile. */
  });
  await target.expectGeometryFramed();
  return { variant, allowed, indexed };
};

/*
 * KA1 (kernel asset delivery blueprint): for each browser kernel and the variant its isolation selects, the requests
 * the fixture makes are a subset of that variant and the core pack among the indexed files, every WebAssembly module
 * it requests is indexed there, and it renders while every other kernel's pack file and the other variant's files are
 * refused, as a server serving only that kernel's pack and core would.
 */
describe('Kernel asset index', () => {
  for (const [kernel, locator] of kernelFixtures) {
    test(`should render ${locator} from the ${kernel} pack and core alone`, async () => {
      const { variant, allowed, indexed } = await openFromPack(kernel, locator);
      await target.delay(3000);

      const requested = await target.readObservedRequests(false);
      const outside = requested.filter((path) => indexed.has(path) && !allowed.has(path));
      expect(outside, `${kernel} requested another kernel's pack file`).toEqual([]);
      const unindexedWasm = requested.filter((path) => path.endsWith('.wasm') && !allowed.has(path));
      expect(unindexedWasm, `${kernel} requested WebAssembly its pack and core do not list`).toEqual([]);
      // A kernel whose every file is shared (jscad) has no pack; any other ran from its own.
      const own = new Set(variant?.files.map(({ url }) => url));
      if (own.size > 0) {
        expect(
          requested.some((path) => own.has(path)),
          `${kernel} ran from its pack`,
        ).toBe(true);
      }
    }, 300_000);
  }

  /*
   * KA1p: every PicoVoxel export replays the exact lane on the serial `pico.wasm`, whatever the isolation, so the
   * threaded variant lists that file as well as `pico-multi`: an export completes from the variant and core alone.
   */
  test('should export picovoxel.hello-world from the picovoxel variant and core alone', async () => {
    const { allowed, indexed } = await openFromPack('picovoxel', 'picovoxel.hello-world');

    await target.click(selectors.getByRole('button', { name: 'Search', exact: true }));
    await target.fill(selectors.getByPlaceholder('Search projects, chats, and actions…'), 'Export');
    await target.click(selectors.getByRole('option', { name: /^Export(?:\s|$)/u }));
    const panel = selectors.getByCss('[data-slot="export-panel-body"]');
    await target.expectVisible(panel, 15_000);
    const picker = panel.getByRole('button', { name: 'Export format' });
    await target.expectVisible(picker, 15_000);
    await target.click(picker);
    await target.click(selectors.getByCss('[cmdk-item][data-value="stl"]'));
    const file = await target.download(panel.getByRole('button', { name: /^Export stl$/iu }));
    expect(file.suggestedFilename).toMatch(/\.stl$/u);

    const requested = await target.readObservedRequests(false);
    const outside = requested.filter((path) => indexed.has(path) && !allowed.has(path));
    expect(outside, 'picovoxel requested a file its variant and core do not list').toEqual([]);
  }, 300_000);
});
