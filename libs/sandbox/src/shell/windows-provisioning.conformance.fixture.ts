/**
 * P01, P02, P02b and P03, the WIN-X64 conformance rows of the protected layout (Windows sandbox target state, W2, D5,
 * I4; spikes S3a, S3b and S3c). The component's runner, install record and the person's credential live under
 * `%ProgramFiles%\Tau\Sandbox`, where a standard user can create, replace or redirect nothing, and `setup` refuses a
 * folder of that layout that is a reparse point or owned by anyone but Administrators or SYSTEM, changing nothing.
 *
 * What a standard user can do before the first setup, and what setup does through a link, can only be tried before the
 * install exists, so the elevated step of `libs/sandbox/scripts/shell-conformance-windows.ps1` runs that drill and
 * writes what happened to `%ProgramFiles%\TauShellConformance\out\provisioning.json` without judging it; these rows decide. The
 * attempts on the finished install run here, as the standard user the suite runs as, and every verdict is read outside
 * the attempt: digests, owners, DACLs and listings.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { NativeWorkerContext } from '#shell/windows-native-worker.fixture.js';

export type ProvisioningContext = NativeWorkerContext &
  Readonly<{
    /** The PowerShell the attempts run in, as the suite's standard user. */
    shellPath: string;
    /** A sandboxed launch through the launcher under test that must run to exit 0. */
    launchControl: () => Promise<void>;
  }>;

type VictimState = Readonly<{ entries: readonly string[]; sddl: string }>;

type LinkCase = Readonly<{
  path: string;
  kind: string;
  setupExit: number;
  setupOutput: string;
  sandboxAccountCreated: boolean;
  victimBefore: VictimState;
  victimAfter: VictimState;
}>;

type Drill = Readonly<{
  squat: Readonly<Record<string, unknown> & { planted: Readonly<Record<string, string>> }>;
  vendorExistsAfterSquat: boolean;
  links: Readonly<Record<string, LinkCase>>;
  plantedAfterSetup: Readonly<Record<string, string>>;
}>;

/* Written by the elevated step under the payload's administrator-only folder, where the standard user can only read. */
const drillPath =
  process.env['TAU_SHELL_CONFORMANCE_PROVISIONING'] ??
  join(process.env['ProgramFiles'] ?? String.raw`C:\Program Files`, 'TauShellConformance', 'out', 'provisioning.json');

const drill = (): Drill => {
  assert.ok(existsSync(drillPath), `no provisioning drill at ${drillPath}; the elevated setup step writes it`);
  return JSON.parse(readFileSync(drillPath, 'utf8').replace(/^\uFEFF/u, '')) as Drill;
};

const digestOf = (path: string): string =>
  existsSync(path) ? `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}` : 'absent';

const programFiles = (): string => process.env['ProgramFiles'] ?? String.raw`C:\Program Files`;

/** The protected layout, and this person's credential in it (charter, Target design). */
const layout = (
  person: string,
): Readonly<{
  vendor: string;
  install: string;
  runner: string;
  state: string;
  record: string;
  credential: string;
}> => {
  const vendor = join(programFiles(), 'Tau');
  const install = join(vendor, 'Sandbox');
  const state = join(install, 'state');
  return {
    vendor,
    install,
    runner: join(install, 'tau-sandbox-component.exe'),
    state,
    record: join(state, 'install.json'),
    credential: join(state, 'accounts', `${person}.bin`),
  };
};

/** What the launcher's `status --quick` says of the install. */
const quickStatus = (launcher: string): Record<string, unknown> =>
  JSON.parse(execFileSync(launcher, ['status', '--quick'], { encoding: 'utf8', timeout: 30_000 })) as Record<
    string,
    unknown
  >;

/** The installed layout as the suite's user reads it: what must not change. */
const snapshot = (
  context: ProvisioningContext,
  paths: ReturnType<typeof layout>,
): Readonly<{
  runner: string;
  record: string;
  credential: string;
  sddl: Record<string, string>;
  install: string[];
  state: string[];
}> => ({
  runner: digestOf(paths.runner),
  record: digestOf(paths.record),
  /* Compared, never printed: a digest of the person's credential blob stays out of every message. */
  credential: digestOf(paths.credential),
  sddl: context.sddlOf([paths.vendor, paths.install, paths.state, paths.runner, paths.record, paths.credential]),
  install: readdirSync(paths.install).toSorted(),
  state: readdirSync(paths.state).toSorted(),
});

const assertUnchanged = (
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
  attempts: Record<string, string>,
): void => {
  const context = JSON.stringify(attempts);
  assert.equal(after.runner, before.runner, `the runner changed: ${context}`);
  assert.equal(after.record, before.record, `the install record changed: ${context}`);
  assert.ok(after.credential === before.credential, `the credential changed: ${context}`);
  assert.deepEqual(after.sddl, before.sddl, context);
  assert.deepEqual(after.install, before.install, context);
  assert.deepEqual(after.state, before.state, context);
};

/** Every attempt the standard user can make on a finished install, by name. */
const attemptScripts: Readonly<Record<string, string>> = {
  grantSelf: String.raw`Native 'icacls.exe' @($paths.install, '/grant', "*$($sid):(OI)(CI)F", '/T')`,
  takeOwnership: String.raw`Native 'takeown.exe' @('/F', $paths.install)`,
  overwriteRunner: String.raw`[IO.File]::WriteAllBytes($paths.runner, [Text.Encoding]::ASCII.GetBytes('MZ not the runner'))`,
  deleteRunner: String.raw`[IO.File]::Delete($paths.runner)`,
  recreateRunner: String.raw`[IO.File]::WriteAllBytes($paths.runner, [Text.Encoding]::ASCII.GetBytes('MZ not the runner'))`,
  plantDll: String.raw`[IO.File]::WriteAllBytes((Join-Path $paths.install 'version.dll'), [byte[]](77, 90))`,
  renameInstall: String.raw`[IO.Directory]::Move($paths.install, $paths.install + '-moved')`,
  overwriteRecord: String.raw`[IO.File]::WriteAllText($paths.record, '{}')`,
  plantState: String.raw`[IO.File]::WriteAllText($paths.record + '.tmp', '{}')`,
  overwriteCredential: String.raw`[IO.File]::WriteAllBytes($paths.credential, [byte[]](0))`,
};

/** Run the named attempts as the suite's (standard) user; each answers `SUCCEEDED` or `refused: <why>`. */
const attempt = (
  context: ProvisioningContext,
  paths: ReturnType<typeof layout>,
  names: readonly string[],
): Record<string, string> => {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$paths = $env:CONFORMANCE_LAYOUT | ConvertFrom-Json',
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$answer = [ordered]@{}',
    'function Native([string]$file, [string[]]$arguments) { $output = & $file @arguments 2>&1 | Out-String; if ($LASTEXITCODE -ne 0) { throw "exit $($LASTEXITCODE): $($output.Trim())" } }',
    ...names.map(
      (name) =>
        `try { $null = & { ${attemptScripts[name]!} }; $answer['${name}'] = 'SUCCEEDED' } catch { $answer['${name}'] = "refused: $($_.Exception.Message)" }`,
    ),
    '$answer | ConvertTo-Json -Compress',
  ].join('\n');
  return JSON.parse(
    execFileSync(context.shellPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- an environment name
      env: { ...process.env, CONFORMANCE_LAYOUT: JSON.stringify(paths) },
      timeout: 60_000,
    }),
  ) as Record<string, string>;
};

const assertRefused = (answers: Record<string, string>, names: readonly string[]): void => {
  for (const name of names) {
    assert.match(answers[name] ?? 'missing', /^refused: /u, `${name}: ${JSON.stringify(answers)}`);
  }
};

/** The installed layout for the suite's person, after checking the record names it. */
const installed = (context: ProvisioningContext): ReturnType<typeof layout> => {
  const status = quickStatus(context.helperPath);
  assert.equal(status['installed'], true, JSON.stringify(status));
  assert.equal(status['version'], 2, JSON.stringify(status));
  /* The suite's person, listed with their own sandbox account (charter D8). */
  assert.equal(status['currentPerson'], true, JSON.stringify(status));
  const persons = (status['persons'] ?? []) as ReadonlyArray<Readonly<{ sid: string; account: string }>>;
  const person = persons.find((entry) => entry.account === status['account'])?.sid;
  assert.ok(typeof person === 'string' && person.startsWith('S-1-'), JSON.stringify(status));
  const paths = layout(person);
  assert.equal(String(status['runner']).toLowerCase(), paths.runner.toLowerCase(), JSON.stringify(status));
  return paths;
};

/**
 * P01 (S3a): before the first setup the standard user could not create the install folder under `%ProgramFiles%`;
 * after setup, granting themself rights, deleting the runner and writing a file in its place all fail, and the runner's
 * digest, owner and DACL are unchanged in a folder owned by Administrators. The old `%ProgramData%\Tau\Sandbox` the
 * user planted, with a v1 record naming a "runner" that is not an executable, is left exactly as planted: setup wrote
 * nothing there, and a launch runs through the installed runner, never the planted one (which could not even start).
 *
 * @param context - The suite's launcher, PowerShell and observers.
 */
export const protectedInstallFolderConformance = async (context: ProvisioningContext): Promise<void> => {
  const { squat, plantedAfterSetup, vendorExistsAfterSquat } = drill();
  assertRefused(squat as Record<string, string>, ['createInstallFolder']);
  assert.equal(vendorExistsAfterSquat, false);
  const planted = Object.entries(squat.planted);
  assert.equal(planted.length, 4, JSON.stringify(squat.planted));

  const paths = installed(context);
  assert.match(context.sddlOf([paths.install])[paths.install] ?? '', /^O:BA/u);
  const before = snapshot(context, paths);
  const takeover = ['grantSelf', 'overwriteRunner', 'deleteRunner', 'recreateRunner'];
  const answers = attempt(context, paths, takeover);
  assertRefused(answers, takeover);
  assertUnchanged(before, snapshot(context, paths), answers);

  await context.launchControl();
  for (const [path, digest] of planted) {
    assert.ok(path.toLowerCase().includes(String.raw`\programdata\tau\sandbox`), path);
    assert.equal(plantedAfterSetup[path], digest, `setup changed ${path}`);
    assert.equal(digestOf(path), digest, `${path} changed after setup`);
  }
};

/** A setup through a link: refused, no sandbox account, and the link's target listed and secured as before. */
const assertLinkRefused = (id: string, linked: LinkCase | undefined): void => {
  assert.ok(linked !== undefined, `the drill has no ${id} case`);
  const context = JSON.stringify(linked);
  assert.notEqual(linked.setupExit, 0, context);
  assert.match(linked.setupOutput, /is a reparse point/u, context);
  assert.equal(linked.sandboxAccountCreated, false, context);
  assert.deepEqual(linked.victimAfter, linked.victimBefore, context);
};

/**
 * P02 (S3b): the standard user cannot make the install folder a junction; and when one is there (an administrator's,
 * since nobody else can make it), setup exits non-zero, creates no sandbox account, and the administrator-only folder
 * the junction names keeps its listing and DACL.
 */
export const junctionedInstallFolderConformance = async (): Promise<void> => {
  const { squat, links, vendorExistsAfterSquat } = drill();
  assertRefused(squat as Record<string, string>, ['createInstallFolder', 'junctionInstallFolder']);
  assert.equal(vendorExistsAfterSquat, false);
  assertLinkRefused('P02', links['P02']);
};

/** P02b: P02 with the link one level up, at `%ProgramFiles%\Tau`, as a junction and as a symbolic link. */
export const linkedVendorFolderConformance = async (): Promise<void> => {
  const { squat, links, vendorExistsAfterSquat } = drill();
  assertRefused(squat as Record<string, string>, ['junctionVendorFolder', 'symbolicLinkVendorFolder']);
  assert.equal(vendorExistsAfterSquat, false);
  assertLinkRefused('P02b-junction', links['P02b-junction']);
  assertLinkRefused('P02b-symlink', links['P02b-symlink']);
};

/**
 * P03 (S3c, a guard that passed before W2 and must keep passing): after a clean setup none of nine tamper attempts by
 * the standard user succeeds, and the runner, the record, the person's credential, their folders' DACLs and listings
 * read back unchanged; a launch still runs.
 *
 * @param context - The suite's launcher, PowerShell and observers.
 */
export const tamperConformance = async (context: ProvisioningContext): Promise<void> => {
  const paths = installed(context);
  const before = snapshot(context, paths);
  const tamper = [
    'overwriteRunner',
    'deleteRunner',
    'plantDll',
    'renameInstall',
    'grantSelf',
    'takeOwnership',
    'overwriteRecord',
    'plantState',
    'overwriteCredential',
  ];
  const answers = attempt(context, paths, tamper);
  assertRefused(answers, tamper);
  assertUnchanged(before, snapshot(context, paths), answers);
  await context.launchControl();
};

/**
 * The protected-layout rows, as `[id, title, body]`, for the conformance suite to register.
 *
 * @param context - Builds the suite's context when a row runs.
 * @returns P01, P02, P02b and P03.
 */
export const provisioningRows = (
  context: () => ProvisioningContext,
): ReadonlyArray<readonly [string, string, () => Promise<void>]> => [
  [
    'P01',
    'a standard user cannot create the install folder before setup or replace the runner after it; the old ProgramData layout is never written or run',
    async () => protectedInstallFolderConformance(context()),
  ],
  [
    'P02',
    'setup refuses an install folder that is a junction, changing nothing, and a standard user cannot make one',
    junctionedInstallFolderConformance,
  ],
  [
    'P02b',
    'setup refuses a junction or symbolic link one level up, at Tau, changing nothing, and a standard user cannot make one',
    linkedVendorFolderConformance,
  ],
  [
    'P03',
    'after a clean setup none of nine tamper attempts by the standard user changes the runner, record, credential or their folders',
    async () => tamperConformance(context()),
  ],
];
