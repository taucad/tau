/**
 * The launcher-protocol promotion gate (Windows sandbox target state, invariant I7, row C03).
 *
 * One Windows sandbox component serves every Tau app on a machine. A component serves launcher protocols from its
 * `oldestSupportedLauncher` up to its own protocol. Promoting a candidate can install its component on a machine
 * where someone still runs the build a route serves. If that component's `oldestSupportedLauncher` is above the
 * served build's launcher protocol, the component refuses the served build. So the gate refuses the candidate when
 * its component's `oldestSupportedLauncher` is above the launcher protocol of the Windows build that any route
 * (staging or production) serves at that moment.
 *
 * Both numbers come from packaged metadata: `resources/windows-sandbox/win32-x64/manifest.json` inside each build's
 * Windows ZIP. The top-level `launcherProtocol` is the launcher's protocol. `component.oldestSupportedLauncher` is the
 * oldest launcher the component serves (`libs/sandbox/scripts/build-windows-sandbox.mts`; the same values are mirrored
 * as `windowsSandbox` in `windows-assembly.json`). The candidate's ZIP is read from the fetched candidate. A served
 * build's ZIP is read from the channel's public origin with HTTP range requests, so only its central directory and
 * the one manifest entry are transferred.
 *
 * Rules:
 * - A served build without `launcherProtocol` (every build before the launcher protocol, "v1") counts as launcher
 *   protocol 0. Every component's `oldestSupportedLauncher` is 1 or more, so a route serving a v1 Windows build
 *   refuses every candidate that ships a component. The gate fails closed, and the operator must decide how to replace
 *   that served build.
 * - A candidate without a component (no manifest, or a manifest without `component`) sets no lower bound. C03 has
 *   nothing to check.
 * - A channel whose catalog does not exist (404), or whose catalog advertises no Windows route, serves no Windows
 *   build.
 * - Anything else that cannot be read refuses the promotion: an unreachable catalog, a served route without a ZIP, an
 *   unreadable ZIP, or a malformed manifest.
 */
import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';

/** Where the sandbox metadata sits in a packaged Windows app, relative to the app directory. */
export const windowsSandboxManifestPath = 'resources/windows-sandbox/win32-x64/manifest.json';

const protocolNumber = z.number().int().nonnegative();

/** The fields of the sandbox manifest the gate reads. Other fields, and every field of a v1 manifest, are allowed. */
const sandboxManifestSchema = z.looseObject({
  launcherProtocol: protocolNumber.optional(),
  component: z
    .looseObject({
      componentVersion: protocolNumber.positive(),
      protocol: protocolNumber.positive(),
      oldestSupportedLauncher: protocolNumber.positive(),
    })
    .optional(),
});

/** What one build's packaged sandbox says of its launcher and component. */
export type WindowsSandboxProtocols = Readonly<{
  /** The launcher protocol. 0 for a build that names none (v1, before the launcher protocol). */
  launcherProtocol: number;
  /** `undefined` when the build ships no separately versioned component. */
  component: Readonly<{ componentVersion: number; protocol: number; oldestSupportedLauncher: number }> | undefined;
}>;

/**
 * Read a build's protocols from its sandbox manifest text, or from its absence (`undefined`).
 *
 * @param text - The manifest's text, or `undefined` when the build carries none.
 * @returns The protocols.
 * @throws {Error} When the manifest is not JSON or a protocol field is malformed.
 */
export const windowsSandboxProtocolsOf = (text: string | undefined): WindowsSandboxProtocols => {
  if (text === undefined) {
    return { launcherProtocol: 0, component: undefined };
  }
  const manifest = sandboxManifestSchema.parse(JSON.parse(text));
  return {
    launcherProtocol: manifest.launcherProtocol ?? 0,
    component:
      manifest.component === undefined
        ? undefined
        : {
            componentVersion: manifest.component.componentVersion,
            protocol: manifest.component.protocol,
            oldestSupportedLauncher: manifest.component.oldestSupportedLauncher,
          },
  };
};

/** A Windows build that a promoted route serves now. */
export type ServedWindowsBuild = Readonly<{
  channel: 'staging' | 'production';
  tag: string;
  launcherProtocol: number;
}>;

/**
 * C03: the reasons a candidate must not be promoted while these builds are served.
 *
 * @param candidate - The candidate's tag and protocols.
 * @param served - Every Windows build a route serves now, on every channel.
 * @returns One reason per served build the candidate's component would refuse; empty when the promotion may go ahead.
 */
export const windowsSandboxProtocolRefusals = (
  candidate: Readonly<{ tag: string; protocols: WindowsSandboxProtocols }>,
  served: readonly ServedWindowsBuild[],
): string[] => {
  const { component } = candidate.protocols;
  if (component === undefined) {
    return [];
  }
  return served
    .filter((build) => component.oldestSupportedLauncher > build.launcherProtocol)
    .map(
      (build) =>
        `${candidate.tag} ships Windows sandbox component ${String(component.componentVersion)}, which serves launcher protocols ` +
        `${String(component.oldestSupportedLauncher)} to ${String(component.protocol)}; ${build.channel} serves ${build.tag}, ` +
        `whose launcher speaks protocol ${String(build.launcherProtocol)}` +
        (build.launcherProtocol === 0 ? ' (it names none: a build from before the launcher protocol)' : ''),
    );
};

/** Read `length` bytes at `start` of one ZIP. */
export type ZipRangeReader = (start: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;

const maxCentralDirectoryBytes = 64 * 1024 * 1024;
const maxManifestBytes = 1024 * 1024;
/* The end-of-central-directory record (22 bytes), the longest comment and the ZIP64 locator before it (20 bytes). */
const maxTailBytes = 22 + 0xff_ff + 20;

const view = (bytes: Uint8Array<ArrayBuffer>): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const readExactly = async (read: ZipRangeReader, start: number, length: number): Promise<Uint8Array<ArrayBuffer>> => {
  const bytes = await read(start, length);
  if (bytes.byteLength !== length) {
    throw new Error(`The ZIP read at ${String(start)} returned ${String(bytes.byteLength)} of ${String(length)} bytes`);
  }
  return bytes;
};

const uint64 = (data: DataView, offset: number): number => {
  const value = data.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('The ZIP has an offset beyond the safe integer range');
  }
  return Number(value);
};

/** Where the central directory is, from the end-of-central-directory record (and its ZIP64 form). */
const centralDirectoryOf = async (
  read: ZipRangeReader,
  size: number,
): Promise<Readonly<{ offset: number; bytes: number; entries: number }>> => {
  const tailStart = Math.max(0, size - maxTailBytes);
  const tail = await readExactly(read, tailStart, size - tailStart);
  const data = view(tail);
  let end = -1;
  for (let index = tail.byteLength - 22; index >= 0; index -= 1) {
    if (
      data.getUint32(index, true) === 0x06_05_4b_50 &&
      index + 22 + data.getUint16(index + 20, true) === tail.byteLength
    ) {
      end = index;
      break;
    }
  }
  if (end < 0) {
    throw new Error('The ZIP has no end-of-central-directory record');
  }
  let entries = data.getUint16(end + 10, true);
  let bytes = data.getUint32(end + 12, true);
  let offset = data.getUint32(end + 16, true);
  if (entries === 0xff_ff || bytes === 0xff_ff_ff_ff || offset === 0xff_ff_ff_ff) {
    if (end < 20 || data.getUint32(end - 20, true) !== 0x07_06_4b_50) {
      throw new Error('The ZIP64 end-of-central-directory locator is missing');
    }
    const record = view(await readExactly(read, uint64(data, end - 20 + 8), 56));
    if (record.getUint32(0, true) !== 0x06_06_4b_50) {
      throw new Error('The ZIP64 end-of-central-directory record is missing');
    }
    entries = uint64(record, 32);
    bytes = uint64(record, 40);
    offset = uint64(record, 48);
  }
  if (bytes > maxCentralDirectoryBytes || offset + bytes > size) {
    throw new Error('The ZIP central directory is out of bounds');
  }
  return { offset, bytes, entries };
};

type ZipEntryLocation = { flags: number; method: number; compressed: number; uncompressed: number; local: number };

/** Apply the ZIP64 extra field (0x0001): it holds, in order, each of the three sizes and offsets that reads 0xFFFFFFFF. */
const withZip64 = (
  data: DataView,
  extras: Readonly<{ start: number; end: number }>,
  entry: ZipEntryLocation,
): ZipEntryLocation => {
  const located = { ...entry };
  for (let extra = extras.start; extra + 4 <= extras.end; extra += 4 + data.getUint16(extra + 2, true)) {
    if (data.getUint16(extra, true) !== 0x00_01) {
      continue;
    }
    let field = extra + 4;
    for (const key of ['uncompressed', 'compressed', 'local'] as const) {
      if (located[key] === 0xff_ff_ff_ff) {
        located[key] = uint64(data, field);
        field += 8;
      }
    }
  }
  return located;
};

/** Every central-directory entry whose path is `suffix` or ends with `/<suffix>`. */
const matchingEntries = (central: Uint8Array<ArrayBuffer>, entries: number, suffix: string): ZipEntryLocation[] => {
  const data = view(central);
  const decoder = new TextDecoder();
  const found: ZipEntryLocation[] = [];
  let cursor = 0;
  for (let entry = 0; entry < entries; entry += 1) {
    if (cursor + 46 > central.byteLength || data.getUint32(cursor, true) !== 0x02_01_4b_50) {
      throw new Error('The ZIP central directory is malformed');
    }
    const nameLength = data.getUint16(cursor + 28, true);
    const extraLength = data.getUint16(cursor + 30, true);
    const name = decoder.decode(central.subarray(cursor + 46, cursor + 46 + nameLength)).replaceAll('\\', '/');
    if (name === suffix || name.endsWith(`/${suffix}`)) {
      const extra = cursor + 46 + nameLength;
      found.push(
        withZip64(
          data,
          { start: extra, end: extra + extraLength },
          {
            flags: data.getUint16(cursor + 8, true),
            method: data.getUint16(cursor + 10, true),
            compressed: data.getUint32(cursor + 20, true),
            uncompressed: data.getUint32(cursor + 24, true),
            local: data.getUint32(cursor + 42, true),
          },
        ),
      );
    }
    cursor += 46 + nameLength + extraLength + data.getUint16(cursor + 32, true);
  }
  return found;
};

/**
 * Read the one entry whose path is `suffix` or ends with `/<suffix>`, without reading the rest of the archive.
 *
 * @param read - Reads a byte range of the ZIP.
 * @param size - The ZIP's size in bytes.
 * @param suffix - The entry path, relative to the archive root or to one directory inside it.
 * @returns The entry's bytes, or `undefined` when the ZIP has no such entry.
 * @throws {Error} When the ZIP is malformed, the entry is encrypted, too large or uses another compression, or more
 *   than one entry matches.
 */
export const readZipEntry = async (
  read: ZipRangeReader,
  size: number,
  suffix: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const directory = await centralDirectoryOf(read, size);
  const found = matchingEntries(await readExactly(read, directory.offset, directory.bytes), directory.entries, suffix);
  if (found.length > 1) {
    throw new Error(`The ZIP carries more than one ${suffix}`);
  }
  const [entry] = found;
  if (entry === undefined) {
    return undefined;
  }
  if (entry.flags % 2 === 1) {
    throw new Error(`${suffix} is encrypted in the ZIP`);
  }
  if (entry.uncompressed > maxManifestBytes || entry.compressed > maxManifestBytes) {
    throw new Error(`${suffix} is larger than ${String(maxManifestBytes)} bytes`);
  }
  const header = view(await readExactly(read, entry.local, 30));
  if (header.getUint32(0, true) !== 0x04_03_4b_50) {
    throw new Error(`The ZIP has no local header for ${suffix}`);
  }
  const start = entry.local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + entry.compressed > size) {
    throw new Error(`${suffix} runs past the end of the ZIP`);
  }
  const stored = await readExactly(read, start, entry.compressed);
  let bytes: Uint8Array<ArrayBuffer>;
  if (entry.method === 0) {
    bytes = stored;
  } else if (entry.method === 8) {
    bytes = new Uint8Array(inflateRawSync(stored, { maxOutputLength: maxManifestBytes }));
  } else {
    throw new Error(`${suffix} uses ZIP compression method ${String(entry.method)}`);
  }
  if (bytes.byteLength !== entry.uncompressed) {
    throw new Error(`${suffix} inflates to ${String(bytes.byteLength)} bytes, not ${String(entry.uncompressed)}`);
  }
  return bytes;
};

/**
 * Read a build's sandbox protocols from its Windows ZIP.
 *
 * @param read - Reads a byte range of the ZIP.
 * @param size - The ZIP's size in bytes.
 * @returns The protocols; a ZIP without the manifest is a build from before the launcher protocol.
 */
export const windowsSandboxProtocolsOfZip = async (
  read: ZipRangeReader,
  size: number,
): Promise<WindowsSandboxProtocols> => {
  const bytes = await readZipEntry(read, size, windowsSandboxManifestPath);
  return windowsSandboxProtocolsOf(bytes === undefined ? undefined : new TextDecoder().decode(bytes));
};

/** A local ZIP's range reader and size. */
export const localZipReader = async (
  path: string,
): Promise<Readonly<{ read: ZipRangeReader; size: number; close: () => Promise<void> }>> => {
  const handle = await open(path, 'r');
  const { size } = await handle.stat();
  return {
    size,
    read: async (start, length) => {
      const buffer = new Uint8Array(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      return buffer.subarray(0, bytesRead);
    },
    close: async () => handle.close(),
  };
};

const zipArtifact = z.object({ kind: z.string(), name: z.string().min(1), size: z.number().int().positive() });
const catalogRoutes = z.object({
  tag: z.string().min(1),
  routes: z.array(z.object({ route: z.string(), artifacts: z.array(zipArtifact) })),
});
const catalogSchema = z.union([
  catalogRoutes.extend({ schemaVersion: z.literal(1) }).transform((catalog) => [catalog]),
  z
    .object({ schemaVersion: z.literal(2), platforms: z.array(z.object({ catalog: catalogRoutes })) })
    .transform((catalog) => catalog.platforms.map((platform) => platform.catalog)),
]);

/**
 * The Windows builds a published installer catalog (`latest/installers.json`) serves: each `windows-nsis` route,
 * with the Windows ZIP its catalog lists.
 *
 * @throws {Error} When the catalog is malformed or a Windows route lists no ZIP.
 */
export const servedWindowsZips = (document: unknown): Array<Readonly<{ tag: string; name: string; size: number }>> =>
  catalogSchema.parse(document).flatMap((catalog) =>
    catalog.routes
      .filter((route) => route.route === 'windows-nsis')
      .map((route) => {
        const zip = route.artifacts.find((artifact) => artifact.kind === 'windows-zip');
        if (zip === undefined) {
          throw new Error(`The served Windows route of ${catalog.tag} lists no Windows ZIP to read its sandbox from`);
        }
        return { tag: catalog.tag, name: zip.name, size: zip.size };
      }),
  );

export const desktopDownloadOrigins = {
  staging: 'https://downloads.taucad.dev',
  production: 'https://downloads.tau.new',
} as const;

const maxCatalogBytes = 1024 * 1024;

/** `fetch`, injectable for tests. */
export type GateFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A public object's range reader that checks the object is exactly `size` bytes. */
const remoteZipReader =
  (fetchUrl: GateFetch, url: string, size: number): ZipRangeReader =>
  async (start, length) => {
    const response = await fetchUrl(url, {
      redirect: 'error',
      cache: 'no-store',
      headers: { range: `bytes=${String(start)}-${String(start + length - 1)}` },
      signal: AbortSignal.timeout(60_000),
    });
    const total = /\/(\d+)$/u.exec(response.headers.get('content-range') ?? '')?.[1];
    if (response.status !== 206 || total !== String(size)) {
      throw new Error(
        `${url} did not answer the range request for its ${String(size)} bytes (HTTP ${String(response.status)})`,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  };

/**
 * Every Windows build a route serves now, on both channels, with its launcher protocol.
 *
 * @param fetchUrl - `fetch`, injectable for tests.
 * @param origins - The channels' download origins.
 * @throws {Error} When a channel's catalog or a served build's sandbox metadata cannot be read.
 */
export const readServedWindowsBuilds = async (
  fetchUrl: GateFetch = fetch,
  origins: Readonly<Record<'staging' | 'production', string>> = desktopDownloadOrigins,
): Promise<ServedWindowsBuild[]> => {
  const served: ServedWindowsBuild[] = [];
  for (const channel of ['staging', 'production'] as const) {
    const url = `${origins[channel]}/latest/installers.json`;
    // oxlint-disable-next-line no-await-in-loop -- Two channels, read in a fixed order.
    const response = await fetchUrl(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) {
      continue;
    }
    if (!response.ok) {
      throw new Error(`${url} answered HTTP ${String(response.status)}; the served Windows builds cannot be read`);
    }
    // oxlint-disable-next-line no-await-in-loop -- Two channels, read in a fixed order.
    const text = await response.text();
    if (text.length > maxCatalogBytes) {
      throw new Error(`${url} exceeds ${String(maxCatalogBytes)} bytes`);
    }
    for (const zip of servedWindowsZips(JSON.parse(text))) {
      const zipUrl = `${origins[channel]}/releases/${encodeURIComponent(zip.tag)}/${encodeURIComponent(zip.name)}`;
      // oxlint-disable-next-line no-await-in-loop -- At most one Windows build per channel.
      const protocols = await windowsSandboxProtocolsOfZip(remoteZipReader(fetchUrl, zipUrl, zip.size), zip.size);
      served.push({ channel, tag: zip.tag, launcherProtocol: protocols.launcherProtocol });
    }
  }
  return served;
};

/**
 * C03 before a promotion: refuse the candidate when its Windows sandbox component would refuse a build a route serves.
 *
 * @param options - The candidate's tag and its Windows ZIP on disk (`undefined` when the candidate has none), and the
 *   served builds' reader.
 * @returns What was compared, for the job log.
 * @throws {Error} Naming every served build the candidate's component would refuse, or what could not be read.
 */
export const requireWindowsSandboxProtocolGate = async (options: {
  tag: string;
  zipPath: string | undefined;
  readServed?: () => Promise<ServedWindowsBuild[]>;
}): Promise<string> => {
  if (options.zipPath === undefined) {
    return `C03: ${options.tag} carries no Windows build; nothing to check.`;
  }
  const zip = await localZipReader(options.zipPath);
  let protocols: WindowsSandboxProtocols;
  try {
    protocols = await windowsSandboxProtocolsOfZip(zip.read, zip.size);
  } finally {
    await zip.close();
  }
  if (protocols.component === undefined) {
    return `C03: ${options.tag} ships no Windows sandbox component; nothing to check.`;
  }
  const served = await (options.readServed ?? readServedWindowsBuilds)();
  const refusals = windowsSandboxProtocolRefusals({ tag: options.tag, protocols }, served);
  if (refusals.length > 0) {
    throw new Error(`C03 refuses the promotion: ${refusals.join('; ')}.`);
  }
  return (
    `C03: ${options.tag}'s component serves launcher protocols ${String(protocols.component.oldestSupportedLauncher)} to ` +
    `${String(protocols.component.protocol)}; served Windows builds: ` +
    (served.length === 0
      ? 'none'
      : served
          .map((build) => `${build.channel} ${build.tag} (protocol ${String(build.launcherProtocol)})`)
          .join(', ')) +
    '.'
  );
};
