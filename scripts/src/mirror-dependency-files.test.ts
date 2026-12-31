/* eslint-disable @typescript-eslint/naming-convention -- the fixtures are GitHub REST release fields */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  blobsKey,
  cadmpegEngineCaps,
  checkModelsServed,
  dependencyHosts,
  deviceModelFileCap,
  modelOfTag,
  modelPins,
  picogkLayerCap,
  checkServed,
  fetchPinned,
  layerOfTag,
  layerPins,
  parseLayer,
  parsePlan,
  parseRelease,
  releaseOfTag,
  releasePins,
  run,
  urlPins,
} from '#mirror-dependency-files.js';
import type { PlanRow, RetryPolicy } from '#mirror-dependency-files.js';

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(bytes).digest('hex');
const sri = (algorithm: 'sha256' | 'sha512', bytes: Uint8Array<ArrayBuffer>): string =>
  `${algorithm}-${createHash(algorithm).update(bytes).digest('base64')}`;

const darwin = encode('dotnet runtime for darwin-arm64');
const linux = encode('dotnet runtime for linux-x64');
const origin = (platform: string) => `https://builds.example.test/dotnet-runtime-${platform}.tar.gz`;
const file = (bytes: Uint8Array<ArrayBuffer>, urls: readonly string[], integrity = sri('sha512', bytes)) => ({
  name: 'dotnet',
  integrity,
  byteLength: bytes.byteLength,
  format: 'tar.gz',
  origin: { kind: 'url', urls },
  destination: 'dotnet',
});
const worker = {
  name: 'worker',
  integrity: sri('sha256', encode('worker')),
  byteLength: 6,
  format: 'tar.gz',
  origin: { kind: 'url', urls: ['https://dependencies.example.test/blobs/sha256/x'] },
  destination: 'tau-worker',
};
const manifest = (
  darwinFile = file(darwin, [origin('osx-arm64')]),
  linuxFile = file(linux, [origin('linux-x64')]),
) => ({
  schemaVersion: 1,
  kernels: { picogk: { requires: ['runtime'], extensions: ['cs'] } },
  dependencies: {
    runtime: [
      { target: { runtime: 'native', os: 'darwin', arch: 'arm64' }, files: [darwinFile, worker] },
      { target: { runtime: 'native', os: 'linux', arch: 'x64' }, files: [linuxFile, worker] },
    ],
  },
});

// A published cadmpeg-ts release as `GET /repos/taucad/cadmpeg-ts/releases/tags/v<version>` returns it.
const version = '0.1.0-beta.2';
const engineIds = [
  'catia',
  'creo',
  'f3d',
  'fcstd',
  'iges',
  'inventor',
  'nx',
  'pvz',
  'rhino',
  'sat',
  'sldprt',
  'step',
  'usd',
];
const engineBytes = new Map(engineIds.map((id) => [id, encode(`gzip of the ${id} engine`)]));
const download = (name: string, tag = `v${version}`) =>
  `https://github.com/taucad/cadmpeg-ts/releases/download/${tag}/${name}`;
const asset = (id: string, overrides: Readonly<Record<string, unknown>> = {}) => {
  const bytes = engineBytes.get(id) ?? encode(id);
  const name = `${id}_bg.wasm.gz`;
  return {
    name,
    state: 'uploaded',
    size: bytes.byteLength,
    digest: `sha256:${hex(bytes)}`,
    browser_download_url: download(name),
    ...overrides,
  };
};
const release = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: false,
  published_at: '2026-11-18T04:15:09Z',
  assets: [
    ...engineIds.map((id) => asset(id)),
    {
      name: 'engines.sha256',
      state: 'uploaded',
      size: 10,
      digest: `sha256:${'0'.repeat(64)}`,
      browser_download_url: download('engines.sha256'),
    },
  ],
  ...overrides,
});
const releaseApi = `https://api.github.com/repos/taucad/cadmpeg-ts/releases/tags/v${version}`;

// A published Tau PicoGK layer release as `GET /repos/taucad/tau/releases/tags/picogk-layer-<16 hex>` returns it.
const layerBytes = encode('tar.gz of the Tau PicoGK darwin-arm64 layer');
const layerHex = hex(layerBytes);
const layerRelease = `picogk-layer-${layerHex.slice(0, 16)}`;
const layerAsset = 'tau-picogk-layer-darwin-arm64.tar.gz';
const layerDownload = (name: string, tag = layerRelease) =>
  `https://github.com/taucad/tau/releases/download/${tag}/${name}`;
const layerAssetBody = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  name: layerAsset,
  state: 'uploaded',
  size: layerBytes.byteLength,
  digest: `sha256:${layerHex}`,
  browser_download_url: layerDownload(layerAsset),
  ...overrides,
});
const layerReleaseBody = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  tag_name: layerRelease,
  draft: false,
  prerelease: false,
  immutable: true,
  published_at: '2026-12-04T15:23:02Z',
  author: { login: 'tau-release-bot[bot]' },
  assets: [
    {
      name: 'tau-layer.json',
      state: 'uploaded',
      size: 724,
      digest: `sha256:${'1'.repeat(64)}`,
      browser_download_url: layerDownload('tau-layer.json'),
    },
    layerAssetBody(),
  ],
  ...overrides,
});
const layerApi = `https://api.github.com/repos/taucad/tau/releases/tags/${layerRelease}`;

const noWait: RetryPolicy = { attempts: 2, wait: async () => undefined };
const serve =
  (routes: ReadonlyMap<string, Uint8Array<ArrayBuffer> | number | Error>, seen: string[] = []): typeof fetch =>
  async (input) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    seen.push(url);
    const route = routes.get(url);
    if (route instanceof Error) {
      throw route;
    }
    return route === undefined || typeof route === 'number'
      ? new Response(undefined, { status: route ?? 404 })
      : new Response(route);
  };
const io = () => {
  const out: string[] = [];
  const diagnostics: string[] = [];
  return {
    out,
    diagnostics,
    io: { out: (line: string) => out.push(line), err: (line: string) => diagnostics.push(line) },
  };
};

// A device model catalogue of one model: one file from this repository and one from Hugging Face.
const modelId = 'device-small-1.5b';
const modelCheck = encode('known answers');
const modelWeights = encode('weights of a small model');
const modelUrl = `https://huggingface.co/maker/small/resolve/${'a'.repeat(40)}/model.safetensors`;
const modelSources = { [modelId]: { 'tokens.check.json': 'models/tokens.check.json', 'model.safetensors': modelUrl } };
const modelCatalogue = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  schema: 1,
  models: [
    {
      id: modelId,
      revision: 3,
      files: [
        { path: 'tokens.check.json', bytes: modelCheck.byteLength, sha256: hex(modelCheck) },
        { path: 'model.safetensors', bytes: modelWeights.byteLength, sha256: hex(modelWeights) },
      ],
      listed: true,
      ...overrides,
    },
  ],
});

describe('mirror-dependency-files', () => {
  const roots: string[] = [];
  const temporary = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'tau-mirror-dependency-files-'));
    roots.push(root);
    return root;
  };

  afterEach(async () => {
    await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
  });

  describe('urlPins', () => {
    it('lists every file of the name, labelled by platform, and ignores the others', () => {
      expect(urlPins(manifest(), 'dotnet')).toEqual([
        {
          label: 'runtime/dotnet@darwin-arm64',
          integrity: sri('sha512', darwin),
          byteLength: darwin.byteLength,
          urls: [origin('osx-arm64')],
        },
        {
          label: 'runtime/dotnet@linux-x64',
          integrity: sri('sha512', linux),
          byteLength: linux.byteLength,
          urls: [origin('linux-x64')],
        },
      ]);
    });

    it('refuses a manifest that is not schema v1, names no such file or pins one loosely', () => {
      expect(() => urlPins({ schemaVersion: 2 }, 'dotnet')).toThrow('Not a tau-plugin.json schema v1 manifest.');
      expect(() => urlPins(manifest(), 'missing')).toThrow('pins no dependency file named missing');
      expect(() => urlPins(manifest(file(darwin, [origin('osx-arm64')], 'md5-x')), 'dotnet')).toThrow(
        'runtime/dotnet@darwin-arm64 is not pinned by SRI integrity',
      );
      expect(() => urlPins(manifest(file(darwin, ['http://insecure.test/x'])), 'dotnet')).toThrow('https URLs');
      expect(() => urlPins(manifest(file(darwin, [])), 'dotnet')).toThrow('https URLs');
    });
  });

  describe('releasePins', () => {
    it('pins every engine asset by its GitHub sha256 digest and size, in name order, ignoring other assets', () => {
      const pins = releasePins(release(), version);

      expect(pins).toHaveLength(13);
      expect(pins[0]).toEqual({
        label: `cadmpeg-ts/catia_bg.wasm.gz@${version}`,
        integrity: sri('sha256', engineBytes.get('catia')!),
        byteLength: engineBytes.get('catia')!.byteLength,
        urls: [download('catia_bg.wasm.gz')],
      });
      expect(pins.map((pin) => pin.label).toSorted()).toEqual(pins.map((pin) => pin.label));
    });

    it('refuses a draft, an unpublished release or another version', () => {
      expect(() => releasePins(release({ draft: true }), version)).toThrow('is a draft or unpublished');
      expect(() => releasePins(release({ published_at: null }), version)).toThrow('is a draft or unpublished');
      expect(() => releasePins(release({ tag_name: 'v0.1.0-beta.1' }), version)).toThrow(
        `The release is not taucad/cadmpeg-ts v${version}.`,
      );
      expect(() => releasePins([], version)).toThrow('The release is not');
    });

    it('refuses any engine count but 13', () => {
      const twelve = release({ assets: engineIds.slice(1).map((id) => asset(id)) });
      const fourteen = release({ assets: [...engineIds, 'extra'].map((id) => asset(id)) });
      expect(() => releasePins(twelve, version)).toThrow('attaches 12 engines (<id>_bg.wasm.gz), not 13.');
      expect(() => releasePins(fourteen, version)).toThrow('attaches 14 engines');
      expect(() => releasePins(release({ assets: [] }), version)).toThrow('attaches 0 engines');
    });

    it('refuses an engine without an uploaded state, a sha256 digest or a byte length', () => {
      const withEngine = (overrides: Readonly<Record<string, unknown>>) =>
        release({ assets: engineIds.map((id) => (id === 'sldprt' ? asset(id, overrides) : asset(id))) });
      const refusal = `cadmpeg-ts/sldprt_bg.wasm.gz@${version} is not an uploaded asset with a sha256 digest`;
      expect(() => releasePins(withEngine({ state: 'starter' }), version)).toThrow(refusal);
      expect(() => releasePins(withEngine({ digest: null }), version)).toThrow(refusal);
      expect(() => releasePins(withEngine({ digest: `sha512:${'a'.repeat(128)}` }), version)).toThrow(refusal);
      expect(() => releasePins(withEngine({ size: 0 }), version)).toThrow(refusal);
    });

    it('refuses an engine downloaded from anywhere but this release', () => {
      const elsewhere = release({
        assets: engineIds.map((id) =>
          id === 'step' ? asset(id, { browser_download_url: download('step_bg.wasm.gz', 'v0.1.0') }) : asset(id),
        ),
      });
      expect(() => releasePins(elsewhere, version)).toThrow(
        `cadmpeg-ts/step_bg.wasm.gz@${version} is not downloaded from ${download('step_bg.wasm.gz')}.`,
      );
    });

    it('refuses an engine over the per-file cap and engines over the total cap', () => {
      const big = release({
        assets: engineIds.map((id) => (id === 'nx' ? asset(id, { size: cadmpegEngineCaps.file + 1 }) : asset(id))),
      });
      expect(() => releasePins(big, version)).toThrow('over the 16777216-byte cap per engine');

      const heavy = release({ assets: engineIds.map((id) => asset(id, { size: cadmpegEngineCaps.file })) });
      expect(() => releasePins(heavy, version)).toThrow('over the 104857600-byte cap.');
    });
  });

  describe('parseRelease and releaseOfTag', () => {
    it('admits only taucad/cadmpeg-ts at a lowercase semantic version', () => {
      expect(parseRelease(`taucad/cadmpeg-ts@${version}`)).toBe(version);
      expect(parseRelease('taucad/cadmpeg-ts@1.2.3')).toBe('1.2.3');
      expect(() => parseRelease(`taucad/other@${version}`)).toThrow(
        'Only taucad/cadmpeg-ts releases are mirrored, not "taucad/other".',
      );
      expect(() => parseRelease(`evil/cadmpeg-ts@${version}`)).toThrow('Only taucad/cadmpeg-ts releases');
      expect(() => parseRelease('taucad/cadmpeg-ts')).toThrow('"" is not a taucad/cadmpeg-ts version');
      expect(() => parseRelease('taucad/cadmpeg-ts@v1.2.3')).toThrow('is not a taucad/cadmpeg-ts version');
      expect(() => parseRelease('taucad/cadmpeg-ts@1.2.3/../x')).toThrow('is not a taucad/cadmpeg-ts version');
    });

    it('recovers the release from a tag by stripping the prefix and the key', () => {
      expect(releaseOfTag(`dependency@cadmpeg-engines-${version}-0123456789abcdef`)).toBe(
        `taucad/cadmpeg-ts@${version}`,
      );
      expect(() => releaseOfTag(`dependency@cadmpeg-engines-${version}`)).toThrow(
        'is not a dependency@cadmpeg-engines-',
      );
      expect(() => releaseOfTag('dependency@dotnet-runtime-0123456789abcdef')).toThrow('is not a dependency@cadmpeg');
      expect(() => releaseOfTag('dependency@cadmpeg-engines-latest-0123456789abcdef')).toThrow(
        '"latest" is not a taucad/cadmpeg-ts version',
      );
    });
  });

  describe('layerPins', () => {
    it('pins the one layer archive by its GitHub sha256 digest and size, ignoring tau-layer.json', () => {
      expect(layerPins(layerReleaseBody(), layerRelease)).toEqual([
        {
          label: `picogk-layer/${layerAsset}@${layerHex.slice(0, 16)}`,
          integrity: sri('sha256', layerBytes),
          byteLength: layerBytes.byteLength,
          urls: [layerDownload(layerAsset)],
        },
      ]);
    });

    it('refuses another tag, a draft, an unpublished or mutable release, or one the release bot did not publish', () => {
      expect(() => layerPins(layerReleaseBody({ tag_name: 'picogk-layer-0000000000000000' }), layerRelease)).toThrow(
        `The release is not taucad/tau ${layerRelease}.`,
      );
      expect(() => layerPins(layerReleaseBody(), 'desktop@1.0.0')).toThrow('The release is not taucad/tau');
      expect(() => layerPins([], layerRelease)).toThrow('The release is not');
      const mutable = 'is a draft, unpublished or mutable';
      expect(() => layerPins(layerReleaseBody({ draft: true }), layerRelease)).toThrow(mutable);
      expect(() => layerPins(layerReleaseBody({ published_at: null }), layerRelease)).toThrow(mutable);
      expect(() => layerPins(layerReleaseBody({ immutable: false }), layerRelease)).toThrow(mutable);
      expect(() => layerPins(layerReleaseBody({ author: { login: 'someone' } }), layerRelease)).toThrow(
        `taucad/tau ${layerRelease} was not published by tau-release-bot[bot].`,
      );
      expect(() => layerPins(layerReleaseBody({ author: null }), layerRelease)).toThrow('was not published by');
    });

    it('refuses no layer archive or more than one', () => {
      expect(() => layerPins(layerReleaseBody({ assets: [] }), layerRelease)).toThrow(
        'attaches 0 layer archives (tau-picogk-layer-<os>-<arch>.tar.gz), not 1.',
      );
      const two = layerReleaseBody({
        assets: [layerAssetBody(), layerAssetBody({ name: 'tau-picogk-layer-linux-x64.tar.gz' })],
      });
      expect(() => layerPins(two, layerRelease)).toThrow('attaches 2 layer archives');
    });

    it('refuses an archive without an uploaded state, a sha256 digest or a byte length', () => {
      const withAsset = (overrides: Readonly<Record<string, unknown>>) =>
        layerReleaseBody({ assets: [layerAssetBody(overrides)] });
      const refusal = 'is not an uploaded asset with a sha256 digest and a byte length.';
      expect(() => layerPins(withAsset({ state: 'starter' }), layerRelease)).toThrow(refusal);
      expect(() => layerPins(withAsset({ digest: null }), layerRelease)).toThrow(refusal);
      expect(() => layerPins(withAsset({ size: 0 }), layerRelease)).toThrow(refusal);
    });

    it('refuses an archive whose digest the tag does not name, from elsewhere, or over the cap', () => {
      const withAsset = (overrides: Readonly<Record<string, unknown>>) =>
        layerReleaseBody({ assets: [layerAssetBody(overrides)] });
      expect(() => layerPins(withAsset({ digest: `sha256:${'f'.repeat(64)}` }), layerRelease)).toThrow(
        `has sha256 ${'f'.repeat(64)}, which the release tag ${layerRelease} does not name.`,
      );
      const elsewhere = layerDownload(layerAsset, 'picogk-layer-0000000000000000');
      expect(() => layerPins(withAsset({ browser_download_url: elsewhere }), layerRelease)).toThrow(
        `is not downloaded from ${layerDownload(layerAsset)}.`,
      );
      expect(() => layerPins(withAsset({ size: picogkLayerCap + 1 }), layerRelease)).toThrow(
        'over the 67108864-byte cap per layer.',
      );
    });
  });

  describe('parseLayer and layerOfTag', () => {
    it('admits only taucad/tau at a picogk-layer-<16 hex> release', () => {
      expect(parseLayer(`taucad/tau@${layerRelease}`)).toBe(layerRelease);
      expect(() => parseLayer(`taucad/cadmpeg-ts@${layerRelease}`)).toThrow(
        'Only taucad/tau layer releases are mirrored, not "taucad/cadmpeg-ts".',
      );
      expect(() => parseLayer('taucad/tau')).toThrow('"" is not a taucad/tau picogk-layer-<16 hex> release.');
      expect(() => parseLayer('taucad/tau@desktop@1.0.0')).toThrow('Only taucad/tau layer releases');
      expect(() => parseLayer('taucad/tau@desktop-1.0.0')).toThrow('is not a taucad/tau picogk-layer');
      expect(() => parseLayer('taucad/tau@picogk-layer-ED1647310BE41500')).toThrow('is not a taucad/tau picogk-layer');
      expect(() => parseLayer('taucad/tau@picogk-layer-ed1647310be415')).toThrow('is not a taucad/tau picogk-layer');
    });

    it('recovers the layer release from a tag by stripping the prefix and the key', () => {
      expect(layerOfTag(`dependency@${layerRelease}-0123456789abcdef`)).toBe(`taucad/tau@${layerRelease}`);
      expect(() => layerOfTag(`dependency@${layerRelease}`)).toThrow('is not a dependency@picogk-layer-');
      expect(() => layerOfTag('dependency@cadmpeg-engines-0.1.0-0123456789abcdef')).toThrow(
        'is not a dependency@picogk-layer-',
      );
    });
  });

  describe('modelPins and modelOfTag', () => {
    it('pins each file by the digest and length the catalogue states, from its own source', () => {
      expect(modelPins(modelCatalogue(), modelSources, modelId)).toEqual({
        tagName: 'rev0-model-small-1.5b-3',
        pins: [
          {
            label: `${modelId}/tokens.check.json`,
            integrity: sri('sha256', modelCheck),
            byteLength: modelCheck.byteLength,
            urls: [],
            path: 'models/tokens.check.json',
          },
          {
            label: `${modelId}/model.safetensors`,
            integrity: sri('sha256', modelWeights),
            byteLength: modelWeights.byteLength,
            urls: [modelUrl],
          },
        ],
      });
    });

    it('refuses an unknown model, a file with no fixed source and a file over the cap', () => {
      expect(() => modelPins(modelCatalogue(), modelSources, 'device-other')).toThrow('does not list "device-other"');
      expect(() => modelPins(modelCatalogue({ revision: 0 }), modelSources, modelId)).toThrow('no positive revision');
      for (const source of [
        'https://huggingface.co/maker/small/resolve/main/model.safetensors',
        `https://example.test/maker/small/resolve/${'a'.repeat(40)}/model.safetensors`,
        '../outside',
        undefined,
      ]) {
        const sources = { [modelId]: { ...modelSources[modelId], 'model.safetensors': source } };
        expect(() => modelPins(modelCatalogue(), sources, modelId)).toThrow('model.safetensors has no source');
      }
      const large = modelCatalogue({
        files: [{ path: 'model.safetensors', bytes: deviceModelFileCap + 1, sha256: hex(modelWeights) }],
      });
      expect(() => modelPins(large, modelSources, modelId)).toThrow('-byte cap per model file');
    });

    it('recovers the model from a tag by stripping the prefix, the revision and the key', () => {
      expect(modelOfTag('dependency@rev0-model-small-1.5b-3-0123456789abcdef')).toBe(modelId);
      expect(() => modelOfTag('dependency@rev0-model-small-0123456789abcdef')).toThrow('is not a');
      expect(() => modelOfTag('dependency@dotnet-runtime-0123456789abcdef')).toThrow('is not a');
    });
  });

  describe('checkModelsServed', () => {
    const ranged =
      (total: (url: string) => number): typeof fetch =>
      async (input) => {
        const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
        return new Response('x', { status: 206, headers: { 'content-range': `bytes 0-0/${String(total(url))}` } });
      };
    const lengths = (url: string) => (url.endsWith(hex(modelWeights)) ? modelWeights : modelCheck).byteLength;

    it('passes when both hosts serve a range of every file at its length', async () => {
      expect(await checkModelsServed(modelCatalogue(), ranged(lengths))).toEqual([]);
    });

    it('names each file and host that does not, and skips an unlisted model', async () => {
      const absent: typeof fetch = async () => new Response(undefined, { status: 404 });
      const failures = await checkModelsServed(modelCatalogue(), absent);
      expect(failures).toHaveLength(4);
      expect(failures[0]).toBe(
        `${modelId}/tokens.check.json: ${dependencyHosts[0]}blobs/sha256/${hex(modelCheck)} answered HTTP 404, range none`,
      );
      expect(
        await checkModelsServed(
          modelCatalogue(),
          ranged((url) => lengths(url) + 1),
        ),
      ).toHaveLength(4);
      expect(await checkModelsServed(modelCatalogue({ listed: false }), absent)).toEqual([]);
    });
  });

  describe('blobsKey', () => {
    it('names the set of digests, whatever their order or repetition', () => {
      const digests = [hex(darwin), hex(linux)];
      expect(blobsKey(digests)).toMatch(/^[\da-f]{16}$/u);
      expect(blobsKey(digests.toReversed())).toBe(blobsKey(digests));
      expect(blobsKey([...digests, hex(darwin)])).toBe(blobsKey(digests));
      expect(blobsKey([hex(darwin)])).not.toBe(blobsKey(digests));
      expect(blobsKey(digests)).toBe(
        createHash('sha256')
          .update(`${[...digests].sort().join('\n')}\n`)
          .digest('hex')
          .slice(0, 16),
      );
    });
  });

  describe('fetchPinned', () => {
    const [pin] = urlPins(manifest(), 'dotnet');

    it('keeps the verified bytes under their sha256', async () => {
      const out = await temporary();
      const row = await fetchPinned({
        pin: pin!,
        out,
        transport: serve(new Map([[origin('osx-arm64'), darwin]])),
        retry: noWait,
      });

      expect(row).toEqual({ sha256: hex(darwin), byteLength: darwin.byteLength, label: 'runtime/dotnet@darwin-arm64' });
      expect(await readdir(out)).toEqual([hex(darwin)]);
      expect(new Uint8Array(await readFile(join(out, hex(darwin))))).toEqual(darwin);
    });

    it('falls through to the next URL after a 404', async () => {
      const seen: string[] = [];
      const second = 'https://mirror.example.test/dotnet.tar.gz';
      const out = await temporary();
      const row = await fetchPinned({
        pin: { ...pin!, urls: [origin('osx-arm64'), second] },
        out,
        transport: serve(
          new Map<string, Uint8Array<ArrayBuffer> | number>([
            [origin('osx-arm64'), 404],
            [second, darwin],
          ]),
          seen,
        ),
        retry: noWait,
      });

      expect(row.sha256).toBe(hex(darwin));
      // A 404 is final for its URL, so the next URL is tried at once.
      expect(seen).toEqual([origin('osx-arm64'), second]);
    });

    it('refuses bytes that do not match the pinned integrity or length, leaving nothing behind', async () => {
      const out = await temporary();
      const wrong = encode('x'.repeat(darwin.byteLength));
      await expect(
        fetchPinned({ pin: pin!, out, transport: serve(new Map([[origin('osx-arm64'), wrong]])), retry: noWait }),
      ).rejects.toThrow(`does not match ${pin!.integrity}`);
      await expect(
        fetchPinned({
          pin: pin!,
          out,
          transport: serve(new Map([[origin('osx-arm64'), encode(`${'x'.repeat(darwin.byteLength)}!`)]])),
          retry: noWait,
        }),
      ).rejects.toThrow('serves more than the pinned');
      await expect(
        fetchPinned({
          pin: pin!,
          out,
          transport: serve(new Map([[origin('osx-arm64'), encode('short')]])),
          retry: noWait,
        }),
      ).rejects.toThrow('served 5 bytes');
      await expect(
        fetchPinned({
          pin: pin!,
          out,
          transport: serve(new Map([[origin('osx-arm64'), new TypeError('fetch failed')]])),
          retry: noWait,
        }),
      ).rejects.toThrow('could not be fetched: fetch failed');
      expect(await readdir(out)).toEqual([]);
    });
  });

  describe('parsePlan and checkServed', () => {
    const base = 'https://dependencies.example.test/';
    const rows: PlanRow[] = [
      { sha256: hex(darwin), byteLength: darwin.byteLength, label: 'runtime/dotnet@darwin-arm64' },
      { sha256: hex(linux), byteLength: linux.byteLength, label: 'runtime/dotnet@linux-x64' },
    ];
    const tsv = rows.map((row) => `${row.sha256}\t${String(row.byteLength)}\t${row.label}\n`).join('');

    it('parses the rows fetch writes and refuses anything else', () => {
      expect(parsePlan(tsv)).toEqual(rows);
      expect(() => parsePlan('')).toThrow('The plan lists no blob.');
      expect(() => parsePlan(`${hex(darwin)}\tmany\tlabel\n`)).toThrow('Not a plan row');
      expect(() => parsePlan(`abc\t1\tlabel\n`)).toThrow('Not a plan row');
    });

    it('passes when the host serves every blob with its digest, retrying a cached miss', async () => {
      let misses = 1;
      const routes = new Map([
        [`${base}blobs/sha256/${hex(darwin)}`, darwin],
        [`${base}blobs/sha256/${hex(linux)}`, linux],
      ]);
      const transport: typeof fetch = async (input, init) => {
        if (misses-- > 0) {
          return new Response(undefined, { status: 404 });
        }
        return serve(routes)(input, init);
      };

      await expect(checkServed({ rows, base, transport, retry: noWait })).resolves.toEqual([]);
    });

    it('names each blob the host does not serve with its digest', async () => {
      const failures = await checkServed({
        rows,
        base,
        transport: serve(new Map([[`${base}blobs/sha256/${hex(darwin)}`, linux.slice(0, darwin.byteLength)]])),
        retry: noWait,
      });

      expect(failures).toHaveLength(2);
      expect(failures[0]).toMatch(/^runtime\/dotnet@darwin-arm64: .*(does not hash|served)/u);
      expect(failures[1]).toBe(`runtime/dotnet@linux-x64: ${base}blobs/sha256/${hex(linux)} answered HTTP 404`);
    });
  });

  describe('run', () => {
    const transport = serve(
      new Map([
        [origin('osx-arm64'), darwin],
        [origin('linux-x64'), linux],
      ]),
    );
    const key = blobsKey([hex(darwin), hex(linux)]);

    const writeManifest = async (value: unknown): Promise<string> => {
      const path = join(await temporary(), 'tau-plugin.json');
      await writeFile(path, JSON.stringify(value));
      return path;
    };

    it('fetches, plans and names the tag; a sha256 re-pin of the same bytes keeps the key', async () => {
      const out = await temporary();
      const result = io();
      const args = ['--name', 'dotnet', '--tag-name', 'dotnet-runtime', '--out', out];

      expect(
        await run(['fetch', '--manifest', await writeManifest(manifest()), ...args], result.io, {
          transport,
          retry: noWait,
        }),
      ).toBe(0);
      expect(result.out).toEqual([`key=${key}`, `tag=dependency@dotnet-runtime-${key}`]);
      expect(parsePlan(await readFile(join(out, 'plan.tsv'), 'utf8')).map((row) => row.sha256)).toEqual([
        hex(darwin),
        hex(linux),
      ]);

      const repinned = manifest(
        file(darwin, [origin('osx-arm64')], sri('sha256', darwin)),
        file(linux, [origin('linux-x64')], sri('sha256', linux)),
      );
      const again = io();
      expect(
        await run(['fetch', '--manifest', await writeManifest(repinned), ...args], again.io, {
          transport,
          retry: noWait,
        }),
      ).toBe(0);
      expect(again.out).toEqual(result.out);
    });

    it('refuses a tag that does not name the bytes', async () => {
      const result = io();
      const code = await run(
        [
          'fetch',
          '--manifest',
          await writeManifest(manifest()),
          '--name',
          'dotnet',
          '--tag-name',
          'dotnet-runtime',
          '--out',
          await temporary(),
          '--tag',
          'dependency@dotnet-runtime-0000000000000000',
        ],
        result.io,
        { transport, retry: noWait },
      );

      expect(code).toBe(1);
      expect(result.out).toEqual([]);
      expect(result.diagnostics.at(-1)).toBe(
        `The tag dependency@dotnet-runtime-0000000000000000 does not name these bytes; they are dependency@dotnet-runtime-${key}. Nothing is published.`,
      );
    });

    it('checks a plan against a host', async () => {
      const out = await temporary();
      const plan = join(out, 'plan.tsv');
      await writeFile(plan, `${hex(darwin)}\t${String(darwin.byteLength)}\truntime/dotnet@darwin-arm64\n`);
      const base = 'https://dependencies.example.test/';
      const served = io();
      const missing = io();

      expect(
        await run(['check', '--plan', plan, '--base', base], served.io, {
          transport: serve(new Map([[`${base}blobs/sha256/${hex(darwin)}`, darwin]])),
          retry: noWait,
        }),
      ).toBe(0);
      expect(await run(['check', '--plan', plan, '--base', base], missing.io, { transport, retry: noWait })).toBe(1);
      expect(missing.diagnostics[0]).toContain('answered HTTP 404');
    });

    describe('--release', () => {
      const engineRoutes = () =>
        new Map<string, Uint8Array<ArrayBuffer> | number>(
          engineIds.map((id) => [download(`${id}_bg.wasm.gz`), engineBytes.get(id)!]),
        );
      const releaseKey = blobsKey([...engineBytes.values()].map((bytes) => hex(bytes)));
      const releaseTag = `dependency@cadmpeg-engines-${version}-${releaseKey}`;
      const releaseTransport =
        (body: unknown, routes = engineRoutes(), seen: Array<{ url: string; init?: RequestInit }> = []): typeof fetch =>
        async (input, init) => {
          const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
          seen.push({ url, init });
          if (url === releaseApi) {
            return typeof body === 'number' ? new Response(undefined, { status: body }) : Response.json(body);
          }
          return serve(routes)(input, init);
        };

      it('fetches every engine, plans them under their sha256 and names the versioned tag', async () => {
        const out = await temporary();
        const result = io();
        const seen: Array<{ url: string; init?: RequestInit }> = [];
        const code = await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', out], result.io, {
          transport: releaseTransport(release(), engineRoutes(), seen),
          retry: noWait,
          token: 'token-value',
        });

        expect(code).toBe(0);
        expect(result.out).toEqual([`key=${releaseKey}`, `tag=${releaseTag}`]);
        const plan = parsePlan(await readFile(join(out, 'plan.tsv'), 'utf8'));
        expect(plan).toHaveLength(13);
        expect(plan[0]).toEqual({
          sha256: hex(engineBytes.get('catia')!),
          byteLength: engineBytes.get('catia')!.byteLength,
          label: `cadmpeg-ts/catia_bg.wasm.gz@${version}`,
        });
        // The token reaches the API only, never a download URL.
        const authorized = seen.filter(({ init }) => new Headers(init?.headers).has('authorization'));
        expect(authorized.map(({ url }) => url)).toEqual([releaseApi]);
      });

      it('accepts its own tag and refuses one whose key does not name the bytes', async () => {
        const accepted = io();
        expect(
          await run(
            ['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', await temporary(), '--tag', releaseTag],
            accepted.io,
            { transport: releaseTransport(release()), retry: noWait },
          ),
        ).toBe(0);

        const refused = io();
        const wrong = `dependency@cadmpeg-engines-${version}-0000000000000000`;
        expect(
          await run(
            ['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', await temporary(), '--tag', wrong],
            refused.io,
            { transport: releaseTransport(release()), retry: noWait },
          ),
        ).toBe(1);
        expect(refused.out).toEqual([]);
        expect(refused.diagnostics.at(-1)).toBe(
          `The tag ${wrong} does not name these bytes; they are ${releaseTag}. Nothing is published.`,
        );
      });

      it('refuses an engine whose bytes do not match the digest GitHub states, writing no plan', async () => {
        const out = await temporary();
        const result = io();
        const routes = engineRoutes();
        routes.set(download('sldprt_bg.wasm.gz'), encode('x'.repeat(engineBytes.get('sldprt')!.byteLength)));
        expect(
          await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', out], result.io, {
            transport: releaseTransport(release(), routes),
            retry: noWait,
          }),
        ).toBe(1);
        expect(result.diagnostics.at(-1)).toContain(`cadmpeg-ts/sldprt_bg.wasm.gz@${version}: no pinned URL serves`);
        expect(await readdir(out)).not.toContain('plan.tsv');
      });

      it('refuses a missing or draft release and another repository before any download', async () => {
        const missing = io();
        expect(
          await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', await temporary()], missing.io, {
            transport: releaseTransport(404),
            retry: noWait,
          }),
        ).toBe(1);
        expect(missing.diagnostics.at(-1)).toBe(
          `${releaseApi} answered HTTP 404; a draft or missing release is not mirrored.`,
        );

        const draft = io();
        expect(
          await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--out', await temporary()], draft.io, {
            transport: releaseTransport(release({ draft: true })),
            retry: noWait,
          }),
        ).toBe(1);
        expect(draft.diagnostics.at(-1)).toContain('is a draft or unpublished');

        const seen: Array<{ url: string }> = [];
        const other = io();
        expect(
          await run(['fetch', '--release', `taucad/tau@${version}`, '--out', await temporary()], other.io, {
            transport: releaseTransport(release(), engineRoutes(), seen),
            retry: noWait,
          }),
        ).toBe(1);
        expect(other.diagnostics.at(-1)).toBe('Only taucad/cadmpeg-ts releases are mirrored, not "taucad/tau".');
        expect(seen).toEqual([]);
      });

      it('recovers the release from a tag', async () => {
        const result = io();
        expect(await run(['release-of', '--tag', releaseTag], result.io)).toBe(0);
        expect(result.out).toEqual([`release=taucad/cadmpeg-ts@${version}`]);
        const refused = io();
        expect(await run(['release-of', '--tag', 'dependency@dotnet-runtime-0123456789abcdef'], refused.io)).toBe(1);
      });
    });

    describe('--layer', () => {
      const layerKey = blobsKey([layerHex]);
      const layerTag = `dependency@${layerRelease}-${layerKey}`;
      const layerTransport =
        (
          body: unknown,
          bytes: Uint8Array<ArrayBuffer> = layerBytes,
          seen: Array<{ url: string; init?: RequestInit }> = [],
        ): typeof fetch =>
        async (input, init) => {
          const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
          seen.push({ url, init });
          if (url === layerApi) {
            return typeof body === 'number' ? new Response(undefined, { status: body }) : Response.json(body);
          }
          return serve(new Map([[layerDownload(layerAsset), bytes]]))(input, init);
        };

      it('fetches the layer, plans it under its sha256 and names the tag after the release', async () => {
        const out = await temporary();
        const result = io();
        const seen: Array<{ url: string; init?: RequestInit }> = [];
        const code = await run(['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', out], result.io, {
          transport: layerTransport(layerReleaseBody(), layerBytes, seen),
          retry: noWait,
          token: 'token-value',
        });

        expect(code).toBe(0);
        expect(result.out).toEqual([`key=${layerKey}`, `tag=${layerTag}`]);
        expect(parsePlan(await readFile(join(out, 'plan.tsv'), 'utf8'))).toEqual([
          {
            sha256: layerHex,
            byteLength: layerBytes.byteLength,
            label: `picogk-layer/${layerAsset}@${layerHex.slice(0, 16)}`,
          },
        ]);
        expect(await readFile(join(out, layerHex))).toEqual(Buffer.from(layerBytes));
        // The token reaches the API only, never a download URL.
        const authorized = seen.filter(({ init }) => new Headers(init?.headers).has('authorization'));
        expect(authorized.map(({ url }) => url)).toEqual([layerApi]);
      });

      it('accepts its own tag and refuses one whose key does not name the bytes', async () => {
        const accepted = io();
        expect(
          await run(
            ['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', await temporary(), '--tag', layerTag],
            accepted.io,
            { transport: layerTransport(layerReleaseBody()), retry: noWait },
          ),
        ).toBe(0);

        const refused = io();
        const wrong = `dependency@${layerRelease}-0000000000000000`;
        expect(
          await run(
            ['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', await temporary(), '--tag', wrong],
            refused.io,
            { transport: layerTransport(layerReleaseBody()), retry: noWait },
          ),
        ).toBe(1);
        expect(refused.diagnostics.at(-1)).toBe(
          `The tag ${wrong} does not name these bytes; they are ${layerTag}. Nothing is published.`,
        );
      });

      it('refuses bytes that do not match the digest GitHub states, writing no plan', async () => {
        const out = await temporary();
        const result = io();
        expect(
          await run(['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', out], result.io, {
            transport: layerTransport(layerReleaseBody(), encode('x'.repeat(layerBytes.byteLength))),
            retry: noWait,
          }),
        ).toBe(1);
        expect(result.diagnostics.at(-1)).toContain(
          `picogk-layer/${layerAsset}@${layerHex.slice(0, 16)}: no pinned URL serves`,
        );
        expect(await readdir(out)).not.toContain('plan.tsv');
      });

      it('refuses a missing or mutable release and another repository before any download', async () => {
        const missing = io();
        expect(
          await run(['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', await temporary()], missing.io, {
            transport: layerTransport(404),
            retry: noWait,
          }),
        ).toBe(1);
        expect(missing.diagnostics.at(-1)).toBe(
          `${layerApi} answered HTTP 404; a draft or missing release is not mirrored.`,
        );

        const seen: Array<{ url: string }> = [];
        const mutable = io();
        expect(
          await run(['fetch', '--layer', `taucad/tau@${layerRelease}`, '--out', await temporary()], mutable.io, {
            transport: layerTransport(layerReleaseBody({ immutable: false }), layerBytes, seen),
            retry: noWait,
          }),
        ).toBe(1);
        expect(mutable.diagnostics.at(-1)).toContain('is a draft, unpublished or mutable');
        expect(seen.map(({ url }) => url)).toEqual([layerApi]);

        const other = io();
        expect(
          await run(['fetch', '--layer', `evil/tau@${layerRelease}`, '--out', await temporary()], other.io, {
            transport: layerTransport(layerReleaseBody()),
            retry: noWait,
          }),
        ).toBe(1);
        expect(other.diagnostics.at(-1)).toBe('Only taucad/tau layer releases are mirrored, not "evil/tau".');
      });

      it('recovers the layer release from a tag', async () => {
        const result = io();
        expect(await run(['layer-of', '--tag', layerTag], result.io)).toBe(0);
        expect(result.out).toEqual([`layer=taucad/tau@${layerRelease}`]);
        const refused = io();
        expect(await run(['layer-of', '--tag', 'dependency@dotnet-runtime-0123456789abcdef'], refused.io)).toBe(1);
      });
    });

    describe('--model', () => {
      const modelTransport = serve(new Map([[modelUrl, modelWeights]]));

      const writeCatalogue = async (value: unknown, sources: unknown): Promise<string> => {
        const directory = await temporary();
        await writeFile(join(directory, 'models.json'), JSON.stringify(value));
        await writeFile(join(directory, 'models.sources.json'), JSON.stringify(sources));
        return join(directory, 'models.json');
      };

      // A repository file is read from the working directory, where a run starts; any file there will do.
      const writeWithRepositoryFile = async (change: Readonly<Record<string, unknown>> = {}) => {
        const bytes = new Uint8Array(await readFile('package.json'));
        const files = [
          { path: 'tokens.check.json', bytes: bytes.byteLength, sha256: hex(bytes), ...change },
          { path: 'model.safetensors', bytes: modelWeights.byteLength, sha256: hex(modelWeights) },
        ];
        const sources = { [modelId]: { ...modelSources[modelId], 'tokens.check.json': 'package.json' } };
        const tag = `dependency@rev0-model-small-1.5b-3-${blobsKey([hex(bytes), hex(modelWeights)])}`;
        return { bytes, catalogue: await writeCatalogue(modelCatalogue({ files }), sources), tag };
      };

      it('fetches every file, plans them under their sha256, and accepts only its own tag', async () => {
        const { bytes, catalogue, tag } = await writeWithRepositoryFile();
        const out = await temporary();
        const result = io();
        const command = ['fetch', '--model', modelId, '--catalogue', catalogue, '--out', out];
        expect(await run(command, result.io, { transport: modelTransport, retry: noWait })).toBe(0);
        expect(result.out.at(-1)).toBe(`tag=${tag}`);
        expect(parsePlan(await readFile(join(out, 'plan.tsv'), 'utf8'))).toEqual([
          { sha256: hex(bytes), byteLength: bytes.byteLength, label: `${modelId}/tokens.check.json` },
          { sha256: hex(modelWeights), byteLength: modelWeights.byteLength, label: `${modelId}/model.safetensors` },
        ]);
        expect(await readFile(join(out, hex(bytes)))).toEqual(Buffer.from(bytes));

        const network = { transport: modelTransport, retry: noWait };
        expect(await run([...command, '--tag', tag], io().io, network)).toBe(0);
        // The same bytes under another revision are another tag.
        expect(await run([...command, '--tag', tag.replace('-3-', '-4-')], io().io, network)).toBe(1);
      });

      it('refuses a repository file whose bytes do not match the catalogue, writing no plan', async () => {
        const { catalogue } = await writeWithRepositoryFile({ sha256: '0'.repeat(64) });
        const out = await temporary();
        const result = io();
        expect(
          await run(['fetch', '--model', modelId, '--catalogue', catalogue, '--out', out], result.io, {
            transport: modelTransport,
            retry: noWait,
          }),
        ).toBe(1);
        expect(result.diagnostics.at(-1)).toContain('does not match sha256-');
        expect(await readdir(out)).not.toContain('plan.tsv');
      });

      it('recovers the model from a tag and checks the listed models', async () => {
        const recovered = io();
        expect(
          await run(['model-of', '--tag', 'dependency@rev0-model-small-1.5b-3-0123456789abcdef'], recovered.io),
        ).toBe(0);
        expect(recovered.out).toEqual([`model=${modelId}`]);

        const catalogue = await writeCatalogue(modelCatalogue(), modelSources);
        const absent = io();
        const transport: typeof fetch = async () => new Response(undefined, { status: 404 });
        expect(await run(['check-models', '--catalogue', catalogue], absent.io, { transport, retry: noWait })).toBe(1);
        expect(absent.diagnostics.at(-1)).toContain('a dependency host does not serve');

        // An edge answers the first range with the whole file. One that never answers a range fails.
        const seen = new Set<string>();
        const edge =
          (learns: boolean): typeof fetch =>
          async (input) => {
            const url = input instanceof Request ? input.url : input.toString();
            const size = [modelCheck, modelWeights].find((bytes) => url.endsWith(hex(bytes)))?.byteLength ?? 0;
            if (learns && seen.has(url)) {
              return new Response('x', { status: 206, headers: { 'content-range': `bytes 0-0/${size}` } });
            }
            seen.add(url);
            return new Response('x', { status: 200, headers: { 'content-length': String(size) } });
          };
        const check = ['check-models', '--catalogue', catalogue];
        expect(await run(check, io().io, { transport: edge(true), retry: noWait })).toBe(0);
        expect(await run(check, io().io, { transport: edge(false), retry: noWait })).toBe(1);
        const unlisted = await writeCatalogue(modelCatalogue({ listed: false }), modelSources);
        expect(await run(['check-models', '--catalogue', unlisted], io().io, { transport, retry: noWait })).toBe(0);
      });
    });

    it('rejects usage errors', async () => {
      const result = io();
      expect(await run(['fetch', '--manifest', 'x'], result.io)).toBe(2);
      expect(await run(['check', '--plan', 'x', '--base', 'https://host.test/path'], result.io)).toBe(2);
      expect(
        await run(['fetch', '--manifest', 'x', '--name', 'n', '--tag-name', 'Bad_Name', '--out', 'o'], result.io),
      ).toBe(2);
      expect(await run(['publish'], result.io)).toBe(2);
      expect(await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`], result.io)).toBe(2);
      expect(
        await run(['fetch', '--release', `taucad/cadmpeg-ts@${version}`, '--manifest', 'x', '--out', 'o'], result.io),
      ).toBe(2);
      expect(await run(['release-of'], result.io)).toBe(2);
      expect(await run(['fetch', '--layer', `taucad/tau@${layerRelease}`], result.io)).toBe(2);
      expect(
        await run(
          ['fetch', '--layer', `taucad/tau@${layerRelease}`, '--release', `taucad/cadmpeg-ts@${version}`, '--out', 'o'],
          result.io,
        ),
      ).toBe(2);
      expect(await run(['layer-of'], result.io)).toBe(2);
      expect(await run(['fetch', '--model', modelId, '--out', 'o'], result.io)).toBe(2);
      expect(await run(['check-models'], result.io)).toBe(2);
    });
  });
});
