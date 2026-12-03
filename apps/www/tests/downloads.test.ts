import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aptCommands,
  bannedPageWords,
  channels,
  copy,
  createDesktopDownloadCatalog,
  desktopDownloadHref,
  desktopDownloadLabel,
  archiveDownloads,
  desktopDownloads,
  detectArchitecture,
  downloadView,
  facts,
  formatSize,
  isArchivePlatform,
  isBetaPlatform,
  pageDecisions,
} from '#www/downloads.js';
import type { DownloadInput, DownloadView, MainAction, QualifiedDesktopDownload } from '#www/downloads.js';

import { projection } from '#www/download-catalog.fixture.js';

const select = (qualification: unknown) =>
  createDesktopDownloadCatalog({
    enabled: true,
    channel: 'production',
    qualification,
  });
describe('qualified desktop download catalog', () => {
  it('leaves current public downloads unchanged without explicit cutover', () => {
    expect(
      createDesktopDownloadCatalog({
        enabled: false,
        channel: 'production',
        qualification: projection(),
      }),
    ).toBeUndefined();
    expect(archiveDownloads.windows.file).toBe('Tau-win32-x64.zip');
    // A Mac has no archive fallback: it is offered only as the catalog's qualified DMG.
    expect(Object.hasOwn(desktopDownloads.mac, 'file')).toBe(false);
    expect(isArchivePlatform('mac')).toBe(false);
    expect(isArchivePlatform('macIntel')).toBe(false);
    expect(isArchivePlatform('linux')).toBe(true);
    expect(desktopDownloadHref('linux')).toBe('https://downloads.tau.new/latest/Tau-linux-x64.tar.gz');
  });
  it('marks every Windows and Linux route beta until it is qualified on a real device, and no Mac route', () => {
    expect(select(projection())!.map(({ platform }) => [platform, isBetaPlatform(platform)])).toEqual([
      ['mac', false],
      ['macIntel', false],
      ['windows', true],
      ['linux', true],
      ['linuxPortable', true],
    ]);
  });
  it("selects immutable installer links with retained archives and carries each lane's version", () => {
    const catalog = select(projection())!;
    expect(catalog).toHaveLength(5);
    expect(catalog[0]?.href).toBe('https://downloads.tau.new/releases/desktop%400.2.0/Tau-macos-arm64.dmg');
    // Each Mac DMG replaces its ZIP on the page; the ZIP stays verified for the updater but is not listed.
    expect(catalog[0]?.alternatives).toEqual([]);
    expect(catalog.map((item) => item.version)).toEqual(['0.2.0', '0.2.0', '0.2.0', '0.2.0', '0.2.0']);
    // The APT route has no file a visitor downloads: it names the page's Linux section.
    expect(catalog.find((item) => item.platform === 'linux')?.href).toBe('#linux');
    // Admission keeps data only: the page's words live in `copy`.
    for (const item of catalog) {
      expect(Object.keys(item).sort()).toEqual(
        ['alternatives', 'cleanHost', 'href', 'platform', 'primaryKind', 'sha256', 'size', 'version'].sort(),
      );
    }
  });
  it("lists no Mac ZIP for an architecture whose DMG is admitted, and keeps other platforms' archives", () => {
    const catalog = select(projection())!;
    const listed = (platform: string) =>
      catalog.find((choice) => choice.platform === platform)?.alternatives.map(({ name }) => name);
    expect(catalog.find((choice) => choice.platform === 'mac')?.href).toMatch(/\/Tau-macos-arm64\.dmg$/u);
    expect(listed('mac')).toEqual([]);
    expect(catalog.find((choice) => choice.platform === 'macIntel')?.href).toMatch(/\/Tau-macos-x64\.dmg$/u);
    expect(listed('macIntel')).toEqual([]);
    expect(listed('windows')).toEqual(['Tau-win32-x64.zip']);
    // The ZIP is still part of the route: a route without it is incomplete and rejected.
    const withoutZip = projection();
    withoutZip.routes[0]!.artifacts = withoutZip.routes[0]!.artifacts.filter(({ kind }) => kind !== 'macos-zip');
    expect(() => select(withoutZip)).toThrow(/incomplete/u);
  });
  it.each([
    { schemaVersion: 2 },
    { promoted: false },
    { channel: 'staging' },
    { version: '0.3.0' },
    { sourceCommit: 'bad' },
    { extra: true },
    { routes: [] },
  ])('rejects unqualified or inconsistent catalog %j', (change) => {
    expect(() => select({ ...projection(), ...change })).toThrow();
  });
  it('requires actual CI and VM release qualification for every selected route', () => {
    for (const qualification of [
      { ci: false, vm: true, trust: 'release' },
      { ci: true, vm: false, trust: 'release' },
      { ci: true, vm: true, trust: 'test' },
    ]) {
      const value = projection();
      value.routes[0]!.qualification = qualification;
      expect(() => select(value)).toThrow();
    }
    const partial = projection();
    partial.routes.pop();
    expect(() => select(partial)).toThrow(/every supported route/u);
  });
  it('refuses malformed artifacts, duplicates and injected URLs', () => {
    for (const change of [
      { name: '../../evil.exe' },
      { sha256: 'wrong' },
      { size: 0 },
      { url: 'https://evil.test/file' },
      { kind: 'windows-nsis' },
    ]) {
      const value = projection();
      Object.assign(value.routes[0]!.artifacts[0]!, change);
      expect(() => select(value)).toThrow();
    }
    const inconsistent = projection();
    inconsistent.routes[4]!.artifacts[1]!.sha256 = 'c'.repeat(64);
    expect(() => select(inconsistent)).toThrow(/inconsistent bytes/u);
    const value = projection();
    value.routes.push(value.routes[0]!);
    expect(() => select(value)).toThrow(/duplicate/u);
  });
  it('admits a separately qualified staging subset with the mapped version', () => {
    const value = {
      ...projection(),
      tag: 'desktop-staging@0.1.0-staging.75',
      version: '1.0.75',
      channel: 'staging',
      routes: [projection().routes[0]!],
    };
    const catalog = createDesktopDownloadCatalog({
      enabled: true,
      channel: 'staging',
      qualification: value,
    });
    expect(catalog?.[0]?.href).toContain('https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.75/');
    expect(() => select(value)).toThrow();
  });
  it("labels the calls to action that lead to the download page with the visitor's system", () => {
    expect(desktopDownloadLabel('mac')).toContain('<span>Download for Mac</span>');
    expect(desktopDownloadLabel('windows')).toContain('<span>Download for Windows</span>');
    expect(desktopDownloadLabel('linux')).toContain('<span>Download for Linux</span>');
    expect(JSON.stringify(desktopDownloads)).not.toContain('Tau-macos');
  });
  it('selects both Mac disk images from a Mac-only staging catalog with their lane version', () => {
    const value = projection();
    const catalog = createDesktopDownloadCatalog({
      enabled: true,
      channel: 'staging',
      qualification: {
        ...value,
        tag: 'desktop-staging@0.1.0-staging.455',
        version: '1.4.55',
        channel: 'staging',
        routes: value.routes.slice(0, 2),
      },
    })!;
    expect(catalog.map((choice) => [choice.platform, choice.primaryKind, choice.href])).toEqual([
      [
        'mac',
        'macos-dmg',
        'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
      ],
      [
        'macIntel',
        'macos-dmg',
        'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-x64.dmg',
      ],
    ]);
    for (const choice of catalog) {
      expect(choice.version).toBe('1.4.55');
      expect(choice.alternatives).toEqual([]);
    }
    expect(() =>
      createDesktopDownloadCatalog({
        enabled: true,
        channel: 'production',
        qualification: { ...value, routes: value.routes.slice(0, 2) },
      }),
    ).toThrow(/every supported route/u);
  });
  it('offers staging Mac disk images admitted on CI evidence and keeps the pending state as data', () => {
    const value = projection();
    const staging = (routes: unknown[]) => ({
      ...value,
      tag: 'desktop-staging@0.1.0-staging.455',
      version: '1.4.55',
      channel: 'staging',
      routes,
    });
    const pending = value.routes.slice(0, 2).map((route) => ({
      ...route,
      qualification: { ci: true, vm: 'pending', trust: 'release' },
    }));
    const catalog = createDesktopDownloadCatalog({
      enabled: true,
      channel: 'staging',
      qualification: staging(pending),
    })!;
    expect(catalog.map((choice) => [choice.platform, choice.primaryKind, choice.cleanHost])).toEqual([
      ['mac', 'macos-dmg', 'pending'],
      ['macIntel', 'macos-dmg', 'pending'],
    ]);
    expect(catalog.every((choice) => choice.href.endsWith('.dmg'))).toBe(true);
    // One route may be clean-host qualified while the other is pending; each says only what it has.
    const mixed = createDesktopDownloadCatalog({
      enabled: true,
      channel: 'staging',
      qualification: staging([value.routes[0]!, pending[1]!]),
    })!;
    expect(mixed.map((choice) => choice.cleanHost)).toEqual(['passed', 'pending']);
    expect(select(projection())!.every((choice) => choice.cleanHost === 'passed')).toBe(true);
    // Production admits pending clean-host acceptance only on the Mac and beta Windows routes, and records it on each.
    for (const index of value.routes.keys()) {
      const production = projection();
      production.routes[index]!.qualification = {
        ci: true,
        vm: 'pending',
        trust: 'release',
      };
      const { route } = production.routes[index]!;
      if (route === 'macos-zip' || route === 'windows-nsis') {
        const admitted = select(production)!;
        expect(admitted.filter((choice) => choice.cleanHost === 'pending')).toHaveLength(1);
        expect(admitted.find((choice) => choice.cleanHost === 'pending')?.platform).toBe(
          route === 'windows-nsis' ? 'windows' : index === 0 ? 'mac' : 'macIntel',
        );
      } else {
        expect(() => select(production)).toThrow(/release qualification/u);
      }
    }
    // Staging admits the beta Windows route as pending too (operator ruling 2026-11-17T08:27Z).
    const windowsPending = {
      ...value.routes[2]!,
      qualification: { ci: true, vm: 'pending', trust: 'release' },
    };
    expect(
      createDesktopDownloadCatalog({
        enabled: true,
        channel: 'staging',
        qualification: staging([windowsPending]),
      })!.map((choice) => [choice.platform, choice.cleanHost]),
    ).toEqual([['windows', 'pending']]);
    // Linux never: only the exact `pending` marker on Mac and Windows routes, with release CI evidence.
    for (const index of [3, 4]) {
      const route = {
        ...value.routes[index]!,
        qualification: { ci: true, vm: 'pending', trust: 'release' },
      };
      expect(() =>
        createDesktopDownloadCatalog({
          enabled: true,
          channel: 'staging',
          qualification: staging([route]),
        }),
      ).toThrow(/release qualification/u);
    }
    for (const qualification of [
      { ci: true, vm: false, trust: 'release' },
      { ci: true, vm: 'skipped', trust: 'release' },
      { ci: true, vm: 'Pending', trust: 'release' },
      { ci: false, vm: 'pending', trust: 'release' },
      { ci: 'pending', vm: 'pending', trust: 'release' },
      { ci: true, vm: 'pending', trust: 'test' },
      { ci: true, vm: 'pending', trust: 'release', cleanHost: 'passed' },
    ]) {
      expect(() =>
        createDesktopDownloadCatalog({
          enabled: true,
          channel: 'staging',
          qualification: staging([{ ...pending[0]!, qualification }, pending[1]!]),
        }),
      ).toThrow();
    }
  });
  it('rejects a Mac route whose disk image is missing or replaced by another kind', () => {
    for (const artifacts of [
      [projection().routes[0]!.artifacts[1]!],
      [{ ...projection().routes[0]!.artifacts[1]! }, { ...projection().routes[0]!.artifacts[1]! }],
    ]) {
      const value = projection();
      value.routes[0]!.artifacts = artifacts;
      expect(() => select(value)).toThrow();
    }
  });
});

// D-H5: production composes one complete catalog per promoted platform, each from its own candidate and tag.
describe('composed per-platform desktop download catalog', () => {
  const platformCatalog = (keep: (route: { route: string; target: string }) => boolean) => {
    const value = projection();
    value.routes = value.routes.filter(keep);
    return value;
  };
  const mac = () => platformCatalog(({ route, target }) => route === 'macos-zip' && target === 'darwin-arm64');
  const linux = () => platformCatalog(({ target }) => target === 'linux-x64');
  const windows = () => platformCatalog(({ target }) => target === 'win32-x64');
  const composed = (platforms: unknown[]) => ({
    schemaVersion: 2,
    channel: 'production',
    promoted: true,
    platforms,
  });

  it('admits a production Linux platform alone, then Mac and Linux from different tags', () => {
    expect(select(composed([{ lane: 'linux', catalog: linux() }]))?.map(({ platform }) => platform)).toEqual([
      'linux',
      'linuxPortable',
    ]);
    const later = { ...linux(), tag: 'desktop@0.3.0', version: '0.3.0' };
    later.routes = later.routes.map((route) => ({
      ...route,
      artifacts: route.artifacts.map((item) => ({
        ...item,
        name: item.name.replaceAll('0.2.0', '0.3.0'),
      })),
    }));
    const both = select(
      composed([
        { lane: 'macos', catalog: mac() },
        { lane: 'linux', catalog: later },
      ]),
    )!;
    expect(both.map(({ platform }) => platform)).toEqual(['mac', 'linux', 'linuxPortable']);
    expect(both[0]?.href).toBe('https://downloads.tau.new/releases/desktop%400.2.0/Tau-macos-arm64.dmg');
    expect(both[2]?.sha256).toHaveLength(64);
    expect(both[1]?.alternatives.some(({ href }) => href.includes('desktop%400.3.0'))).toBe(true);
  });

  it('admits a production Windows platform alone and beside Mac and Linux', () => {
    expect(select(composed([{ lane: 'windows', catalog: windows() }]))?.map(({ platform }) => platform)).toEqual([
      'windows',
    ]);
    const all = select(
      composed([
        { lane: 'macos', catalog: mac() },
        { lane: 'windows', catalog: windows() },
        { lane: 'linux', catalog: linux() },
      ]),
    )!;
    expect(all.map(({ platform }) => platform)).toEqual(['mac', 'windows', 'linux', 'linuxPortable']);
    expect(all[1]?.href).toBe('https://downloads.tau.new/releases/desktop%400.2.0/Tau-win32-x64.exe');
  });

  it('refuses a partial, mislabelled, duplicated or other-channel platform', () => {
    const appImageOnly = platformCatalog(({ route }) => route === 'linux-appimage');
    for (const document of [
      composed([]),
      composed([{ lane: 'linux', catalog: appImageOnly }]),
      composed([{ lane: 'macos', catalog: linux() }]),
      composed([{ lane: 'linux', catalog: projection() }]),
      composed([{ lane: 'windows', catalog: projection() }]),
      composed([{ lane: 'windows', catalog: linux() }]),
      composed([{ lane: 'linux', catalog: windows() }]),
      composed([{ lane: '__proto__', catalog: windows() }]),
      composed([
        { lane: 'linux', catalog: linux() },
        { lane: 'linux', catalog: linux() },
      ]),
      {
        ...composed([{ lane: 'linux', catalog: linux() }]),
        channel: 'staging',
      },
      { ...composed([{ lane: 'linux', catalog: linux() }]), promoted: false },
      { ...composed([{ lane: 'linux', catalog: linux() }]), extra: true },
      composed([{ lane: 'linux', catalog: linux(), extra: true }]),
    ]) {
      expect(() => select(document)).toThrow();
    }
  });
});

// The live composed catalogs, captured 2026-11-27 from downloads.taucad.dev and downloads.tau.new latest/installers.json.
describe('live composed desktop download catalogs', () => {
  type Live = {
    schemaVersion: 2;
    channel: 'staging' | 'production';
    promoted: true;
    platforms: Array<{
      lane: string;
      catalog: {
        tag: string;
        version: string;
        routes: Array<{
          route: string;
          target: string;
          artifacts: Array<{
            kind: string;
            name: string;
            sha256: string;
            size: number;
          }>;
        }>;
      };
    }>;
  };
  const live = (channel: 'staging' | 'production'): Live =>
    JSON.parse(readFileSync(new URL(`fixtures/installers-${channel}.json`, import.meta.url), 'utf8')) as Live;
  const admit = (document: Live) =>
    createDesktopDownloadCatalog({
      enabled: true,
      channel: document.channel,
      qualification: document,
    });
  const lane = (document: Live, name: string) => document.platforms.find((platform) => platform.lane === name)!;
  const appImage = (document: Live) =>
    lane(document, 'linux').catalog.routes.find((route) => route.route === 'linux-appimage')!;

  it.each([
    ['staging', 'https://downloads.taucad.dev/releases/desktop-staging%400.2.0-staging.1180', 'tau-staging'],
    ['production', 'https://downloads.tau.new/releases/desktop%400.4.0', 'tau'],
  ] as const)('admits every lane of the live %s catalog with the Apple silicon DMG first', (channel, macBase, deb) => {
    const document = live(channel);
    const catalog = admit(document)!;
    expect(catalog.map(({ platform }) => platform)).toEqual(['mac', 'linux', 'linuxPortable']);
    const dmg = lane(document, 'macos').catalog.routes[0]!.artifacts.find(({ kind }) => kind === 'macos-dmg')!;
    expect(catalog[0]).toMatchObject({
      href: `${macBase}/Tau-macos-arm64.dmg`,
      primaryKind: 'macos-dmg',
      cleanHost: 'pending',
      sha256: dmg.sha256,
      size: dmg.size,
    });
    // The managed AppImage's APT packages carry the channel's names, as the desktop release contract names them.
    const { version } = lane(document, 'linux').catalog;
    expect(catalog[2]?.href).toMatch(/\/Tau-linux-x64\.AppImage$/u);
    expect(catalog[2]?.alternatives.map(({ name }) => name).sort()).toEqual(
      [
        'Tau-linux-x64.tar.gz',
        `${deb}-appimage-runtime-${version}_${version}_amd64.deb`,
        `${deb}-appimage_${version}_amd64.deb`,
      ].sort(),
    );
  });

  it.each(['staging', 'production'] as const)(
    'keeps every AppImage artifact check strict on the live %s catalog',
    (channel) => {
      const other = channel === 'staging' ? 'tau-' : 'tau-staging-';
      const mutations: Array<(route: ReturnType<typeof appImage>) => void> = [
        // The route as it was before the 2026-11-16 Linux promotions: image and tar only.
        (route) => {
          route.artifacts = route.artifacts.filter(({ kind }) => kind === 'linux-appimage' || kind === 'linux-tar');
        },
        (route) => {
          route.artifacts = route.artifacts.filter(({ kind }) => kind !== 'linux-appimage-deb-selector');
        },
        // The other channel's package name.
        (route) => {
          const selector = route.artifacts.find(({ kind }) => kind === 'linux-appimage-deb-selector')!;
          selector.name = selector.name.replace(/^tau(?:-staging)?-/u, other);
        },
        // A version that disagrees with the lane's catalog.
        (route) => {
          const runtime = route.artifacts.find(({ kind }) => kind === 'linux-appimage-deb-runtime')!;
          runtime.name = runtime.name.replace(/_amd64\.deb$/u, '.1_amd64.deb');
        },
        // The APT route's package kind in place of the AppImage's.
        (route) => {
          const runtime = route.artifacts.find(({ kind }) => kind === 'linux-appimage-deb-runtime')!;
          runtime.kind = 'linux-deb-runtime';
        },
        (route) => {
          route.artifacts.push({ ...route.artifacts[0]! });
        },
      ];
      for (const mutate of mutations) {
        const document = live(channel);
        mutate(appImage(document));
        // Only the failing Linux lane is dropped; the Apple silicon DMG stays offered.
        expect(admit(document)!.map(({ platform }) => platform)).toEqual(['mac']);
        expect(() =>
          admit({
            ...document,
            platforms: document.platforms.filter((platform) => platform.lane === 'linux'),
          }),
        ).toThrow(/no qualified platform/u);
      }
    },
  );

  it('drops only the lane that fails admission and keeps every other lane', () => {
    const incompleteMac = live('staging');
    lane(incompleteMac, 'macos').catalog.routes[0]!.artifacts.pop();
    expect(admit(incompleteMac)!.map(({ platform }) => platform)).toEqual(['linux', 'linuxPortable']);

    const otherChannelMac = live('staging');
    lane(otherChannelMac, 'macos').catalog = lane(live('production'), 'macos').catalog;
    expect(admit(otherChannelMac)!.map(({ platform }) => platform)).toEqual(['linux', 'linuxPortable']);

    const unknownLane = live('production');
    unknownLane.platforms.push({
      lane: 'beos',
      catalog: lane(unknownLane, 'macos').catalog,
    });
    expect(admit(unknownLane)!.map(({ platform }) => platform)).toEqual(['mac', 'linux', 'linuxPortable']);

    // A lane named twice is ambiguous: every copy is dropped, and the other lanes stay.
    const duplicated = live('production');
    duplicated.platforms.push(lane(duplicated, 'linux'));
    expect(admit(duplicated)!.map(({ platform }) => platform)).toEqual(['mac']);

    // A lane carrying another platform's routes is dropped.
    const misfiled = live('production');
    misfiled.platforms = [
      { lane: 'windows', catalog: lane(misfiled, 'linux').catalog },
      ...misfiled.platforms.filter((platform) => platform.lane === 'macos'),
    ];
    expect(admit(misfiled)!.map(({ platform }) => platform)).toEqual(['mac']);

    // Document-level faults still reject the whole catalog.
    for (const change of [{ channel: 'staging' }, { promoted: false }, { platforms: [] }, { extra: true }]) {
      expect(() =>
        createDesktopDownloadCatalog({
          enabled: true,
          channel: 'production',
          qualification: { ...live('production'), ...change },
        }),
      ).toThrow();
    }
  });
});

describe('download page view', () => {
  const sizes: Record<QualifiedDesktopDownload['platform'], number> = {
    mac: 421_000_000,
    macIntel: 430_000_000,
    windows: 180_000_000,
    linux: 1000,
    linuxPortable: 322_000_000,
  };
  /** The fixture channel's admitted routes, with readable sizes, for the lanes a scenario promotes. */
  const routes = (lanes: ReadonlyArray<'macos' | 'macosIntel' | 'windows' | 'linux'>) => {
    const platforms = new Set(
      lanes.flatMap((lane) =>
        lane === 'macos'
          ? ['mac']
          : lane === 'macosIntel'
            ? ['macIntel']
            : lane === 'linux'
              ? ['linux', 'linuxPortable']
              : [lane],
      ),
    );
    return select(projection())!
      .filter((route) => platforms.has(route.platform))
      .map((route) => ({ ...route, size: sizes[route.platform] }));
  };
  const input = (overrides: Partial<DownloadInput> = {}): DownloadInput => ({
    host: 'mac',
    architecture: undefined,
    channel: 'production',
    isCatalogEnabled: true,
    catalog: routes(['macos', 'windows', 'linux']),
    hasIntelDmg: true,
    beta: { windows: true, linux: true },
    hasAptSources: false,
    ...overrides,
  });
  const actionLabel = (action: MainAction): string | undefined =>
    action.kind === 'download' || action.kind === 'jump'
      ? action.link.label
      : action.kind === 'commands'
        ? action.commands.title
        : action.kind === 'unavailable'
          ? action.message
          : undefined;
  const summary = (view: DownloadView) => ({
    host: view.host,
    action: [view.hero.action.kind, actionLabel(view.hero.action)],
    meta: view.hero.meta,
    variants: view.hero.variants.map((variant) => `${variant.prompt} ${variant.link.label}`),
    title: view.install.title,
    steps: view.install.steps,
    notes: view.install.notes.map((note) => note.label),
  });
  const base = 'https://downloads.tau.new/releases/desktop%400.2.0';

  // The canvas scenarios (docs/research/artifacts/desktop-download-page/canvas/scenarios.ts).
  it.each([
    [
      'mac-apple-silicon',
      input({ architecture: 'arm' }),
      {
        host: 'mac',
        action: ['download', 'Download for Mac with Apple silicon'],
        meta: 'Version 0.2.0 · macOS 13 or later · 421 MB',
        variants: ['Intel Mac? Download the Intel beta DMG'],
        title: 'Install on Mac',
        steps: copy.mac.steps,
        notes: ['Update'],
      },
    ],
    [
      'mac-intel',
      input({ architecture: 'x86' }),
      {
        host: 'mac',
        action: ['download', 'Download for Intel Mac'],
        // The beta DMG sits outside the catalog: the page knows no version or size for it.
        meta: 'macOS 13 or later',
        variants: ['Apple silicon? Download for Mac with Apple silicon'],
        title: 'Install on Mac',
        steps: copy.mac.steps,
        notes: ['Update'],
      },
    ],
    [
      'mac-intel-zip',
      input({ hasIntelDmg: false }),
      {
        host: 'mac',
        action: ['download', 'Download for Mac with Apple silicon'],
        meta: 'Version 0.2.0 · macOS 13 or later · 421 MB',
        variants: ['Intel Mac? Download the Intel beta ZIP'],
        title: 'Install on Mac',
        steps: copy.mac.steps,
        notes: ['Update'],
      },
    ],
    [
      'windows',
      input({ host: 'windows', architecture: 'x86' }),
      {
        host: 'windows',
        action: ['download', 'Download for Windows'],
        meta: 'Version 0.2.0 · Windows 11, 64-bit · 180 MB',
        variants: [],
        title: 'Install on Windows',
        steps: copy.windows.stepsWhenOpened,
        notes: [copy.windows.smartScreenLabel, copy.windows.sandboxLabel, 'Update'],
      },
    ],
    [
      'windows-zip',
      input({ host: 'windows', catalog: routes(['macos', 'linux']) }),
      {
        host: 'windows',
        action: ['download', 'Download for Windows'],
        meta: 'Windows 11, 64-bit · ZIP',
        variants: [],
        title: 'Install on Windows',
        steps: copy.windows.zipSteps,
        notes: ['Update'],
      },
    ],
    [
      'linux, before the APT source file is published',
      input({ host: 'linux' }),
      {
        host: 'linux',
        action: ['download', 'Download for Linux'],
        meta: 'Version 0.2.0 · x64 · AppImage · 322 MB',
        variants: [],
        title: 'Install on Linux',
        steps: copy.linux.appImageSteps,
        notes: [copy.linux.appImageNeedsLabel, 'Update'],
      },
    ],
    [
      'linux, once the APT source file is published',
      input({ host: 'linux', hasAptSources: true }),
      {
        host: 'linux',
        action: ['commands', 'Install with APT'],
        meta: 'Version 0.2.0 · Ubuntu 24.04 or later · Debian 13 or later · x64',
        variants: ['Other distribution? Download the AppImage'],
        title: 'Install on Linux',
        steps: copy.linux.steps,
        notes: ['Update'],
      },
    ],
    [
      'unknown',
      input({ host: undefined }),
      {
        host: undefined,
        action: ['jump', 'Choose your platform'],
        meta: 'Mac · Windows · Linux',
        variants: [],
        title: 'Tau Desktop runs on Mac, Windows and Linux',
        steps: [],
        notes: [],
      },
    ],
    [
      'catalog-unreachable',
      input({ catalog: 'failed' }),
      {
        host: 'mac',
        action: ['unavailable', 'Couldn’t load the Mac download.'],
        meta: '',
        variants: ['Intel Mac? Download the Intel beta DMG'],
        title: 'Install on Mac',
        steps: copy.mac.steps,
        notes: ['Update'],
      },
    ],
  ] as const)('renders the %s scenario', (_name, scenario, expected) => {
    expect(summary(downloadView(scenario))).toEqual(expected);
  });

  it('links each platform to its own file, with its Beta state, and the Intel line to the channel', () => {
    const view = downloadView(input({ architecture: 'arm' }));
    expect(view.hero.action).toEqual({
      kind: 'download',
      link: {
        label: copy.mac.download,
        href: `${base}/Tau-macos-arm64.dmg`,
        icon: 'apple',
        platform: 'mac',
      },
    });
    expect(view.hero.variants[0]?.link).toEqual({
      label: 'Download the Intel beta DMG',
      href: 'https://downloads.tau.new/latest/Tau-macos-x64.dmg',
      isBeta: true,
      beta: 'macIntel',
    });
    const [mac, windows, linux] = view.platforms;
    expect([mac?.isBeta, windows?.isBeta, linux?.isBeta]).toEqual([false, true, true]);
    expect(windows?.action).toMatchObject({
      link: { href: `${base}/Tau-win32-x64.exe`, isBeta: true },
    });
    expect(linux?.action).toMatchObject({
      link: { href: `${base}/Tau-linux-x64.AppImage`, isBeta: true },
    });
    // Clearing a platform's Beta flag clears its badge.
    const qualified = downloadView(input({ beta: { windows: false, linux: false } }));
    expect(qualified.platforms.map((platform) => platform.isBeta)).toEqual([false, false, false]);
    // On staging every fallback link stays on the staging origin.
    const staging = downloadView(input({ channel: 'staging', catalog: [], hasIntelDmg: false }));
    expect(
      staging.platforms.map(({ action }) =>
        action.kind === 'download' || action.kind === 'jump' ? action.link.href : undefined,
      ),
    ).toEqual([
      undefined,
      'https://downloads.taucad.dev/latest/Tau-win32-x64.zip',
      'https://downloads.taucad.dev/latest/Tau-linux-x64.tar.gz',
    ]);
    expect(staging.platforms[0]?.variants[0]?.link.href).toBe('https://downloads.taucad.dev/latest/Tau-macos-x64.zip');
    expect(staging.install.notes[0]?.body).toContain('staging channel');
  });

  it('leads an x86 Mac with the Intel DMG, with its own version and size once qualified', () => {
    const qualified = downloadView(input({ architecture: 'x86', catalog: routes(['macos', 'macosIntel']) }));
    expect(qualified.hero.action).toMatchObject({
      kind: 'download',
      link: { label: copy.mac.intelDetectedDownload, href: `${base}/Tau-macos-x64.dmg` },
    });
    expect(qualified.hero.meta).toBe('Version 0.2.0 · macOS 13 or later · 430 MB');
    // With no Apple silicon download to offer, the Intel DMG still leads, with no alternative under it.
    const withoutAppleSilicon = downloadView(input({ architecture: 'x86', catalog: routes(['macosIntel']) }));
    expect(withoutAppleSilicon.hero.action).toMatchObject({
      kind: 'download',
      link: { href: `${base}/Tau-macos-x64.dmg` },
    });
    expect(withoutAppleSilicon.hero.variants).toEqual([]);
    const failed = downloadView(input({ architecture: 'x86', catalog: 'failed' }));
    expect(failed.hero.action).toMatchObject({
      kind: 'download',
      link: { href: 'https://downloads.tau.new/latest/Tau-macos-x64.dmg' },
    });
  });

  it('keeps an admitted AppImage when the catalog has no APT route', () => {
    const appImageOnly = routes(['linux']).filter((route) => route.platform === 'linuxPortable');
    const view = downloadView(input({ host: 'linux', catalog: appImageOnly, hasAptSources: true }));
    expect(view.hero.action).toMatchObject({
      kind: 'download',
      link: { href: `${base}/Tau-linux-x64.AppImage` },
    });
  });

  it('applies the platform Beta flags to the archive fallbacks', () => {
    const [, windows, linux] = downloadView(input({ catalog: [], beta: { windows: false, linux: false } })).platforms;
    expect([windows?.isBeta, linux?.isBeta]).toEqual([false, false]);
    expect(windows?.action).toMatchObject({ link: { href: /\.zip$/u, isBeta: false } });
    expect(linux?.action).toMatchObject({ link: { href: /\.tar\.gz$/u, isBeta: false } });
  });

  it("reads each platform's version from its own lane", () => {
    const catalog = createDesktopDownloadCatalog({
      enabled: true,
      channel: 'staging',
      qualification: JSON.parse(readFileSync(new URL('fixtures/installers-staging.json', import.meta.url), 'utf8')),
    })!;
    const view = downloadView(input({ channel: 'staging', catalog }));
    expect(view.platforms.map((platform) => platform.meta.split(' · ')[0])).toEqual([
      'Version 1.11.80',
      'Windows 11, 64-bit',
      'Version 1.13.72',
    ]);
  });

  it('tells "the catalog is switched off" from "the catalog failed" and from "still loading"', () => {
    const off = downloadView(input({ isCatalogEnabled: false, catalog: routes(['macos']) }));
    expect(off.platforms[0]?.action).toEqual({ kind: 'none' });
    // Nothing to retry: the Mac visitor is pointed at the list, where the Intel line still is.
    expect(summary(off)).toMatchObject({
      action: ['jump', 'Choose your platform'],
      variants: ['Intel Mac? Download the Intel beta DMG'],
      steps: [],
    });
    expect(downloadView(input({ catalog: 'loading' })).platforms[0]?.action).toEqual({ kind: 'none' });
    expect(downloadView(input({ catalog: 'failed' })).platforms[0]?.action).toEqual({
      kind: 'unavailable',
      message: copy.mac.unavailable,
    });
    // A failed catalog leaves Windows and Linux on their archives.
    const failed = downloadView(input({ catalog: 'failed' }));
    expect(failed.platforms.slice(1).map((platform) => platform.meta)).toEqual([
      'Windows 11, 64-bit · ZIP',
      'x64 · tar.gz',
    ]);
  });

  it('labels the Intel line by the file it serves, and drops beta once the catalog admits an Intel DMG', () => {
    const intel = (overrides: Partial<DownloadInput>) => downloadView(input(overrides)).platforms[0]!.variants[0]!.link;
    expect(intel({ hasIntelDmg: true })).toMatchObject({
      label: 'Download the Intel beta DMG',
      isBeta: true,
    });
    expect(intel({ hasIntelDmg: false })).toMatchObject({
      label: 'Download the Intel beta ZIP',
      isBeta: true,
    });
    expect(intel({ hasIntelDmg: false }).href).toMatch(/\/latest\/Tau-macos-x64\.zip$/u);
    expect(intel({ catalog: routes(['macos', 'macosIntel']) })).toEqual({
      label: 'Download the Intel DMG',
      href: `${base}/Tau-macos-x64.dmg`,
      platform: 'macIntel',
    });
    // The ZIP step appears in the Mac section only when the Intel line serves the ZIP.
    expect(downloadView(input({ hasIntelDmg: false })).platforms[0]?.reference.extraInstall).toEqual([
      copy.mac.zipStep,
    ]);
    expect(downloadView(input()).platforms[0]?.reference.extraInstall).toEqual([]);
    // Without a published Intel DMG the Apple silicon build leads even when the browser reports x86.
    expect(summary(downloadView(input({ architecture: 'x86', hasIntelDmg: false }))).action).toEqual([
      'download',
      copy.mac.download,
    ]);
    expect(pageDecisions.isIntelFirstWhenDetected).toBe(true);
  });

  it('prints the exact APT commands per channel, and only once the channel publishes its source file', () => {
    expect(aptCommands('production')).toBe(
      [
        'wget -qO /tmp/tau.sources https://downloads.tau.new/apt/tau.sources &&',
        '  sudo install -m 644 /tmp/tau.sources /etc/apt/sources.list.d/ &&',
        '  sudo apt update && sudo apt install tau',
      ].join('\n'),
    );
    expect(aptCommands('staging')).toBe(
      [
        'wget -qO /tmp/tau-staging.sources https://downloads.taucad.dev/apt/tau-staging.sources &&',
        '  sudo install -m 644 /tmp/tau-staging.sources /etc/apt/sources.list.d/ &&',
        '  sudo apt update && sudo apt install tau-staging',
      ].join('\n'),
    );
    // Until the channel's source file answers, no visitor is given commands that fail.
    expect([channels.production.sources, channels.staging.sources]).toEqual(['tau.sources', 'tau-staging.sources']);
    for (const host of ['mac', 'windows', 'linux', undefined] as const) {
      const view = downloadView(input({ host }));
      expect(JSON.stringify(view)).not.toMatch(/apt install|sources\.list|Install with APT|with APT/u);
    }
    const published = downloadView(input({ host: 'linux', hasAptSources: true }));
    expect(published.hero.action).toEqual({
      kind: 'commands',
      commands: {
        title: copy.linux.aptTitle,
        text: aptCommands('production'),
        isBeta: true,
      },
    });
    expect(published.platforms[2]?.aptCommands).toBe(aptCommands('production'));
    expect(downloadView(input({ host: 'mac', hasAptSources: true })).platforms[2]?.action).toMatchObject({
      kind: 'jump',
      link: { label: copy.linux.aptLink, href: '#linux' },
    });
  });

  it("shows each platform's SHA-256 with the command for that system", () => {
    const [mac, windows, linux] = downloadView(input()).platforms;
    expect(mac?.reference.digests).toEqual([
      {
        file: 'Tau-macos-arm64.dmg',
        sha256: 'a'.repeat(64),
        command: 'shasum -a 256 ~/Downloads/Tau-macos-arm64.dmg',
      },
    ]);
    expect(windows?.reference.digests[0]?.command).toBe(String.raw`Get-FileHash .\Tau-win32-x64.exe`);
    expect(linux?.reference.digests[0]?.command).toBe('sha256sum Tau-linux-x64.AppImage');
  });

  it('never ships a placeholder or a release-internal word', () => {
    // Unconfirmed facts are absent, and the sentences that need them are left out.
    expect(facts.windowsPublisher).toBeUndefined();
    expect(downloadView(input({ host: 'linux', hasAptSources: true })).platforms[2]?.reference.fingerprint).toBe(
      undefined,
    );
    expect(
      downloadView(input({ host: 'linux', hasAptSources: true, aptFingerprint: 'F'.repeat(40) })).platforms[2]
        ?.reference.fingerprint,
    ).toEqual({ label: copy.linux.fingerprintLabel, value: 'F'.repeat(40) });
    const views = [
      ...(['mac', 'windows', 'linux', undefined] as const).map((host) => downloadView(input({ host }))),
      downloadView(input({ host: 'linux', hasAptSources: true })),
      downloadView(input({ catalog: 'failed' })),
      downloadView(input({ catalog: [], hasIntelDmg: false })),
    ];
    for (const view of views) {
      const text = JSON.stringify(view);
      expect(text).not.toMatch(/\{(?:publisher|40-character|version|size)/u);
      for (const word of bannedPageWords) {
        expect(text).not.toContain(word);
      }
    }
    for (const word of bannedPageWords) {
      expect(JSON.stringify(copy)).not.toContain(word);
    }
    expect(JSON.stringify(downloadView(input({ host: 'windows' })))).not.toContain('publisher is');
  });

  it('formats sizes as a file manager does', () => {
    expect(formatSize(421_337_000)).toBe('421 MB');
    expect(formatSize(1_234_000_000)).toBe('1.2 GB');
  });

  it('reads the CPU family only from Client Hints, and never guesses', async () => {
    const hints = (architecture: string) => ({
      userAgentData: {
        getHighEntropyValues: async (): Promise<{ architecture?: string }> => ({
          architecture,
        }),
      },
    });
    await expect(detectArchitecture(hints('arm'))).resolves.toBe('arm');
    await expect(detectArchitecture(hints('x86'))).resolves.toBe('x86');
    await expect(detectArchitecture(hints(''))).resolves.toBeUndefined();
    await expect(detectArchitecture({})).resolves.toBeUndefined();
    await expect(
      detectArchitecture({
        userAgentData: {
          getHighEntropyValues: async () => {
            throw new Error('denied');
          },
        },
      }),
    ).resolves.toBeUndefined();
  });
});
