import { downloadsOrigin, stagingDesktopUpdateNote } from '#www/environment.js';
import { platformIcons } from '#www/platform-icons.js';

/**
 * Mac builds are offered only as a qualified disk image from the installer catalog: there is no archive fallback, so a
 * Mac entry has no download until the catalog admits its DMG.
 */
const macDownloads = {
  mac: { label: 'Mac', icon: platformIcons.apple },
  macIntel: { label: 'Intel', icon: platformIcons.apple },
};

/**
 * Platforms that still link a channel archive before (or without) the installer catalog.
 *
 * `beta` keeps a platform's Beta badge until that platform is qualified on a real device. Clearing a flag removes
 * the badge from that platform's installer, its archive fallback and its reference section alike.
 */
export const archiveDownloads = {
  windows: {
    label: 'Windows',
    icon: platformIcons.windows,
    file: 'Tau-win32-x64.zip',
    /** Listed as beta until native x64 consumer evidence qualifies the Windows build. */
    beta: true,
  },
  linux: {
    label: 'Linux',
    icon: platformIcons.linux,
    file: 'Tau-linux-x64.tar.gz',
    /** Listed as beta until the Linux build is qualified on a real device (deferred and untested, 2026-11-17). */
    beta: true,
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
 * The CPU family from User-Agent Client Hints. Only Chromium browsers answer; Safari and Firefox report every Mac as
 * Intel in the user agent, so their answer is `undefined`, never a guess. Nothing is stored or sent.
 * @param browser - Navigator's optional high-entropy hints.
 * @returns `'arm'`, `'x86'`, or `undefined` when the browser does not say.
 */
export const detectArchitecture = async (browser: {
  userAgentData?: {
    getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
  };
}): Promise<'arm' | 'x86' | undefined> => {
  try {
    const values = await browser.userAgentData?.getHighEntropyValues?.(['architecture']);
    return values?.architecture === 'arm' || values?.architecture === 'x86' ? values.architecture : undefined;
  } catch {
    return undefined;
  }
};

/**
 * @param platform - A platform published as a channel archive.
 * @returns The production archive URL.
 */
export const desktopDownloadHref = (platform: keyof typeof archiveDownloads): string =>
  `${downloadsOrigin}/latest/${archiveDownloads[platform].file}`;

/**
 * The label of a link that leads to the download page for the visitor's system (the home and pricing calls to action).
 * @param platform - Published desktop build.
 * @returns Label markup from checked-in icon and product constants only.
 */
export const desktopDownloadLabel = (platform: keyof typeof desktopDownloads): string =>
  `${desktopDownloads[platform].icon}<span>Download for ${desktopDownloads[platform].label}</span>`;

/** Promoted installer catalog is opt-in; legacy callers above keep their existing downloads. */
export type QualifiedDesktopDownload = {
  readonly platform: keyof typeof desktopDownloads | 'linuxPortable';
  /** The release version of the lane that admitted this route; lanes of one composed catalog can differ. */
  readonly version: string;
  /** The primary file; the APT route has none a visitor downloads, so it names the page's Linux section. */
  readonly href: string;
  /** The primary artifact's kind; only `macos-dmg` is a disk image. */
  readonly primaryKind: string;
  /** Whether clean-host (operator VM) acceptance passed; `pending` is admitted only on Mac and Windows routes. */
  readonly cleanHost: 'passed' | 'pending';
  readonly sha256: string;
  readonly size: number;
  /** Other files the page lists for this route; a Mac route lists none, because its DMG replaces its ZIP. */
  readonly alternatives: ReadonlyArray<{
    name: string;
    href: string;
    sha256: string;
    size: number;
  }>;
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
): {
  result: QualifiedDesktopDownload[];
  seen: ReadonlySet<string>;
  supported: number;
} => {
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
      names: {
        'macos-dmg': 'Tau-macos-arm64.dmg',
        'macos-zip': 'Tau-macos-arm64.zip',
      },
    },
    'macos-zip:darwin-x64': {
      platform: 'macIntel',
      primary: 'macos-dmg',
      names: {
        'macos-dmg': 'Tau-macos-x64.dmg',
        'macos-zip': 'Tau-macos-x64.zip',
      },
    },
    'windows-nsis:win32-x64': {
      platform: 'windows',
      primary: 'windows-nsis',
      names: {
        'windows-nsis': 'Tau-win32-x64.exe',
        'windows-zip': 'Tau-win32-x64.zip',
      },
    },
    'linux-apt:linux-x64': {
      platform: 'linux',
      primary: 'linux-deb-selector',
      names: {
        'linux-deb-selector': `tau${suffix}_${version}_amd64.deb`,
        'linux-deb-runtime': `tau${suffix}-runtime-${version}_${version}_amd64.deb`,
        'linux-tar': 'Tau-linux-x64.tar.gz',
      },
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
      version,
      href: definition.platform === 'linux' ? '#linux' : primary.href,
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

/*
 * The download page as data: every string the page shows, and one pure function from "who is visiting and what the
 * channel offers" to "what the page renders" (docs/research/artifacts/desktop-download-page/canvas/target-model.ts).
 * Nothing below reads the DOM. Braces in a string mark a value filled at render time.
 */

export type PlatformId = 'mac' | 'windows' | 'linux';
export type Icon = 'apple' | 'windows' | 'linux';

/**
 * Page behaviours that depend on how the desktop release behaves, one switch each. Related settings live where they
 * apply: the Mac button wording in `copy.mac.download`, the Beta badges in `archiveDownloads[*].beta`, and the APT
 * source file name in `channels[*].sources`.
 */
export const pageDecisions: Readonly<{
  isIntelFirstWhenDetected: boolean;
  isWindowsOpenedByInstaller: boolean;
}> = {
  /** A Mac whose browser reports an x86 CPU is offered the Intel DMG first, with Apple silicon as the alternative. */
  isIntelFirstWhenDetected: true,
  /**
   * The Windows installer opens Tau when an interactive install finishes, so the steps end there. `false` restores the
   * Start menu step for an installer that does not.
   */
  isWindowsOpenedByInstaller: true,
};

/**
 * Values the page states as facts. Each is derived from source; one that is not known is `undefined`, and the sentence
 * that needs it is left out rather than shown with a placeholder.
 */
export const facts = {
  /**
   * The bundled git payload and the Quick Look extensions are built for macOS 13.0 (`gitMacosDeploymentTarget` in
   * apps/desktop/scripts/git-payload.mts, `MACOSX_DEPLOYMENT_TARGET` in TauQuickLook.xcodeproj). The app bundle sets no
   * `LSMinimumSystemVersion` of its own, so Electron's lower default is not what Tau runs on.
   */
  macMinimum: 'macOS 13 or later',
  /** The release gate installs only on Windows 11 x64 (`assertWindowsConsumerHost`, build 22000 or later). */
  windowsMinimum: 'Windows 11, 64-bit',
  /** The APT package depends on `libc6 (>= 2.38)`; qualification VMs are Ubuntu 24.04, Ubuntu 26.04 and Debian 13. */
  linuxAptSystems: 'Ubuntu 24.04 or later · Debian 13 or later · x64',
  /** The certificate subject Windows shows. Not in source (`TAU_WINDOWS_PUBLISHER` is a build secret): unconfirmed. */
  windowsPublisher: undefined as string | undefined,
};

/**
 * Per-channel names. Staging differs only in origin and in the `-staging` suffix on package and file names. The APT
 * source file is `<origin>/apt/<sources>`; the page prints the commands only once that file answers 200
 * (`DownloadInput.hasAptSources`).
 */
export const channels = {
  production: { origin: downloadsOrigin, package: 'tau', sources: 'tau.sources' },
  staging: { origin: 'https://downloads.taucad.dev', package: 'tau-staging', sources: 'tau-staging.sources' },
} as const;

export const copy = {
  hero: {
    kicker: 'Tau Desktop',
    title: 'Download Tau',
    lead: 'Work on local files with native CAD kernels and your own coding agents.',
  },
  list: {
    kicker: 'All downloads',
    title: 'Choose your platform',
    browser: 'Use Tau in your browser instead',
    releaseNotes: 'Release notes',
  },
  reference: { title: 'Install, update and uninstall' },
  labels: {
    install: 'Install',
    update: 'Update',
    uninstall: 'Uninstall',
    verify: 'Check the download',
    beta: 'Beta',
  },
  mac: {
    name: 'Mac',
    /** Apple's wording, with no file format in the button. */
    download: 'Download for Mac with Apple silicon',
    intelPrompt: 'Intel Mac?',
    intelDmg: 'Download the Intel beta DMG',
    intelZip: 'Download the Intel beta ZIP',
    /** Once the catalog admits an Intel DMG, the line loses the word beta and its badge. */
    intelQualified: 'Download the Intel DMG',
    /** Used only when the browser reports an x86 Mac. */
    intelDetectedDownload: 'Download for Intel Mac',
    appleSiliconPrompt: 'Apple silicon?',
    help: 'Not sure which Mac you have? Choose Apple menu > About This Mac. “Chip” means Apple silicon. “Processor” means Intel.',
    installTitle: 'Install on Mac',
    steps: ['Open the downloaded DMG.', 'Drag Tau to Applications.', 'Open Tau from Applications and sign in.'],
    zipStep: 'From the Intel ZIP: double-click the ZIP, then drag Tau to Applications.',
    update: 'Tau updates itself. It asks before restarting and saves your projects first.',
    uninstall: 'Quit Tau, then drag it from Applications to the Trash. Your projects stay where you saved them.',
    unavailable: 'Couldn’t load the Mac download.',
  },
  windows: {
    name: 'Windows',
    download: 'Download for Windows',
    installTitle: 'Install on Windows',
    steps: [
      'Open the downloaded installer.',
      'Wait for it to finish. It installs for your account and never asks for an administrator password.',
      'Open Tau from the Start menu and sign in.',
    ],
    /** The installer opens Tau when it finishes. */
    stepsWhenOpened: [
      'Open the downloaded installer.',
      'Wait for it to finish. It installs for your account and never asks for an administrator password.',
      'Tau opens when the install finishes. Sign in.',
    ],
    smartScreenLabel: 'If Windows shows “Windows protected your PC”',
    smartScreen:
      'Choose More info and check that the publisher is {publisher}. Then choose Run anyway. Windows can show this for a new release until enough people have installed it.',
    /** The same note without the publisher clause, while the publisher's display name is unconfirmed. */
    smartScreenUnnamed:
      'Choose More info, then choose Run anyway. Windows can show this for a new release until enough people have installed it.',
    sandboxLabel: 'One administrator prompt, later',
    sandbox:
      'The first time you use the Terminal or run a shell command, Windows asks once for administrator approval to set up Tau’s sandbox.',
    update: 'Tau downloads updates itself. Choose Restart now to install one; Tau saves your work first.',
    uninstall:
      'Open Settings > Apps > Installed apps, find Tau and choose Uninstall. Your projects stay where you saved them.',
    signed: 'The installer is signed by {publisher}.',
    zipSteps: ['Extract the ZIP to a folder you own, such as Documents.', 'Open Tau.exe in that folder.', 'Sign in.'],
    zipUpdate:
      'This build doesn’t update itself. Download the new version here and replace the folder. Your projects stay where you saved them.',
    zipUninstall: 'Delete the folder you extracted. Your projects stay where you saved them.',
  },
  linux: {
    name: 'Linux',
    aptTitle: 'Install with APT',
    aptLink: 'Install on Linux with APT',
    copyCommands: 'Copy commands',
    appImagePrompt: 'Other distribution?',
    appImage: 'Download the AppImage',
    installTitle: 'Install on Linux',
    steps: [
      'Copy the commands and paste them into a terminal.',
      'Enter your password when asked. APT adds Tau’s signed repository and installs Tau.',
      'Open Tau from your app menu and sign in.',
    ],
    update: 'Tau updates with your system updates.',
    updateCommand: 'sudo apt update && sudo apt upgrade',
    appImageTitle: 'AppImage, for other distributions',
    /**
     * The AppImage package's own dependency is `libfuse2t64 | libfuse2` (linux-apt-package.mts); the Fedora and Arch
     * names are the AppImage project's, not yet confirmed on a clean install.
     */
    appImageNeeds:
      'x64 with glibc 2.38 or later. Needs FUSE 2: libfuse2t64 on Ubuntu 24.04 and Debian 13, fuse-libs on Fedora, fuse2 on Arch.',
    appImageUpdate: 'The AppImage updates itself. Choose Restart now to install an update.',
    arm: 'Linux on ARM isn’t available yet.',
    uninstallApt: 'Remove Tau and its repository. Your projects stay where you saved them.',
    uninstallAppImage: 'AppImage: delete the file.',
    signed: 'APT checks every package against Tau’s signing key.',
    fingerprintLabel: 'Key fingerprint',
    download: 'Download for Linux',
    /** The archive's top folder is `Tau-linux-x64` and its executable `Tau` (package-desktop.mts, `name: 'Tau'`). */
    tarSteps: ['Extract the archive to a folder you own.', 'Run Tau in the Tau-linux-x64 folder.', 'Sign in.'],
    /** Until the APT source file is published, the AppImage is the Linux download. */
    appImageSteps: [
      'Open a terminal in the folder you saved the AppImage to.',
      'Make it executable and run it with the two commands below.',
      'Sign in.',
    ],
    appImageNeedsLabel: 'Before you start',
    appImageUninstall: 'Delete the AppImage. Your projects stay where you saved them.',
  },
  unknown: {
    action: 'Choose your platform',
    meta: 'Mac · Windows · Linux',
    title: 'Tau Desktop runs on Mac, Windows and Linux',
    body: 'On a phone or tablet? Open this page on your computer, or use Tau in your browser.',
    browser: 'Use Tau in your browser',
  },
  failure: { retry: 'Try again', releases: 'All releases on GitHub' },
} as const;

/** Words that are internal to the release process and never reach the page (copy-review.md). */
export const bannedPageWords = [
  'clean-Mac',
  'clean-Windows',
  'testing pending',
  'Enroll',
  'runtime dependency',
  'APT owns updates',
  'ordinary quit',
  'configure-linux-apt.sh',
  'unattended-upgrades',
  'archive downloads',
  'mount it',
  'runtime generations',
  '.deb',
] as const;

/**
 * @param bytes - A file size from the installer catalog.
 * @returns The size as people read it in a file manager: whole megabytes.
 */
export const formatSize = (bytes: number): string =>
  bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;

export type DownloadLink = Readonly<{
  label: string;
  href: string;
  icon?: Icon;
  isBeta?: boolean;
  /** The analytics and test hook naming the download: a catalog platform, or a beta file. */
  platform?: keyof typeof desktopDownloads;
  beta?: 'macIntel';
}>;
/** A quiet second choice under a platform's main action: one line, a prompt and a link. */
export type Variant = Readonly<{ prompt: string; link: DownloadLink }>;
export type Commands = Readonly<{
  title: string;
  text: string;
  isBeta?: boolean;
}>;
/**
 * A platform's main action: a file to download, commands to paste, a jump within the page, a failure to retry, or
 * nothing yet (the catalog is switched off or still loading, so there is no Mac file to offer).
 */
export type MainAction =
  | Readonly<{ kind: 'download'; link: DownloadLink }>
  | Readonly<{ kind: 'commands'; commands: Commands }>
  | Readonly<{ kind: 'jump'; link: DownloadLink }>
  | Readonly<{ kind: 'unavailable'; message: string }>
  | Readonly<{ kind: 'none' }>;
export type Note = Readonly<{ label: string; body: string }>;
export type Digest = Readonly<{
  file: string;
  sha256: string;
  command: string;
}>;

export type PlatformView = Readonly<{
  id: PlatformId;
  name: string;
  isBeta: boolean;
  action: MainAction;
  /** One line under the action: version, system requirement, size. Empty when nothing is known. */
  meta: string;
  variants: readonly Variant[];
  help?: string;
  /** The APT setup, when the platform has one; the bottom section shows it for every visitor. */
  aptCommands?: string;
  install: Readonly<{
    title: string;
    steps: readonly string[];
    notes: readonly Note[];
  }>;
  /** Reference detail for the bottom section. */
  reference: Readonly<{
    extraInstall: readonly string[];
    /** Commands for the Install section itself (the AppImage's, while it is the Linux download). */
    installCommands?: string;
    update: readonly string[];
    updateCommand?: string;
    uninstall: readonly string[];
    uninstallCommands?: string;
    alternative?: Readonly<{
      title: string;
      body: string;
      link: DownloadLink;
      commands: string;
      update: string;
    }>;
    verify: readonly string[];
    fingerprint?: Readonly<{ label: string; value: string }>;
    digests: readonly Digest[];
  }>;
}>;

export type DownloadView = Readonly<{
  /** The visitor's platform, or undefined when the page cannot recommend one. */
  host: PlatformId | undefined;
  hero: Readonly<{
    action: MainAction;
    meta: string;
    variants: readonly Variant[];
  }>;
  /** The left cell: the visitor's steps, or what to do on a system Tau Desktop does not run on. */
  install: Readonly<{
    title: string;
    steps: readonly string[];
    notes: readonly Note[];
    body?: string;
    hasBrowserLink?: boolean;
  }>;
  platforms: readonly PlatformView[];
}>;

export type DownloadInput = Readonly<{
  host: PlatformId | undefined;
  /** From User-Agent Client Hints; undefined in Safari and Firefox. */
  architecture: 'arm' | 'x86' | undefined;
  channel: keyof typeof channels;
  /** Whether this deployment reads the installer catalog at all (`WWW_INSTALLER_CATALOG`). */
  isCatalogEnabled: boolean;
  /**
   * The admitted installer catalog (`createDesktopDownloadCatalog`), `'loading'` while it is being read, or
   * `'failed'` when it could not be loaded or admitted. Ignored when the catalog is switched off.
   */
  catalog: readonly QualifiedDesktopDownload[] | 'loading' | 'failed';
  /** Whether the channel has published the Intel beta DMG beside the Mac release. */
  hasIntelDmg: boolean;
  /** Platforms still marked Beta (`archiveDownloads[platform].beta`). */
  beta: Readonly<{ windows: boolean; linux: boolean }>;
  /** Whether the channel publishes the signed APT source file the commands fetch. */
  hasAptSources: boolean;
  /** The APT key's primary fingerprint, from the published source file's comment line (`readAptSources`). */
  aptFingerprint?: string | undefined;
}>;

const metaLine = (...parts: ReadonlyArray<string | undefined>): string =>
  parts.filter((part) => part !== undefined && part !== '').join(' · ');

const version = (route: QualifiedDesktopDownload): string => `Version ${route.version}`;

const routes = (input: DownloadInput): readonly QualifiedDesktopDownload[] =>
  input.isCatalogEnabled && typeof input.catalog !== 'string' ? input.catalog : [];

const mac = (input: DownloadInput): PlatformView => {
  const { origin } = channels[input.channel];
  const admitted = routes(input);
  const route = admitted.find((choice) => choice.platform === 'mac' && choice.primaryKind === 'macos-dmg');
  const intelRoute = admitted.find((choice) => choice.platform === 'macIntel' && choice.primaryKind === 'macos-dmg');
  const intelFile = input.hasIntelDmg ? 'Tau-macos-x64.dmg' : 'Tau-macos-x64.zip';
  const intel: Variant = {
    prompt: copy.mac.intelPrompt,
    link: intelRoute
      ? {
          label: copy.mac.intelQualified,
          href: intelRoute.href,
          platform: 'macIntel',
        }
      : {
          label: input.hasIntelDmg ? copy.mac.intelDmg : copy.mac.intelZip,
          href: `${origin}/latest/${intelFile}`,
          isBeta: true,
          beta: 'macIntel',
        },
  };
  const action: MainAction = route
    ? {
        kind: 'download',
        link: {
          label: copy.mac.download,
          href: route.href,
          icon: 'apple',
          platform: 'mac',
        },
      }
    : input.isCatalogEnabled && input.catalog !== 'loading'
      ? { kind: 'unavailable', message: copy.mac.unavailable }
      : { kind: 'none' };
  const update = input.channel === 'staging' ? stagingDesktopUpdateNote : copy.mac.update;
  return {
    id: 'mac',
    name: copy.mac.name,
    isBeta: false,
    action,
    meta: route ? metaLine(version(route), facts.macMinimum, formatSize(route.size)) : '',
    variants: [intel],
    help: copy.mac.help,
    install: {
      title: copy.mac.installTitle,
      steps: copy.mac.steps,
      notes: [{ label: copy.labels.update, body: update }],
    },
    reference: {
      extraInstall: input.hasIntelDmg || intelRoute ? [] : [copy.mac.zipStep],
      update: [update],
      uninstall: [copy.mac.uninstall],
      verify: [],
      digests: [
        ...(route
          ? [
              {
                file: 'Tau-macos-arm64.dmg',
                sha256: route.sha256,
                command: 'shasum -a 256 ~/Downloads/Tau-macos-arm64.dmg',
              },
            ]
          : []),
        ...(intelRoute
          ? [
              {
                file: 'Tau-macos-x64.dmg',
                sha256: intelRoute.sha256,
                command: 'shasum -a 256 ~/Downloads/Tau-macos-x64.dmg',
              },
            ]
          : []),
      ],
    },
  };
};

const withPublisher = (text: string, publisher: string): string => text.replace('{publisher}', publisher);

const windows = (input: DownloadInput): PlatformView => {
  const { origin } = channels[input.channel];
  const route = routes(input).find((choice) => choice.platform === 'windows');
  if (!route) {
    return {
      id: 'windows',
      name: copy.windows.name,
      isBeta: input.beta.windows,
      action: {
        kind: 'download',
        link: {
          label: copy.windows.download,
          href: `${origin}/latest/Tau-win32-x64.zip`,
          icon: 'windows',
          isBeta: input.beta.windows,
          platform: 'windows',
        },
      },
      meta: metaLine(facts.windowsMinimum, 'ZIP'),
      variants: [],
      install: {
        title: copy.windows.installTitle,
        steps: copy.windows.zipSteps,
        notes: [{ label: copy.labels.update, body: copy.windows.zipUpdate }],
      },
      reference: {
        extraInstall: [],
        update: [copy.windows.zipUpdate],
        uninstall: [copy.windows.zipUninstall],
        verify: [],
        digests: [],
      },
    };
  }
  const publisher = facts.windowsPublisher;
  return {
    id: 'windows',
    name: copy.windows.name,
    isBeta: input.beta.windows,
    action: {
      kind: 'download',
      link: {
        label: copy.windows.download,
        href: route.href,
        icon: 'windows',
        isBeta: input.beta.windows,
        platform: 'windows',
      },
    },
    meta: metaLine(version(route), facts.windowsMinimum, formatSize(route.size)),
    variants: [],
    install: {
      title: copy.windows.installTitle,
      steps: pageDecisions.isWindowsOpenedByInstaller ? copy.windows.stepsWhenOpened : copy.windows.steps,
      notes: [
        {
          label: copy.windows.smartScreenLabel,
          body: publisher ? withPublisher(copy.windows.smartScreen, publisher) : copy.windows.smartScreenUnnamed,
        },
        { label: copy.windows.sandboxLabel, body: copy.windows.sandbox },
        { label: copy.labels.update, body: copy.windows.update },
      ],
    },
    reference: {
      extraInstall: [],
      update: [copy.windows.update],
      uninstall: [copy.windows.uninstall],
      verify: publisher ? [withPublisher(copy.windows.signed, publisher)] : [],
      digests: [
        {
          file: 'Tau-win32-x64.exe',
          sha256: route.sha256,
          command: String.raw`Get-FileHash .\Tau-win32-x64.exe`,
        },
      ],
    },
  };
};

/**
 * The APT setup as people paste it: one signed `.sources` file (deb822, with the public key embedded in `Signed-By`),
 * then install. `wget` ships with Ubuntu Desktop and Debian; `curl` does not. The file is downloaded to `/tmp` first and
 * installed only when the download succeeds, so a failed rerun never empties a working source; each line runs only
 * after the one before it succeeds. The page prints it only once the channel publishes that file
 * (`DownloadInput.hasAptSources`).
 * @param channel - The channel whose repository and package to name.
 * @returns The commands, three lines joined by `&&`.
 */
export const aptCommands = (channel: keyof typeof channels): string => {
  const names = channels[channel];
  return [
    `wget -qO /tmp/${names.sources} ${names.origin}/apt/${names.sources} &&`,
    `  sudo install -m 644 /tmp/${names.sources} /etc/apt/sources.list.d/ &&`,
    `  sudo apt update && sudo apt install ${names.package}`,
  ].join('\n');
};

const appImageCommands = 'chmod +x Tau-linux-x64.AppImage\n./Tau-linux-x64.AppImage';

const linux = (input: DownloadInput): PlatformView => {
  const names = channels[input.channel];
  const admitted = routes(input);
  const apt = admitted.find((choice) => choice.platform === 'linux');
  const appImage = admitted.find((choice) => choice.platform === 'linuxPortable');
  if (!appImage) {
    return {
      id: 'linux',
      name: copy.linux.name,
      isBeta: input.beta.linux,
      action: {
        kind: 'download',
        link: {
          label: copy.linux.download,
          href: `${names.origin}/latest/Tau-linux-x64.tar.gz`,
          icon: 'linux',
          isBeta: input.beta.linux,
          platform: 'linux',
        },
      },
      meta: metaLine('x64', 'tar.gz'),
      variants: [],
      install: {
        title: copy.linux.installTitle,
        steps: copy.linux.tarSteps,
        notes: [],
      },
      reference: {
        extraInstall: [],
        update: [],
        uninstall: [],
        verify: [],
        digests: [],
      },
    };
  }
  const digests = [
    {
      file: 'Tau-linux-x64.AppImage',
      sha256: appImage.sha256,
      command: 'sha256sum Tau-linux-x64.AppImage',
    },
  ];
  if (!apt || !input.hasAptSources) {
    // Until the APT source file is published, the AppImage is the one Linux install that works from this page: no
    // command is printed that would fail.
    return {
      id: 'linux',
      name: copy.linux.name,
      isBeta: input.beta.linux,
      action: {
        kind: 'download',
        link: {
          label: copy.linux.download,
          href: appImage.href,
          icon: 'linux',
          isBeta: input.beta.linux,
          platform: 'linux',
        },
      },
      meta: metaLine(version(appImage), 'x64', 'AppImage', formatSize(appImage.size)),
      variants: [],
      install: {
        title: copy.linux.installTitle,
        steps: copy.linux.appImageSteps,
        notes: [
          {
            label: copy.linux.appImageNeedsLabel,
            body: copy.linux.appImageNeeds,
          },
          { label: copy.labels.update, body: copy.linux.appImageUpdate },
        ],
      },
      reference: {
        extraInstall: [copy.linux.arm],
        installCommands: appImageCommands,
        update: [copy.linux.appImageUpdate],
        uninstall: [copy.linux.appImageUninstall],
        verify: [],
        digests,
      },
    };
  }
  const appImageLink: DownloadLink = {
    label: copy.linux.appImage,
    href: appImage.href,
  };
  return {
    id: 'linux',
    name: copy.linux.name,
    isBeta: input.beta.linux,
    action:
      input.host === 'linux'
        ? {
            kind: 'commands',
            commands: {
              title: copy.linux.aptTitle,
              text: aptCommands(input.channel),
              isBeta: input.beta.linux,
            },
          }
        : {
            kind: 'jump',
            link: {
              label: copy.linux.aptLink,
              href: '#linux',
              icon: 'linux',
              isBeta: input.beta.linux,
            },
          },
    meta: metaLine(version(apt), facts.linuxAptSystems),
    variants: [{ prompt: copy.linux.appImagePrompt, link: appImageLink }],
    aptCommands: aptCommands(input.channel),
    install: {
      title: copy.linux.installTitle,
      steps: copy.linux.steps,
      notes: [{ label: copy.labels.update, body: copy.linux.update }],
    },
    reference: {
      extraInstall: [copy.linux.arm],
      update: [copy.linux.update],
      updateCommand: copy.linux.updateCommand,
      uninstall: [copy.linux.uninstallApt, copy.linux.uninstallAppImage],
      uninstallCommands: `sudo apt remove ${names.package} && sudo apt autoremove\nsudo rm /etc/apt/sources.list.d/${names.sources}`,
      alternative: {
        title: copy.linux.appImageTitle,
        body: copy.linux.appImageNeeds,
        link: {
          ...appImageLink,
          label: `${copy.linux.appImage} (${formatSize(appImage.size)})`,
        },
        commands: appImageCommands,
        update: copy.linux.appImageUpdate,
      },
      verify: [copy.linux.signed],
      ...(input.aptFingerprint
        ? {
            fingerprint: {
              label: copy.linux.fingerprintLabel,
              value: input.aptFingerprint,
            },
          }
        : {}),
      digests,
    },
  };
};

const unknownHero = {
  kind: 'jump',
  link: { label: copy.unknown.action, href: '#downloads' },
} as const;

/**
 * Everything the page renders for one visitor and one channel state.
 * @param input - Who is visiting and what the channel offers.
 * @returns The hero, the visitor's install steps and every platform's entry.
 */
export const downloadView = (input: DownloadInput): DownloadView => {
  const platforms = [mac(input), windows(input), linux(input)] as const;
  const own = platforms.find((platform) => platform.id === input.host);
  if (!own) {
    return {
      host: undefined,
      hero: { action: unknownHero, meta: copy.unknown.meta, variants: [] },
      install: {
        title: copy.unknown.title,
        steps: [],
        notes: [],
        body: copy.unknown.body,
        hasBrowserLink: true,
      },
      platforms,
    };
  }
  if (own.action.kind === 'none') {
    // A Mac while the catalog is switched off: no Mac file to offer, so the hero points at the list, where the Intel
    // line still is, and the left cell gives no steps for a file the page does not link.
    return {
      host: own.id,
      hero: {
        action: unknownHero,
        meta: copy.unknown.meta,
        variants: own.variants,
      },
      install: {
        title: copy.unknown.title,
        steps: [],
        notes: [],
        hasBrowserLink: true,
      },
      platforms,
    };
  }
  // A Mac whose browser reports an x86 CPU cannot open the Apple silicon build, so the Intel DMG leads.
  const intel = own.variants[0];
  if (
    pageDecisions.isIntelFirstWhenDetected &&
    own.id === 'mac' &&
    input.architecture === 'x86' &&
    intel?.link.href.endsWith('.dmg') === true
  ) {
    // The Intel line's own route when the catalog qualifies one; the beta DMG has no version or size the page knows.
    const intelRoute = routes(input).find(
      (choice) => choice.platform === 'macIntel' && choice.primaryKind === 'macos-dmg',
    );
    return {
      host: own.id,
      hero: {
        action: {
          kind: 'download',
          link: {
            ...intel.link,
            label: copy.mac.intelDetectedDownload,
            icon: 'apple',
          },
        },
        meta: metaLine(
          intelRoute ? version(intelRoute) : undefined,
          facts.macMinimum,
          intelRoute ? formatSize(intelRoute.size) : undefined,
        ),
        variants:
          own.action.kind === 'download'
            ? [{ prompt: copy.mac.appleSiliconPrompt, link: { ...own.action.link, icon: undefined } }]
            : [],
      },
      install: own.install,
      platforms,
    };
  }
  return {
    host: own.id,
    hero: { action: own.action, meta: own.meta, variants: own.variants },
    install: own.install,
    platforms,
  };
};
