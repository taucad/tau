/**
 * Purpose: The Omega worker layer: the record `scripts/prepare-omega-worker.mts` writes beside each archive, the URLs
 *   the manifest pins for it, the manifest rewrite and the closure's CycloneDX SBOM.
 * Why: the layer is addressed by its digest (`blobs/sha256/<hex>` on the dependency hosts and an immutable GitHub
 *   Release named after the digest); deriving the manifest, the SBOM and the tests from the record keeps them from
 *   drifting, as PicoGK's layer rule does.
 * Environment: none; pure functions.
 * Usage: imported by scripts/prepare-omega-worker.mts, the manifest test and the native test fixture; not exported.
 * Exit codes: none.
 */
import { z } from 'zod';

const hex = z.string().regex(/^[\da-f]{64}$/u);

/** The closure targets the compile-only worker is built for. Linux builds are static, so one file serves both libcs. */
export const omegaLayerTargets = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
  'win32-arm64',
  'win32-x64',
] as const;

/** A closure target of the Omega layer. @internal */
export type OmegaLayerTarget = (typeof omegaLayerTargets)[number];

/** Targets the manifest pins. Windows stays staged until the native sandbox accepts per-launch paths there. @internal */
export const omegaPinnedTargets: readonly OmegaLayerTarget[] = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
];

/** What the prepare script writes beside a layer archive: the bytes' identity and provenance. @internal */
export const omegaLayerRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  package: z.literal('@taucad/omega'),
  target: z.enum(omegaLayerTargets),
  shape: z.enum(['compile', 'full']),
  probe: z.boolean(),
  asset: z.string().min(1),
  sha256: hex,
  byteLength: z.number().int().positive(),
  unpackedByteLength: z.number().int().positive(),
  executable: z.strictObject({ path: z.string().min(1), sha256: hex, byteLength: z.number().int().positive() }),
  omega: z.strictObject({ module: z.string(), version: z.string(), commit: z.string(), sum: z.string() }),
  go: z.string().min(1),
  flags: z.array(z.string()),
  components: z.array(
    z.strictObject({
      name: z.string(),
      version: z.string(),
      license: z.string(),
      purl: z.string(),
      files: z.array(z.string()),
    }),
  ),
});

/** A layer record. @internal */
export type OmegaLayerRecord = z.infer<typeof omegaLayerRecordSchema>;

/** The GitHub Release that carries one layer, such as `omega-layer-0123456789abcdef`. @internal */
export const layerReleaseTag = (record: Pick<OmegaLayerRecord, 'sha256'>): string =>
  `omega-layer-${record.sha256.slice(0, 16)}`;

/** The URLs the manifest pins for a layer: the dependency host, then the GitHub Release asset. @internal */
export const layerUrls = (record: Pick<OmegaLayerRecord, 'sha256' | 'asset'>): [string, string] => [
  `https://dependencies.tau.new/blobs/sha256/${record.sha256}`,
  `https://github.com/taucad/tau/releases/download/${layerReleaseTag(record)}/${record.asset}`,
];

const integrityOf = (sha256: string): string => `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`;

/** The dependency targets one layer target serves, as `tau-plugin.json` spells them. @internal */
export const dependencyTargetsOf = (target: OmegaLayerTarget): Array<Record<string, string>> => {
  const [os, arch] = target.split('-') as [string, string];
  if (os === 'linux') {
    // CGO_ENABLED=0: the executable is static, makes its own system calls and loads no libc.
    return (['glibc', 'musl'] as const).map((libc) => ({ runtime: 'native', os, arch, libc }));
  }
  // Go 1.26 supports macOS 12 and Windows 10 and later.
  return [{ runtime: 'native', os, arch, minimumOsVersion: os === 'darwin' ? '12.0' : '10.0' }];
};

/** The `omega` dependency file of a layer record. @internal */
export const layerDependencyFile = (record: OmegaLayerRecord): Record<string, unknown> => ({
  name: 'omega',
  integrity: integrityOf(record.sha256),
  byteLength: record.byteLength,
  format: 'tar.gz',
  origin: { kind: 'url', urls: layerUrls(record) },
  destination: 'bin',
  stripComponents: 1,
  unpackedByteLength: record.unpackedByteLength,
});

/** Every variant a set of records gives, in target order. @internal */
export const layerVariants = (records: readonly OmegaLayerRecord[]): Array<Record<string, unknown>> =>
  [...records]
    .sort((a, b) => a.target.localeCompare(b.target))
    .flatMap((record) =>
      // The full shape links glibc and libstdc++ dynamically: it serves the libc it was built against, and no musl host.
      (record.shape === 'full' && record.target.startsWith('linux-')
        ? dependencyTargetsOf(record.target).filter(({ libc }) => libc === 'glibc')
        : dependencyTargetsOf(record.target)
      ).map((target) => ({ target, files: [layerDependencyFile(record)] })),
    );

const manifestComment =
  "Omega GSL worker closure: one static, cgo-free Go executable per target (tau-omega-worker, built by scripts/prepare-omega-worker.mts from the Omega Core commit omega-source.pin.json names), with the licence texts of everything it links and its CycloneDX SBOM beside it under bin/. Each pin is the sha256 of a layer archive addressed by digest on the dependency hosts (blobs/sha256/<hex>) and on an immutable GitHub Release. Linux archives serve glibc and musl alike. Pins are rewritten by the prepare script's --compose from layer records, never by hand. They are published from main by .github/workflows/omega-layer-publish.yml, which builds every target twice in CI, releases each archive and writes it to both dependency hosts; until its first run, `tau prepare omega` works only from a seed.";

/**
 * The manifest for a set of layer records: every pinned target's variant, nothing else.
 * @param records - One record per target.
 * @returns `tau-plugin.json` as an object.
 * @internal
 */
export const composeManifest = (records: readonly OmegaLayerRecord[]): Record<string, unknown> => ({
  '//': manifestComment,
  schemaVersion: 1,
  kernels: { omega: { requires: ['engine'], extensions: ['gsl'] } },
  dependencies: { engine: layerVariants(records.filter(({ target }) => omegaPinnedTargets.includes(target))) },
});

/**
 * The staged variants: targets a layer exists for and the manifest does not pin yet.
 * @param records - One record per target.
 * @returns `tau-plugin.variants.json` as an object.
 * @internal
 */
export const composeStagedVariants = (records: readonly OmegaLayerRecord[]): Record<string, unknown> => ({
  '//': 'Variants staged for layer targets the prepare script builds and tau-plugin.json does not pin yet. Windows: the worker cross-compiles and is digested here, but the native sandbox refuses Windows until its backend accepts per-launch paths, and the executable has not been run on Windows. Move an entry into tau-plugin.json in the change that lands its first green native suite on that target.',
  engine: layerVariants(records.filter(({ target }) => !omegaPinnedTargets.includes(target))),
});

/**
 * The CycloneDX 1.6 SBOM of the closure the records describe: each layer archive, and once the components every
 * layer links (the Go standard library and modules, with their licences).
 * @param records - One record per target.
 * @returns `tau-plugin.cdx.json` as an object.
 * @internal
 */
export const composeSbom = (records: readonly OmegaLayerRecord[]): Record<string, unknown> => {
  const sorted = [...records].sort((a, b) => a.target.localeCompare(b.target));
  const [first] = sorted;
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        'bom-ref': '@taucad/omega',
        name: '@taucad/omega',
        description:
          'The native Omega GSL worker closure: one static Go executable per target, built by Tau from pinned Omega Core source.',
      },
    },
    components: [
      ...sorted.map((record) => ({
        'bom-ref': record.sha256,
        type: 'application',
        supplier: { name: 'Tau' },
        name: 'tau-omega-layer',
        version: layerReleaseTag(record),
        purl: `pkg:github/taucad/tau@${layerReleaseTag(record)}?file_name=${record.asset}`,
        licenses: [{ expression: 'Apache-2.0 AND MIT AND BSD-3-Clause' }],
        hashes: [{ alg: 'SHA-256', content: record.sha256 }],
        externalReferences: layerUrls(record).map((url) => ({ type: 'distribution', url })),
        properties: [
          { name: 'taucad:target', value: record.target },
          { name: 'taucad:shape', value: record.shape },
          { name: 'taucad:executable-sha256', value: record.executable.sha256 },
          { name: 'taucad:sbom', value: 'bin/tau-omega-sbom.cdx.json' },
        ],
      })),
      ...(first?.components ?? []).map((component) => ({
        'bom-ref': component.purl,
        type: 'library',
        name: component.name,
        version: component.version,
        purl: component.purl,
        licenses: [{ expression: component.license }],
        properties: [{ name: 'taucad:license-files', value: component.files.join(', ') }],
      })),
    ],
    dependencies: sorted.map((record) => ({
      ref: record.sha256,
      dependsOn: (first?.components ?? []).map(({ purl }) => purl),
    })),
  };
};
