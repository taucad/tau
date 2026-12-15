// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parsePluginDeployment, targetKey } from '@taucad/runtime/preparation/node';
import { describe, expect, it } from 'vitest';

import { omegaKernel } from '#omega.kernel.js';
import { layerReleaseTag, omegaLayerTargets, omegaPinnedTargets } from '#omega-layer.js';

const read = (name: string): string => readFileSync(resolve(import.meta.dirname, '..', name), 'utf8');
const text = read('tau-plugin.json');
const deployment = parsePluginDeployment(JSON.parse(text), '@taucad/omega tau-plugin.json');
const variants = deployment.dependencies['engine'] ?? [];
const staged = JSON.parse(read('tau-plugin.variants.json')) as {
  engine: Array<{ target: { os: string; arch: string }; files: Array<{ integrity: string }> }>;
};
const sbom = JSON.parse(read('tau-plugin.cdx.json')) as {
  bomFormat: string;
  specVersion: string;
  components: Array<{
    type: string;
    name: string;
    purl: string;
    licenses: Array<{ expression: string }>;
    hashes?: Array<{ alg: string; content: string }>;
    externalReferences?: Array<{ url: string }>;
  }>;
};
const pin = JSON.parse(read('omega-source.pin.json')) as {
  omega: { module: string; version: string; commit: string; sum: string; license: string };
  go: { version: string };
};
const hex = (integrity: string): string =>
  Buffer.from(integrity.slice(integrity.indexOf('-') + 1), 'base64').toString('hex');

describe('tau-plugin.json', () => {
  it('parses as schema v1', () => {
    expect(deployment.schemaVersion).toBe(1);
  });

  it('declares the kernel the plugin registers', () => {
    const { id, extensions } = omegaKernel();

    expect(deployment.kernels).toEqual({ [id]: { requires: ['engine'], extensions } });
  });

  it('pins macOS and Linux on both architectures, Linux for glibc and musl alike, and no Windows target', () => {
    expect(variants.map(({ target }) => targetKey(target))).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64-glibc',
      'linux-arm64-musl',
      'linux-x64-glibc',
      'linux-x64-musl',
    ]);
    expect(omegaPinnedTargets.filter((target) => target.startsWith('win32-'))).toEqual([]);
  });

  it('ships one digest-addressed archive per target, unpacked under bin/', () => {
    for (const { target, files } of variants) {
      expect(files, targetKey(target)).toHaveLength(1);
      const [file] = files;
      expect(file).toMatchObject({ name: 'omega', format: 'tar.gz', destination: 'bin', stripComponents: 1 });
      expect(file.integrity).toMatch(/^sha256-/u);
      expect(file.origin).toMatchObject({ kind: 'url' });
      const urls = file.origin.kind === 'url' ? file.origin.urls : [];
      expect(urls[0]).toBe(`https://dependencies.tau.new/blobs/sha256/${hex(file.integrity)}`);
      expect(urls[1]).toContain(`/releases/download/${layerReleaseTag({ sha256: hex(file.integrity) })}/`);
      // A static Go executable with its notices is a few megabytes compressed; a jump means cgo crept in.
      expect(file.byteLength).toBeLessThan(8 * 1024 * 1024);
    }
  });

  it('gives a glibc host and a musl host of one architecture the same archive', () => {
    const digest = (key: string): string | undefined =>
      variants.find(({ target }) => targetKey(target) === key)?.files[0]?.integrity;

    expect(digest('linux-x64-musl')).toBe(digest('linux-x64-glibc'));
    expect(digest('linux-arm64-musl')).toBe(digest('linux-arm64-glibc'));
  });
});

describe('tau-plugin.variants.json', () => {
  it('stages Windows, and no target the manifest already pins', () => {
    const pinned = new Set(variants.map(({ target }) => targetKey(target)));
    const keys = staged.engine.map(({ target }) => `${target.os}-${target.arch}`);

    expect(keys).toEqual(['win32-arm64', 'win32-x64']);
    expect(keys.filter((key) => pinned.has(key))).toEqual([]);
    expect([...omegaPinnedTargets, ...keys].sort()).toEqual([...omegaLayerTargets].sort());
  });
});

describe('tau-plugin.cdx.json', () => {
  it('lists every layer archive by its pinned hash and both URLs', () => {
    const digests = [...variants, ...staged.engine].map(({ files }) => hex(files[0].integrity));
    const layers = sbom.components.filter(({ type }) => type === 'application');

    expect(sbom).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.6' });
    expect(new Set(layers.map(({ hashes }) => hashes?.[0]?.content))).toEqual(new Set(digests));
    for (const layer of layers) {
      expect(layer.externalReferences).toHaveLength(2);
    }
  });

  it('lists the pinned Omega Core commit, the Go toolchain and every linked module with a licence', () => {
    const libraries = sbom.components.filter(({ type }) => type === 'library');

    expect(libraries.map(({ purl }) => purl)).toEqual([
      `pkg:golang/std@${pin.go.version}`,
      'pkg:golang/github.com/alecthomas/participle/v2@v2.1.4',
      `pkg:golang/${pin.omega.module}@${pin.omega.version}`,
      'pkg:golang/google.golang.org/protobuf@v1.36.11',
      'pkg:golang/gopkg.in/yaml.v3@v3.0.1',
    ]);
    expect(libraries.map(({ licenses }) => licenses[0]?.expression)).toEqual([
      'BSD-3-Clause',
      'MIT',
      pin.omega.license,
      'BSD-3-Clause',
      'MIT AND Apache-2.0',
    ]);
    // The compile-only worker links nothing under MPL-2.0: Fidget, Manifold and OpenVDB are the full shape's.
    expect(JSON.stringify(sbom)).not.toMatch(/MPL|fidget|manifold|openvdb/iu);
  });
});
