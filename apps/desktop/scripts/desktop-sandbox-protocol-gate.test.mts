#!/usr/bin/env node
/** C03 (Windows sandbox target state, I7): the launcher-protocol promotion gate, off any network. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
/* oxlint-disable no-restricted-imports -- The gate is an operational script module beside this test. */
import {
  readServedWindowsBuilds,
  readZipEntry,
  requireWindowsSandboxProtocolGate,
  servedWindowsZips,
  windowsSandboxManifestPath,
  windowsSandboxProtocolRefusals,
  windowsSandboxProtocolsOf,
  windowsSandboxProtocolsOfZip,
} from './desktop-sandbox-protocol-gate.mjs';
import type { GateFetch, ServedWindowsBuild } from './desktop-sandbox-protocol-gate.mjs';
/* oxlint-enable no-restricted-imports */

/* What a v1 build's `build-windows-sandbox.mts` staged: no launcher protocol, no component. */
const v1Manifest = JSON.stringify({ name: 'tau-windows-sandbox', version: '0.1.0', sha256: 'a'.repeat(64), bytes: 1 });
/* What W1's build stages: the launcher's protocol and the component's range. */
const componentManifest = (launcherProtocol: number, oldestSupportedLauncher: number, protocol = 3): string =>
  JSON.stringify({
    name: 'tau-windows-sandbox',
    sha256: 'b'.repeat(64),
    launcherProtocol,
    component: {
      file: 'tau-sandbox-component.exe',
      componentVersion: 4,
      protocol,
      oldestSupportedLauncher,
      sha256: 'c'.repeat(64),
      bytes: 2,
      sourceDigest: `sha256:${'d'.repeat(64)}`,
    },
  });

/** A Windows ZIP laid out as the packaged app (`Tau-win32-x64/...`), optionally carrying a sandbox manifest. */
const windowsZip = (manifest: string | undefined, level: 0 | 9 = 9): Uint8Array<ArrayBuffer> => {
  const files: Record<string, Uint8Array<ArrayBuffer>> = {
    'Tau-win32-x64/Tau.exe': strToU8('MZ'.repeat(4096)),
    'Tau-win32-x64/resources/app.asar': strToU8('asar'.repeat(4096)),
  };
  if (manifest !== undefined) {
    files[`Tau-win32-x64/${windowsSandboxManifestPath}`] = strToU8(manifest);
  }
  return new Uint8Array(zipSync(files, { level }));
};

const reader = (bytes: Uint8Array<ArrayBuffer>) => async (start: number, length: number) =>
  bytes.slice(start, start + length);

const protocols = (): void => {
  assert.deepEqual(windowsSandboxProtocolsOf(undefined), { launcherProtocol: 0, component: undefined });
  assert.deepEqual(windowsSandboxProtocolsOf(v1Manifest), { launcherProtocol: 0, component: undefined });
  assert.deepEqual(windowsSandboxProtocolsOf(componentManifest(2, 1)), {
    launcherProtocol: 2,
    component: { componentVersion: 4, protocol: 3, oldestSupportedLauncher: 1 },
  });
  assert.throws(() => windowsSandboxProtocolsOf(JSON.stringify({ launcherProtocol: '1' })));
  assert.throws(() =>
    windowsSandboxProtocolsOf(JSON.stringify({ launcherProtocol: 1, component: { oldestSupportedLauncher: 0 } })),
  );
  console.log('PASS the sandbox manifest yields launcher protocol 0 and no component for a v1 build');
};

const zipEntries = async (): Promise<void> => {
  for (const level of [0, 9] as const) {
    const bytes = windowsZip(componentManifest(2, 1), level);
    // oxlint-disable-next-line no-await-in-loop -- Two compression levels, in order.
    const entry = await readZipEntry(reader(bytes), bytes.byteLength, windowsSandboxManifestPath);
    assert.equal(new TextDecoder().decode(entry), componentManifest(2, 1));
  }
  const without = windowsZip(undefined);
  assert.equal(await readZipEntry(reader(without), without.byteLength, windowsSandboxManifestPath), undefined);
  assert.deepEqual(await windowsSandboxProtocolsOfZip(reader(without), without.byteLength), {
    launcherProtocol: 0,
    component: undefined,
  });
  const twice = new Uint8Array(
    zipSync({
      [`a/${windowsSandboxManifestPath}`]: strToU8(v1Manifest),
      [`b/${windowsSandboxManifestPath}`]: strToU8(v1Manifest),
    }),
  );
  await assert.rejects(readZipEntry(reader(twice), twice.byteLength, windowsSandboxManifestPath), /more than one/u);
  const truncated = windowsZip(v1Manifest).slice(0, 100);
  await assert.rejects(
    readZipEntry(reader(truncated), truncated.byteLength, windowsSandboxManifestPath),
    /no end-of-central-directory/u,
  );
  console.log('PASS the gate reads one manifest entry from a stored or deflated Windows ZIP by range');
};

const refusals = (): void => {
  const served = (channel: 'staging' | 'production', launcherProtocol: number): ServedWindowsBuild => ({
    channel,
    tag: channel === 'staging' ? 'desktop-staging@0.7.0-staging.2200' : 'desktop@0.7.0',
    launcherProtocol,
  });
  const candidate = (manifest: string | undefined) => ({
    tag: 'desktop-staging@0.7.0-staging.2300',
    protocols: windowsSandboxProtocolsOf(manifest),
  });
  // Inside the range on both channels.
  assert.deepEqual(
    windowsSandboxProtocolRefusals(candidate(componentManifest(2, 1)), [served('staging', 1), served('production', 2)]),
    [],
  );
  // The component dropped a launcher protocol production still serves.
  const [refusal, ...others] = windowsSandboxProtocolRefusals(candidate(componentManifest(3, 2)), [
    served('staging', 2),
    served('production', 1),
  ]);
  assert.equal(others.length, 0);
  assert.match(refusal ?? '', /production serves desktop@0\.7\.0, whose launcher speaks protocol 1$/u);
  // A served v1 build counts as protocol 0, below every component's range.
  assert.match(
    windowsSandboxProtocolRefusals(candidate(componentManifest(1, 1)), [served('staging', 0)])[0] ?? '',
    /protocol 0 \(it names none/u,
  );
  // A candidate without a component sets no bound.
  assert.deepEqual(windowsSandboxProtocolRefusals(candidate(v1Manifest), [served('staging', 0)]), []);
  assert.deepEqual(windowsSandboxProtocolRefusals(candidate(undefined), [served('staging', 0)]), []);
  console.log('PASS C03 refuses a component whose oldest supported launcher is above a served launcher protocol');
};

/** Both public origins, with range reads, from in-memory objects. */
const origins = { staging: 'https://staging.invalid', production: 'https://production.invalid' } as const;
const fakeFetch =
  (objects: Record<string, Uint8Array<ArrayBuffer> | number>, requests: string[] = []): GateFetch =>
  async (url, init) => {
    requests.push(url);
    const object = objects[url];
    if (object === undefined) {
      return new Response('missing', { status: 404 });
    }
    if (typeof object === 'number') {
      return new Response('error', { status: object });
    }
    const range = /^bytes=(\d+)-(\d+)$/u.exec(new Headers(init.headers).get('range') ?? '');
    if (range === null) {
      return new Response(object, { status: 200 });
    }
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), object.byteLength - 1);
    return new Response(object.slice(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${String(start)}-${String(end)}/${String(object.byteLength)}` },
    });
  };

const catalog = (tag: string, zip: Uint8Array<ArrayBuffer>, schemaVersion: 1 | 2): Uint8Array<ArrayBuffer> => {
  const windows = {
    schemaVersion: 1,
    tag,
    routes: [
      {
        route: 'windows-nsis',
        target: 'win32-x64',
        artifacts: [
          { kind: 'windows-nsis', name: 'Tau-win32-x64.exe', sha256: 'e'.repeat(64), size: 10 },
          { kind: 'windows-zip', name: 'Tau-win32-x64.zip', sha256: 'f'.repeat(64), size: zip.byteLength },
        ],
      },
    ],
  };
  const mac = {
    schemaVersion: 1,
    tag: 'desktop-staging@0.6.0-staging.1939',
    routes: [{ route: 'macos-zip', artifacts: [] }],
  };
  return new TextEncoder().encode(
    JSON.stringify(
      schemaVersion === 1
        ? windows
        : {
            schemaVersion: 2,
            channel: 'staging',
            platforms: [
              { lane: 'macos', catalog: mac },
              { lane: 'windows', catalog: windows },
            ],
          },
    ),
  );
};

const served = async (): Promise<void> => {
  const stagingTag = 'desktop-staging@0.7.0-staging.2200';
  const productionTag = 'desktop@0.7.0';
  const stagingZip = windowsZip(componentManifest(2, 1));
  const productionZip = windowsZip(v1Manifest);
  const requests: string[] = [];
  const objects = {
    [`${origins.staging}/latest/installers.json`]: catalog(stagingTag, stagingZip, 2),
    [`${origins.staging}/releases/desktop-staging%400.7.0-staging.2200/Tau-win32-x64.zip`]: stagingZip,
    [`${origins.production}/latest/installers.json`]: catalog(productionTag, productionZip, 1),
    [`${origins.production}/releases/desktop%400.7.0/Tau-win32-x64.zip`]: productionZip,
  };
  assert.deepEqual(await readServedWindowsBuilds(fakeFetch(objects, requests), origins), [
    { channel: 'staging', tag: stagingTag, launcherProtocol: 2 },
    { channel: 'production', tag: productionTag, launcherProtocol: 0 },
  ]);
  assert.ok(requests.every((url) => !url.endsWith('Tau-win32-x64.exe')));
  // A channel with no catalog, or no Windows route, serves no Windows build.
  assert.deepEqual(
    await readServedWindowsBuilds(
      fakeFetch({
        [`${origins.staging}/latest/installers.json`]: catalog(stagingTag, stagingZip, 2),
        [`${origins.staging}/releases/desktop-staging%400.7.0-staging.2200/Tau-win32-x64.zip`]: stagingZip,
      }),
      origins,
    ).then((builds) => builds.map((build) => build.channel)),
    ['staging'],
  );
  assert.deepEqual(
    servedWindowsZips(JSON.parse(new TextDecoder().decode(catalog('x', stagingZip, 2))) as unknown).length,
    1,
  );
  assert.deepEqual(
    servedWindowsZips({
      schemaVersion: 2,
      platforms: [{ catalog: { tag: 'm', routes: [{ route: 'macos-zip', artifacts: [] }] } }],
    }),
    [],
  );
  // Anything unreadable fails closed.
  await assert.rejects(
    readServedWindowsBuilds(fakeFetch({ ...objects, [`${origins.production}/latest/installers.json`]: 503 }), origins),
    /HTTP 503/u,
  );
  await assert.rejects(
    readServedWindowsBuilds(
      fakeFetch({
        ...objects,
        [`${origins.staging}/releases/desktop-staging%400.7.0-staging.2200/Tau-win32-x64.zip`]: stagingZip.slice(1),
      }),
      origins,
    ),
    /did not answer the range request/u,
  );
  assert.throws(
    () => servedWindowsZips({ schemaVersion: 1, tag: 't', routes: [{ route: 'windows-nsis', artifacts: [] }] }),
    /lists no Windows ZIP/u,
  );
  console.log('PASS the gate reads every served Windows build on both channels and fails closed on unreadable ones');
};

const gate = async (): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'tau-c03-'));
  try {
    const zipPath = join(directory, 'Tau-win32-x64.zip');
    const tag = 'desktop-staging@0.7.0-staging.2300';
    const readServed = async (): Promise<ServedWindowsBuild[]> => [
      { channel: 'production', tag: 'desktop@0.7.0', launcherProtocol: 1 },
    ];
    await writeFile(zipPath, windowsZip(componentManifest(3, 2)));
    await assert.rejects(
      requireWindowsSandboxProtocolGate({ tag, zipPath, readServed }),
      /^Error: C03 refuses the promotion: .*serves launcher protocols 2 to 3; production serves desktop@0\.7\.0, whose launcher speaks protocol 1\.$/u,
    );
    await writeFile(zipPath, windowsZip(componentManifest(3, 1)));
    assert.match(
      await requireWindowsSandboxProtocolGate({ tag, zipPath, readServed }),
      /production desktop@0\.7\.0 \(protocol 1\)/u,
    );
    // No component, or no Windows build: nothing is read from the routes.
    const unread = async (): Promise<ServedWindowsBuild[]> => {
      throw new Error('read');
    };
    await writeFile(zipPath, windowsZip(v1Manifest));
    assert.match(
      await requireWindowsSandboxProtocolGate({ tag, zipPath, readServed: unread }),
      /no Windows sandbox component/u,
    );
    assert.match(
      await requireWindowsSandboxProtocolGate({ tag, zipPath: undefined, readServed: unread }),
      /no Windows build/u,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  // The promotion's prepare step runs the gate before it mirrors anything.
  const workflow = await readFile(new URL('desktop-route-workflow.mts', import.meta.url), 'utf8');
  const gated = workflow.indexOf('await requireWindowsSandboxProtocolGate(');
  assert.ok(gated > 0 && gated < workflow.indexOf("await publishDesktopRoutes('mirror-routes')"));
  console.log('PASS a promotion whose component refuses a served launcher fails before mirroring (C03)');
};

protocols();
await zipEntries();
refusals();
await served();
await gate();
