import { downloadsOrigin } from '#www/environment.js';
import { platformIcons } from '#www/platform-icons.js';

/**
 * Mac builds are offered only as a qualified disk image from the installer catalog: there is no archive fallback, so a
 * Mac entry stays hidden until the catalog admits its DMG.
 */
const macDownloads = {
  mac: {
    label: 'Mac',
    icon: platformIcons.apple,
    updates: 'Updates download automatically. Tau asks before restarting and saves your projects first.',
  },
  macIntel: {
    label: 'Intel',
    icon: platformIcons.apple,
    updates: 'Updates download automatically. Tau asks before restarting and saves your projects first.',
  },
};

/** Platforms that still link a channel archive before (or without) the installer catalog. */
export const archiveDownloads = {
  windows: {
    label: 'Windows',
    icon: platformIcons.windows,
    file: 'Tau-win32-x64.zip',
    /** Listed as beta until native x64 consumer evidence qualifies the Windows build. */
    beta: true,
    detail: 'Windows x64 · ZIP download',
    install: 'Extract the ZIP to a folder you own, then run Tau.exe and sign in.',
    updates:
      'Updates are manual: download the new version from this page and replace the app. Keep your project files.',
  },
  linux: {
    label: 'Linux',
    icon: platformIcons.linux,
    file: 'Tau-linux-x64.tar.gz',
    /** Listed as beta until the Linux build is qualified on a real device (deferred and untested, 2026-11-17). */
    beta: true,
    detail: 'Linux x64 · tar.gz download',
    install: 'Extract the archive to a folder you own, then run Tau and sign in.',
    updates:
      'Updates are manual: download the new version from this page and replace the app. Keep your project files.',
  },
};

/** The published architectures are explicit; browser OS hints do not establish CPU compatibility. */
export const desktopDownloads = { ...macDownloads, ...archiveDownloads };

/**
 * @param platform - A desktop platform.
 * @returns Whether the platform links a channel archive without the installer catalog.
 */
export const isArchivePlatform = (platform: keyof typeof desktopDownloads): platform is keyof typeof archiveDownloads =>
  Object.hasOwn(archiveDownloads, platform);

/**
 * Whether a platform's download entries are marked beta: an archive platform by its own `beta` flag, the installer
 * catalog's portable Linux route as Linux. Clearing a flag removes its badge everywhere.
 *
 * @param platform - A desktop platform or installer catalog route platform.
 * @returns Whether its download entries are marked beta.
 */
export const isBetaPlatform = (platform: keyof typeof desktopDownloads | 'linuxPortable'): boolean => {
  const archive = platform === 'linuxPortable' ? 'linux' : platform;
  return isArchivePlatform(archive) && archiveDownloads[archive].beta;
};

/**
 * Select an OS from low-entropy browser hints, without persisting or transmitting them.
 * @param browser - Navigator's optional platform hints and user agent fallback.
 * @returns A supported desktop OS, or no recommendation for mobile/unknown hosts.
 */
export const detectDesktopPlatform = (browser: {
  userAgentData?: { platform?: string; mobile?: boolean };
  platform?: string;
  userAgent?: string;
  maxTouchPoints?: number;
}): keyof typeof desktopDownloads | undefined => {
  const ua = browser.userAgent ?? '';
  const hints = [browser.userAgentData?.platform, browser.platform, ua];
  const platform = hints.find((value) => value !== undefined && value.length > 0) ?? '';
  if (
    browser.userAgentData?.mobile === true ||
    /Android|iPhone|iPad|iPod|CrOS|Mobile/iu.test(`${platform} ${ua}`) ||
    (/Mac/iu.test(platform) && (browser.maxTouchPoints ?? 0) > 1)
  ) {
    return undefined;
  }
  if (/Mac/iu.test(platform)) {
    return 'mac';
  }
  if (/Win/iu.test(platform)) {
    return 'windows';
  }
  if (/Linux/iu.test(platform) && !/aarch64|arm/iu.test(hints.join(' '))) {
    return 'linux';
  }
  return undefined;
};

/**
 * @param platform - A platform published as a channel archive.
 * @returns The production archive URL.
 */
export const desktopDownloadHref = (platform: keyof typeof archiveDownloads): string =>
  `${downloadsOrigin}/latest/${archiveDownloads[platform].file}`;

/**
 * @param platform - Published desktop build.
 * @returns Label markup from checked-in icon and product constants only.
 */
export const desktopDownloadLabel = (platform: keyof typeof desktopDownloads): string =>
  `${desktopDownloads[platform].icon}<span>Download for ${desktopDownloads[platform].label}</span>`;

/** Mac file links name the chip, because one Mac label cannot say which architecture a direct file serves. */
const macFileLabels = { mac: 'Apple silicon', macIntel: 'Intel Mac' } as const;

/**
 * Builds offered before they pass installer qualification. Each is one quiet line under its platform's entry, marked
 * beta, never recommended to a detected host, and dropped once the installer catalog admits that platform's DMG. The
 * Intel DMG is published beside each Mac release outside the catalog (`desktop-intel-beta-dmg.yml`); a channel that has
 * not published it falls back to the Intel update ZIP, which every Mac release publishes.
 */
export const betaDownloads = {
  macIntel: {
    file: 'Tau-macos-x64.dmg',
    fallback: 'Tau-macos-x64.zip',
    prompt: 'Intel Mac?',
    label: 'Download the Intel beta DMG',
    fallbackLabel: 'Download the Intel beta ZIP',
  },
};

/**
 * @param platform - A platform offered as a beta file.
 * @param file - The beta file, or the fallback served when a channel has not published it.
 * @returns The production channel's latest file URL.
 */
export const betaDownloadHref = (platform: keyof typeof betaDownloads, file: 'file' | 'fallback' = 'file'): string =>
  `${downloadsOrigin}/latest/${betaDownloads[platform][file]}`;

/**
 * Label a link that downloads a file directly. A Mac link only ever serves its qualified DMG, so it says DMG and names
 * the chip; Windows and Linux keep their platform label.
 * @param platform - Published desktop build.
 * @returns Label markup from checked-in icon and product constants only.
 */
export const desktopFileLabel = (platform: keyof typeof desktopDownloads): string =>
  platform === 'mac' || platform === 'macIntel'
    ? `${desktopDownloads[platform].icon}<span>Download DMG for ${macFileLabels[platform]}</span>`
    : desktopDownloadLabel(platform);

const macDiskImageInstall =
  'Open the DMG to mount it, drag Tau to Applications, eject the disk image, then launch Tau from Applications and sign in.';

/** Promoted installer catalog is opt-in; legacy callers above keep their existing downloads. */
export type QualifiedDesktopDownload = {
  readonly platform: keyof typeof desktopDownloads | 'linuxPortable';
  readonly label: string;
  readonly detail: string;
  readonly install: string;
  readonly updates: string;
  readonly href: string;
  /** The primary artifact's kind; only `macos-dmg` is a disk image. */
  readonly primaryKind: string;
  /** Whether clean-host (operator VM) acceptance passed; `pending` is admitted only on Mac and Windows routes. */
  readonly cleanHost: 'passed' | 'pending';
  readonly sha256: string;
  readonly size: number;
  /** Other files the page lists for this route; a Mac route lists none, because its DMG replaces its ZIP. */
  readonly alternatives: ReadonlyArray<{ name: string; href: string; sha256: string; size: number }>;
};

const catalogRecord = (input: unknown, fields: readonly string[]): Record<string, unknown> => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Invalid installer catalog record');
  }
  const value = input as Record<string, unknown>;
  if (Object.keys(value).length !== fields.length || fields.some((field) => !Object.hasOwn(value, field))) {
    throw new TypeError('Unknown or missing installer catalog fields');
  }
  return value;
};
const catalogString = (value: unknown, pattern: RegExp): string => {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new TypeError('Invalid installer catalog identity');
  }
  return value;
};

/** One candidate's schema 1 catalog: identity, qualification and exact artifact names. */
const admitDesktopCatalog = (
  input: unknown,
  channel: 'production' | 'staging',
  immutableArtifacts: Map<string, { sha256: string; size: number }>,
): { result: QualifiedDesktopDownload[]; seen: ReadonlySet<string>; supported: number } => {
  const options = { channel } as const;
  const document = catalogRecord(input, [
    'schemaVersion',
    'tag',
    'channel',
    'version',
    'sourceCommit',
    'promoted',
    'routes',
  ]);
  if (document['schemaVersion'] !== 1 || document['promoted'] !== true || document['channel'] !== options.channel) {
    throw new TypeError('Installer catalog is unpromoted, incompatible or belongs to another channel');
  }
  const tag = catalogString(document['tag'], /^desktop(?:-staging)?@[^/]+$/u);
  const version = catalogString(document['version'], /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d?)\.(?:0|[1-9]\d?)$/u);
  catalogString(document['sourceCommit'], /^[a-f\d]{40}$/u);
  const staging = /^desktop-staging@\d+\.\d+\.\d+-staging\.([1-9]\d*)$/u.exec(tag);
  const sequence = staging ? Number(staging[1]) : 0;
  const mapped = `${1 + Math.floor(sequence / 10_000)}.${Math.floor(sequence / 100) % 100}.${sequence % 100}`;
  if (
    options.channel === 'production'
      ? tag !== `desktop@${version}`
      : !staging || !Number.isSafeInteger(sequence) || sequence > 99_989_999 || mapped !== version
  ) {
    throw new TypeError('Installer catalog tag and version disagree');
  }
  if (!Array.isArray(document['routes']) || document['routes'].length === 0) {
    throw new TypeError('Installer catalog has no qualified routes');
  }
  const suffix = options.channel === 'staging' ? '-staging' : '';
  const origin = options.channel === 'staging' ? 'https://downloads.taucad.dev' : downloadsOrigin;
  const base = `${origin}/releases/${encodeURIComponent(tag)}`;
  const routeDefinitions = {
    'macos-zip:darwin-arm64': {
      platform: 'mac',
      primary: 'macos-dmg',
      names: { 'macos-dmg': 'Tau-macos-arm64.dmg', 'macos-zip': 'Tau-macos-arm64.zip' },
      detail: 'Apple silicon · DMG installer',
      install: macDiskImageInstall,
      updates: macDownloads.mac.updates,
    },
    'macos-zip:darwin-x64': {
      platform: 'macIntel',
      primary: 'macos-dmg',
      names: { 'macos-dmg': 'Tau-macos-x64.dmg', 'macos-zip': 'Tau-macos-x64.zip' },
      detail: 'Intel Mac · DMG installer',
      install: macDiskImageInstall,
      updates: macDownloads.macIntel.updates,
    },
    'windows-nsis:win32-x64': {
      platform: 'windows',
      primary: 'windows-nsis',
      names: { 'windows-nsis': 'Tau-win32-x64.exe', 'windows-zip': 'Tau-win32-x64.zip' },
      detail: 'Windows x64 · per-user installer',
      install:
        'Run the Tau installer for your account. Existing ZIP users make this move once; keep your projects and profile.',
      updates:
        'Updates download automatically. Restart now saves work before installation; ordinary quit does not install.',
    },
    'linux-apt:linux-x64': {
      platform: 'linux',
      primary: 'linux-deb-selector',
      names: {
        'linux-deb-selector': `tau${suffix}_${version}_amd64.deb`,
        'linux-deb-runtime': `tau${suffix}-runtime-${version}_${version}_amd64.deb`,
        'linux-tar': 'Tau-linux-x64.tar.gz',
      },
      detail: 'Linux x64 · APT system installation',
      install: `Enroll the signed Tau repository first, then install tau${suffix} through APT so its exact runtime dependency is installed too.`,
      updates:
        'APT owns updates. Automatic updates require administrator enrollment and remain subject to system timers, holds and policy. Restart Tau to use a newly installed version.',
    },
    'linux-appimage:linux-x64': {
      platform: 'linuxPortable',
      primary: 'linux-appimage',
      // The managed AppImage carries its own APT runtime and selector packages, named as `desktopArtifactName` names them.
      names: {
        'linux-appimage': 'Tau-linux-x64.AppImage',
        'linux-appimage-deb-runtime': `tau${suffix}-appimage-runtime-${version}_${version}_amd64.deb`,
        'linux-appimage-deb-selector': `tau${suffix}-appimage_${version}_amd64.deb`,
        'linux-tar': 'Tau-linux-x64.tar.gz',
      },
      detail: 'Linux x64 · portable AppImage',
      install:
        'Verify the published signing identity and digest, make the image executable, and keep it in a writable folder. Launch with the operating system sandbox enabled.',
      updates:
        'Authenticated updates download automatically. Restart now saves work before replacement; ordinary quit does not install. Read-only images and unsupported filesystems require manual replacement.',
    },
  } as const;
  const seen = new Set<string>();
  const result: QualifiedDesktopDownload[] = [];
  for (const input of document['routes']) {
    const route = catalogRecord(input, ['route', 'target', 'qualification', 'artifacts']);
    const key = `${catalogString(route['route'], /^[a-z-]+$/u)}:${catalogString(route['target'], /^[a-z\d-]+$/u)}`;
    if (!Object.hasOwn(routeDefinitions, key) || seen.has(key)) {
      throw new TypeError('Unsupported or duplicate installer route');
    }
    seen.add(key);
    const definition = routeDefinitions[key as keyof typeof routeDefinitions];
    const proof = catalogRecord(route['qualification'], ['ci', 'vm', 'trust']);
    // Clean-host acceptance may be pending only for a Mac route (the operator verifies the live DMG by hand) or the beta
    // Windows route the publisher admitted on CI evidence alone; every other route needs its clean-host receipt.
    const cleanHostPending =
      proof['vm'] === 'pending' && (definition.primary === 'macos-dmg' || definition.primary === 'windows-nsis');
    if (proof['ci'] !== true || (proof['vm'] !== true && !cleanHostPending) || proof['trust'] !== 'release') {
      throw new TypeError('Installer route has not passed release qualification');
    }
    if (!Array.isArray(route['artifacts']) || route['artifacts'].length !== Object.keys(definition.names).length) {
      throw new TypeError('Installer route artifacts are incomplete');
    }
    const artifacts = new Map<string, { name: string; href: string; sha256: string; size: number }>();
    for (const item of route['artifacts']) {
      const artifact = catalogRecord(item, ['kind', 'name', 'sha256', 'size']);
      const kind = catalogString(artifact['kind'], /^[a-z-]+$/u);
      const names: Readonly<Record<string, string>> = definition.names;
      if (
        !Object.hasOwn(names, kind) ||
        artifact['name'] !== names[kind] ||
        artifacts.has(kind) ||
        typeof artifact['size'] !== 'number' ||
        !Number.isSafeInteger(artifact['size']) ||
        artifact['size'] <= 0
      ) {
        throw new TypeError('Installer artifact name, kind or size is invalid');
      }
      const name = names[kind]!;
      const sha256 = catalogString(artifact['sha256'], /^[a-f\d]{64}$/u);
      const prior = immutableArtifacts.get(name);
      if (prior && (prior.sha256 !== sha256 || prior.size !== artifact['size'])) {
        throw new TypeError('Shared immutable artifact has inconsistent bytes');
      }
      immutableArtifacts.set(name, { sha256, size: artifact['size'] });
      artifacts.set(kind, {
        name,
        href: `${base}/${name}`,
        sha256,
        size: artifact['size'],
      });
    }
    const primary = artifacts.get(definition.primary)!;
    result.push({
      platform: definition.platform,
      label: definition.platform === 'linuxPortable' ? 'Linux portable' : desktopDownloads[definition.platform].label,
      detail: cleanHostPending
        ? `${definition.detail} · clean-${definition.primary === 'windows-nsis' ? 'Windows' : 'Mac'} install testing pending`
        : definition.detail,
      install: definition.install,
      updates: definition.updates,
      href: definition.platform === 'linux' ? '#linux-installation' : primary.href,
      primaryKind: definition.primary,
      cleanHost: cleanHostPending ? 'pending' : 'passed',
      sha256: primary.sha256,
      size: primary.size,
      // A Mac route's ZIP is the updater's artifact, verified above but never offered beside its DMG: the page offers a
      // Mac ZIP only where the channel has no DMG for that architecture (the Intel beta line's fallback).
      alternatives: [...artifacts.entries()]
        .filter(([kind]) => (definition.platform === 'linux' || kind !== definition.primary) && kind !== 'macos-zip')
        .map(([, artifact]) => artifact),
    });
  }
  return { result, seen, supported: Object.keys(routeDefinitions).length };
};

/** Routes each platform lane of a composed catalog must carry exactly (D-H5 per-platform promotion). */
const laneRoutes = {
  macos: ['macos-zip:darwin-arm64'],
  windows: ['windows-nsis:win32-x64'],
  linux: ['linux-apt:linux-x64', 'linux-appimage:linux-x64'],
} as const;

/**
 * Admit a publisher-produced projection only after explicit cutover and complete route qualification. Schema 1 is one
 * candidate's catalog; schema 2 composes one complete catalog per promoted platform, each from its own candidate, and
 * admits each platform on its own: a platform that fails admission is left out without hiding the others.
 * @param options - Opt-in selection and untrusted latest/installers.json document.
 * @returns Qualified installer choices, or undefined while the existing archive catalog remains selected.
 */
export const createDesktopDownloadCatalog = (options: {
  enabled: boolean;
  channel: 'production' | 'staging';
  qualification: unknown;
}): readonly QualifiedDesktopDownload[] | undefined => {
  if (!options.enabled) {
    return undefined;
  }
  const immutableArtifacts = new Map<string, { sha256: string; size: number }>();
  if (
    options.qualification !== null &&
    typeof options.qualification === 'object' &&
    (options.qualification as Record<string, unknown>)['schemaVersion'] === 2
  ) {
    const composed = catalogRecord(options.qualification, ['schemaVersion', 'channel', 'promoted', 'platforms']);
    if (composed['promoted'] !== true || composed['channel'] !== options.channel) {
      throw new TypeError('Installer catalog is unpromoted, incompatible or belongs to another channel');
    }
    if (!Array.isArray(composed['platforms']) || composed['platforms'].length === 0) {
      throw new TypeError('Installer catalog has no qualified routes');
    }
    // A lane named twice is ambiguous, so every copy of it is dropped.
    const named = composed['platforms'].map((input: unknown) =>
      input !== null && typeof input === 'object' ? (input as Record<string, unknown>)['lane'] : undefined,
    );
    const admittedLanes = new Map<string, QualifiedDesktopDownload[]>();
    for (const input of composed['platforms']) {
      // Each lane is its own candidate: one that fails admission drops only itself, and its platform keeps its archive
      // link (Mac has none, so it stays unlisted). Every check inside a lane stays strict.
      try {
        const platform = catalogRecord(input, ['lane', 'catalog']);
        const { lane } = platform;
        if (
          typeof lane !== 'string' ||
          !Object.hasOwn(laneRoutes, lane) ||
          named.filter((name: unknown) => name === lane).length !== 1
        ) {
          throw new TypeError('Unsupported or duplicate installer platform');
        }
        // Shared bytes are recorded only once the whole lane is admitted, so a rejected lane leaves no trace.
        const laneArtifacts = new Map(immutableArtifacts);
        const admitted = admitDesktopCatalog(platform['catalog'], options.channel, laneArtifacts);
        // Each platform is complete on its own: exactly its routes, never a partial or another platform's.
        if (
          JSON.stringify([...admitted.seen].sort()) !==
          JSON.stringify([...laneRoutes[lane as keyof typeof laneRoutes]].sort())
        ) {
          throw new TypeError('Installer platform catalog is incomplete or carries another platform');
        }
        for (const [name, bytes] of laneArtifacts) {
          immutableArtifacts.set(name, bytes);
        }
        admittedLanes.set(lane, admitted.result);
      } catch {
        // A rejected lane is absent from the result; the page keeps that platform's pre-catalog entry.
      }
    }
    if (admittedLanes.size === 0) {
      throw new TypeError('Installer catalog has no qualified platform');
    }
    return [...admittedLanes.values()].flat();
  }
  const admitted = admitDesktopCatalog(options.qualification, options.channel, immutableArtifacts);
  if (options.channel === 'production' && admitted.seen.size !== admitted.supported) {
    throw new TypeError('Production installer catalog requires every supported route');
  }
  return admitted.result;
};
