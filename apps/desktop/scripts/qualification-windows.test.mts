#!/usr/bin/env node
/** Purpose: Exercise Windows driver execution guards and real artifact-byte admission without granting installer authority. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { parseDesktopArtifactManifest } from '#shared/desktop-release.js';
/* oxlint-disable no-restricted-imports -- Native driver admission tests use actual fixture bytes. */
import {
  windowsQualificationPackageSchema,
  admitWindowsConsumerDestination,
  createWindowsQualificationDriver,
  verifyWindowsQualificationArtifact,
  removeWindowsUninstallerRemainder,
  readWindowsConsumerResponse,
  windowsQualificationInstallationPath,
  setUpWindowsQualificationSandbox,
  assertWindowsSandboxMigrated,
  assertWindowsUpdateDrill,
  classifyWindowsElevations,
  createWindowsUpdateDrill,
  windowsStartProcessTarget,
  observeWindowsSandboxBaseline,
  parseWindowsComponentPlan,
  provisionWindowsQualificationSandbox,
  windowsCommandVerb,
  windowsElevationEvidence,
  windowsSandboxLayout,
  windowsUpdateDrillMode,
} from './qualification-windows.mjs';
import type {
  WindowsElevatedStart,
  WindowsMigrationObservation,
  WindowsProcessStart,
  WindowsQualificationRun,
  WindowsSandboxLayout,
} from './qualification-windows.mjs';
import { createQualificationReinstallGuard, QualificationUnavailable } from './qualification-platform-types.mjs';
import { qualificationDescendants } from './qualification-processes.mjs';
import {
  assertWindowsConsumerHost,
  assertWindowsConsumerManual,
  windowsConsumerHostDigest,
} from './qualification-evidence.mjs';
/* oxlint-enable no-restricted-imports */
/** Windows sandbox charter W7a: the update drill's layout, classification, U01 and M01 judgements, off any host. */
const updateDrill = async (): Promise<void> => {
  const install = String.raw`C:\Users\runneradmin\AppData\Local\Programs\tau-q-12345678`;
  const component = win32.join(install, 'resources', 'windows-sandbox', 'win32-x64', 'tau-sandbox-component.exe');
  assert.equal(windowsCommandVerb(`"${component}" setup --for-user S-1-5-21-1`), 'setup');
  assert.equal(windowsCommandVerb(String.raw`C:\x\tau-windows-sandbox.exe  revoke`), 'revoke');
  assert.equal(windowsCommandVerb(String.raw`C:\x\tau-windows-sandbox.exe`), undefined);
  assert.equal(windowsCommandVerb(`"${component}" "status" --quick`), undefined);

  const sid = 'S-1-5-21-1-2-3-1001';
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tau-windows-drill-')));
  try {
    const layoutOf = async (name: string, files: readonly string[]) => {
      const directory = join(root, name, 'resources', 'windows-sandbox', 'win32-x64');
      await mkdir(directory, { recursive: true });
      await Promise.all(files.map(async (file) => writeFile(join(directory, file), 'x')));
      return windowsSandboxLayout(join(root, name));
    };
    const v1 = await layoutOf('v1', ['tau-windows-sandbox.exe']);
    assert.equal(v1.kind, 'v1');
    // W1 ships the component beside a launcher that keeps the helper's file name.
    const split = await layoutOf('split', ['tau-windows-sandbox.exe', 'tau-sandbox-component.exe', 'manifest.json']);
    const payload = join(root, 'split', 'resources', 'windows-sandbox', 'win32-x64');
    assert.deepEqual(split, {
      kind: 'component',
      launcher: join(payload, 'tau-windows-sandbox.exe'),
      component: join(payload, 'tau-sandbox-component.exe'),
    });
    // W3 renames the launcher to the charter's name.
    const renamed = await layoutOf('renamed', ['tau-sandbox-launcher.exe', 'tau-sandbox-component.exe']);
    const renamedPayload = join(root, 'renamed', 'resources', 'windows-sandbox', 'win32-x64');
    assert.deepEqual(renamed, {
      kind: 'component',
      launcher: join(renamedPayload, 'tau-sandbox-launcher.exe'),
      component: join(renamedPayload, 'tau-sandbox-component.exe'),
    });
    await assert.rejects(layoutOf('half', ['tau-sandbox-component.exe']), /component without a launcher/u);
    await assert.rejects(layoutOf('orphan', ['tau-sandbox-launcher.exe']), /launcher without the component/u);
    await assert.rejects(layoutOf('none', ['README.md']), /no Windows sandbox payload/u);
    assert.equal(windowsUpdateDrillMode(v1, v1), 'not-applicable');
    assert.equal(windowsUpdateDrillMode(v1, split), 'first-candidate');
    assert.equal(windowsUpdateDrillMode(split, split), 'steady');
    assert.throws(() => windowsUpdateDrillMode(split, v1), /back to a v1 helper/u);

    /* The hosted runner provisions a component build only when its installer did not (charter W3). */
    const calls: string[][] = [];
    const answer = (listed: readonly boolean[]) => {
      let statusReads = 0;
      return (file: string, arguments_: readonly string[]) => {
        calls.push([win32.basename(file), ...arguments_]);
        if (file.endsWith('whoami.exe')) {
          return { status: 0, stdout: `"runner\\me","${sid}"\r\n`, stderr: '' };
        }
        if (arguments_[0] === 'status') {
          // W1 prints only `installed` before any setup has run.
          return {
            status: 0,
            stdout: JSON.stringify(
              listed[statusReads++]
                ? { installed: true, componentVersion: 1, protocol: 2, oldestSupportedLauncher: 1, persons: [{ sid }] }
                : { installed: false },
            ),
            stderr: '',
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
    };
    assert.equal(
      await provisionWindowsQualificationSandbox(join(root, 'split'), { systemRoot: 'C:/W', run: answer([true]) }),
      'installer',
    );
    assert.ok(!calls.some((call) => call.includes('setup')));
    calls.length = 0;
    assert.equal(
      await provisionWindowsQualificationSandbox(join(root, 'split'), {
        systemRoot: 'C:/W',
        run: answer([false, true]),
      }),
      'harness',
    );
    assert.deepEqual(
      calls.filter((call) => call[0] === 'tau-sandbox-component.exe').map((call) => call.slice(1).join(' ')),
      ['status --quick', `setup --for-user ${sid}`, 'status --quick'],
    );
    await assert.rejects(
      provisionWindowsQualificationSandbox(join(root, 'split'), { systemRoot: 'C:/W', run: answer([false, false]) }),
      /does not list the runner/u,
    );
    calls.length = 0;
    assert.equal(
      await provisionWindowsQualificationSandbox(join(root, 'v1'), {
        systemRoot: 'C:/W',
        run: (file, arguments_) =>
          file.endsWith('whoami.exe')
            ? { status: 0, stdout: `"runner\\me","${sid}"`, stderr: '' }
            : { status: 0, stdout: arguments_[0] === 'status' ? '{"installed":true}' : '', stderr: '' },
      }),
      'v1-helper',
    );

    /* W7b: the drill reads what build N left on the machine, not an input. A v1 helper's install is the first
     * candidate's baseline; a component install that serves the runner is every later run's. */
    const v1AccountSid = 'S-1-5-21-1-2-3-1002';
    assert.deepEqual(
      await observeWindowsSandboxBaseline(join(root, 'v1'), { readV1AccountSid: async () => v1AccountSid }),
      { kind: 'v1', v1AccountSid },
    );
    await assert.rejects(
      observeWindowsSandboxBaseline(join(root, 'v1'), {
        readV1AccountSid: async () => {
          throw new Error('ENOENT install.json');
        },
      }),
      /ENOENT/u,
    );
    const statusAnswer =
      (status: Record<string, unknown>): WindowsQualificationRun =>
      (file) =>
        file.endsWith('whoami.exe')
          ? { status: 0, stdout: `"runner\\me","${sid}"`, stderr: '' }
          : { status: 0, stdout: JSON.stringify(status), stderr: '' };
    const served = {
      installed: true,
      componentVersion: 5,
      protocol: 1,
      oldestSupportedLauncher: 1,
      persons: [{ sid }],
    };
    const baseline = await observeWindowsSandboxBaseline(join(root, 'renamed'), {
      systemRoot: 'C:/W',
      run: statusAnswer({ ...served, legacyInstall: false }),
    });
    assert.equal(baseline.kind, 'component');
    assert.equal(windowsUpdateDrillMode(baseline, renamed), 'steady');
    assert.equal(
      windowsUpdateDrillMode(
        await observeWindowsSandboxBaseline(join(root, 'v1'), { readV1AccountSid: async () => v1AccountSid }),
        renamed,
      ),
      'first-candidate',
    );
    await assert.rejects(
      observeWindowsSandboxBaseline(join(root, 'renamed'), {
        systemRoot: 'C:/W',
        run: statusAnswer({ ...served, legacyInstall: true }),
      }),
      /legacyInstall true/u,
    );
    await assert.rejects(
      observeWindowsSandboxBaseline(join(root, 'renamed'), {
        systemRoot: 'C:/W',
        run: statusAnswer({ ...served, persons: [] }),
      }),
      /runner listed false/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  let record = 0;
  const start = (fields: Partial<WindowsProcessStart> & Pick<WindowsProcessStart, 'pid' | 'creatorPid' | 'image'>) => ({
    recordId: ++record,
    time: '2026-12-03T22:00:00.000Z',
    commandLine: `"${fields.image}"`,
    elevationType: 1,
    integrityRid: 12_288,
    ...fields,
  });
  const tauMain = 100;
  const harness = 900;
  /* Hosted runner: UAC off, every process inherits the runner's full administrator token. Only the prompt, the
   * sandbox's privileged verbs and RunAs requests can be told apart, and only Tau's are counted. */
  const hosted = { elevationType: 1, integrityRid: 12_288 };
  const update = start({
    pid: 200,
    creatorPid: tauMain,
    image: String.raw`C:\Users\r\AppData\Local\tau-desktop-updater\pending\Tau Staging Setup.exe`,
  });
  const tauB = start({ pid: 300, creatorPid: 200, image: win32.join(install, 'Tau.exe') });
  const plan = start({
    pid: 310,
    creatorPid: 200,
    image: component,
    commandLine: `"${component}" plan --for-user ${sid}`,
  });
  const maintenance = start({
    pid: 400,
    creatorPid: 4,
    image: String.raw`C:\Windows\System32\svchost.exe`,
    integrityRid: 16_384,
  });
  const steady = classifyWindowsElevations({
    starts: [update, tauB, plan, maintenance],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.deepEqual(
    steady.map((entry) => [entry.pid, entry.reasons, entry.attributed, entry.root]),
    [[400, ['token-raise'], false, false]],
  );
  assert.doesNotThrow(() => {
    assertWindowsUpdateDrill({ mode: 'steady', elevated: steady, component });
  });

  /* Run 47072692110's world after W3 would have failed: the app asks for setup on its own after the update. */
  const runAs = start({
    pid: 500,
    creatorPid: 300,
    image: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
    commandLine: `powershell.exe -NoProfile -Command "Start-Process -FilePath '${component}' -Verb RunAs -ArgumentList 'setup'"`,
  });
  const lazySetup = start({
    pid: 510,
    creatorPid: 500,
    image: component,
    commandLine: `"${component}" setup --for-user ${sid}`,
  });
  const lazyChild = start({ pid: 520, creatorPid: 510, image: String.raw`C:\Windows\System32\netsh.exe` });
  const unasked = classifyWindowsElevations({
    starts: [update, tauB, runAs, lazySetup, lazyChild],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.deepEqual(
    unasked.map((entry) => [entry.pid, entry.reasons, entry.attributed, entry.root]),
    [
      [500, ['runas-request'], true, true],
      [510, ['sandbox-privileged'], true, false],
    ],
  );
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'steady', elevated: unasked, component });
  }, /U01: Tau started 1 elevated process\(es\) across the update: powershell\.exe \(pid 500, runas-request\)/u);

  /* First candidate: the person's one click on Set up runs the app's own request (`Start-Process -Verb RunAs`) and
   * its setup from B's component: one elevated subtree, inside the click. The same subtree outside the click is the
   * app elevating on its own, and fails (UX03). */
  const click = { startedAt: '2026-12-03T21:59:00.000Z', endedAt: '2026-12-03T22:01:00.000Z' };
  const earlier = { startedAt: '2026-12-03T22:05:00.000Z', endedAt: '2026-12-03T22:06:00.000Z' };
  assert.doesNotThrow(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: unasked, component, repair: click });
  });
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: unasked, component, repair: earlier });
  }, /started by the click between 2026-12-03T22:05:00\.000Z and 2026-12-03T22:06:00\.000Z; saw powershell\.exe \(pid 500, runas-request\)/u);
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: unasked, component });
  }, /the repair action was not clicked/u);
  // A second privileged start inside the same request is a second setup, not the one repair.
  const twice = classifyWindowsElevations({
    starts: [
      update,
      tauB,
      runAs,
      lazySetup,
      start({ pid: 530, creatorPid: 500, image: component, commandLine: `"${component}" setup --for-user ${sid}` }),
    ],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: twice, component, repair: click });
  }, /expected exactly the repair action's setup/u);
  // A RunAs request whose target is not B's component is not the repair action, even when it mentions it.
  assert.equal(windowsStartProcessTarget(runAs.commandLine), component);
  assert.equal(windowsStartProcessTarget(`Start-Process "C:\\a b\\x.exe" -Verb RunAs`), String.raw`C:\a b\x.exe`);
  assert.equal(windowsStartProcessTarget(`Start-Process -FilePath 'C:\\it''s\\x.exe'`), String.raw`C:\it's\x.exe`);
  assert.equal(windowsStartProcessTarget('Get-Process'), undefined);
  const otherRequest = classifyWindowsElevations({
    starts: [
      update,
      tauB,
      {
        ...runAs,
        commandLine: `powershell.exe -Command "Start-Process -FilePath 'C:\\Temp\\x.exe' -ArgumentList '${component}' -Verb RunAs"`,
      },
      lazySetup,
    ],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: otherRequest, component, repair: click });
  }, /expected exactly the repair action's setup/u);

  /* A setup whose creator Windows reports outside Tau (an elevation brokered by the system) is its own root. */
  const repair = start({
    pid: 600,
    creatorPid: harness,
    image: component,
    commandLine: `"${component}" setup --for-user ${sid}`,
  });
  const repairChild = start({
    pid: 610,
    creatorPid: 600,
    image: String.raw`C:\Windows\System32\icacls.exe`,
    elevationType: 2,
  });
  const first = classifyWindowsElevations({
    starts: [update, tauB, repair, repairChild],
    baseline: { elevationType: 3, integrityRid: 8192 },
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.deepEqual(
    first.map((entry) => [entry.pid, entry.reasons, entry.root]),
    [
      [200, ['token-raise'], true],
      [300, ['token-raise'], false],
      [600, ['token-raise', 'sandbox-privileged'], true],
      [610, ['token-raise'], false],
    ],
  );
  const firstHosted = classifyWindowsElevations({
    starts: [update, tauB, repair, repairChild],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  // A setup with no request from the app in the window is not the app's repair action.
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: firstHosted, component, repair: click });
  }, /expected exactly the repair action's setup/u);
  /* Where Windows brokers the elevation, the app's request, the prompt and the setup each have a creator outside the
   * others: three roots of one elevation, inside the click. A fourth root fails. */
  const appInfo = 640;
  const prompt = start({ pid: 650, creatorPid: appInfo, image: String.raw`C:\Windows\System32\consent.exe` });
  const brokered = start({
    pid: 660,
    creatorPid: appInfo,
    image: component,
    commandLine: `"${component}" setup --for-user ${sid}`,
  });
  const brokeredChild = start({ pid: 670, creatorPid: 660, image: String.raw`C:\Windows\System32\netsh.exe` });
  const viaBroker = classifyWindowsElevations({
    starts: [update, tauB, runAs, prompt, brokered, brokeredChild],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.deepEqual(
    viaBroker.map((entry) => [entry.pid, entry.root]),
    [
      [500, true],
      [650, true],
      [660, true],
    ],
  );
  assert.doesNotThrow(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: viaBroker, component, repair: click });
  });
  assert.doesNotThrow(() => {
    assertWindowsUpdateDrill({
      mode: 'first-candidate',
      elevated: viaBroker.filter((entry) => entry.pid !== 650),
      component,
      repair: click,
    });
  });
  const stray = classifyWindowsElevations({
    starts: [update, tauB, runAs, prompt, brokered, start({ pid: 680, creatorPid: 300, image: 'C:/x/runas.exe' })],
    baseline: hosted,
    tauPids: [tauMain],
    tauDirectories: [install],
  });
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: stray, component, repair: click });
  }, /runas\.exe \(pid 680, runas-request\)/u);
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: first, component, repair: click });
  }, /expected exactly the repair action's setup/u);
  assert.throws(() => {
    assertWindowsUpdateDrill({ mode: 'first-candidate', elevated: steady, component, repair: click });
  }, /saw none/u);
  const elsewhere = String.raw`C:\Temp\tau-sandbox-component.exe`;
  assert.throws(() => {
    assertWindowsUpdateDrill({
      mode: 'first-candidate',
      elevated: classifyWindowsElevations({
        starts: [start({ pid: 700, creatorPid: harness, image: elsewhere, commandLine: `"${elsewhere}" setup` })],
        baseline: hosted,
        tauPids: [],
        tauDirectories: [install],
      }),
      component,
      repair: click,
    });
  }, /tau-sandbox-component\.exe \(pid 700, sandbox-privileged\)/u);

  /* A process id reused by an unrelated process leaves Tau's lineage; the prompt itself is always Tau's to answer for. */
  const reused = classifyWindowsElevations({
    starts: [
      start({ pid: 300, creatorPid: 4, image: String.raw`C:\Windows\System32\svchost.exe`, integrityRid: 8192 }),
      start({ pid: 800, creatorPid: 300, image: String.raw`C:\Windows\System32\cmd.exe`, elevationType: 2 }),
      start({
        pid: 810,
        creatorPid: 640,
        image: String.raw`C:\Windows\System32\consent.exe`,
        elevationType: 1,
        integrityRid: 16_384,
      }),
    ],
    baseline: { elevationType: 3, integrityRid: 8192 },
    tauPids: [300],
    tauDirectories: [install],
  });
  assert.deepEqual(
    reused.map((entry) => [entry.pid, entry.attributed, entry.root]),
    [
      [800, false, false],
      [810, true, true],
    ],
  );
  const evidence = windowsElevationEvidence({
    baseline: hosted,
    fromRecordId: 1,
    startedAt: 'a',
    endedAt: 'b',
    control: { pid: 1, recordId: 2, commandLine: true },
    starts: 3,
    elevated: reused,
  });
  assert.deepEqual(
    (evidence as { elevated: Array<{ image: string; commandLine?: string }> }).elevated.map((entry) => [
      entry.image,
      entry.commandLine,
    ]),
    [
      ['cmd.exe', undefined],
      [String.raw`C:\Windows\System32\consent.exe`, String.raw`"C:\Windows\System32\consent.exe"`],
    ],
  );

  assert.equal(parseWindowsComponentPlan('migrate\r\n'), 'migrate');
  assert.equal(parseWindowsComponentPlan('"current"'), 'current');
  assert.equal(parseWindowsComponentPlan('{"plan":"upgrade","componentVersion":"1"}'), 'upgrade');
  assert.throws(() => parseWindowsComponentPlan('ready'));

  const migrated: WindowsMigrationObservation = {
    sid,
    legacyInstallBefore: true,
    planBefore: 'migrate',
    repair: click,
    planAfter: 'current',
    status: { installed: true, componentVersion: 1, protocol: 1, oldestSupportedLauncher: 1, persons: [sid] },
    v1AccountSid: 'S-1-5-21-1-2-3-1002',
    v1Account: 0,
    v1Profile: 0,
    programDataSandbox: false,
    v1FirewallRules: 0,
    v1WfpMentions: 0,
  };
  assert.doesNotThrow(() => {
    assertWindowsSandboxMigrated(migrated);
  });
  assert.throws(() => {
    assertWindowsSandboxMigrated({
      ...migrated,
      legacyInstallBefore: false,
      planBefore: 'provision',
      status: { ...migrated.status, persons: [], legacyInstall: true },
      v1Account: 1,
      programDataSandbox: true,
      v1WfpMentions: 4,
    });
  }, /M01: status before repair did not report the v1 install \(legacyInstall\); plan before repair answered provision, not migrate; status after repair still reports the v1 install \(legacyInstall\); the component record does not list this person; the v1 TauSandbox account remains; %ProgramData%\\Tau\\Sandbox remains; 4 WFP filter line\(s\) still name the v1 account/u);
  // A record only a v1 helper wrote carries no component version or protocol range.
  assert.throws(() => {
    assertWindowsSandboxMigrated({ ...migrated, status: { installed: true, persons: [sid] } });
  }, /M01: the component record carries no component version; the component protocol is missing or below its oldest supported launcher$/u);
  console.log('PASS the Windows update drill classifies elevations and judges U01 and M01 (charter W7a, W7b)');
};
/** Windows sandbox charter W7b: the drill's transitions across a chain, off any host. */
const updateDrillChain = async (): Promise<void> => {
  const sid = 'S-1-5-21-1-2-3-1001';
  const component = String.raw`C:\i\resources\windows-sandbox\win32-x64\tau-sandbox-component.exe`;
  const v1: WindowsSandboxLayout = { kind: 'v1', helper: String.raw`C:\i\tau-windows-sandbox.exe` };
  const split: WindowsSandboxLayout = { kind: 'component', launcher: String.raw`C:\i\l.exe`, component };
  const click = { startedAt: '2026-12-04T09:00:00.000Z', endedAt: '2026-12-04T09:02:00.000Z' };
  const migrated: WindowsMigrationObservation = {
    sid,
    legacyInstallBefore: true,
    planBefore: 'migrate',
    repair: click,
    planAfter: 'current',
    status: { installed: true, componentVersion: 5, protocol: 1, oldestSupportedLauncher: 1, persons: [sid] },
    v1AccountSid: 'S-1-5-21-1-2-3-1002',
    v1Account: 0,
    v1Profile: 0,
    programDataSandbox: false,
    v1FirewallRules: 0,
    v1WfpMentions: 0,
  };
  const observedRequest: WindowsElevatedStart = {
    recordId: 1,
    time: '2026-12-04T09:01:00.000Z',
    pid: 500,
    creatorPid: 300,
    image: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
    commandLine: `powershell.exe -Command "Start-Process -FilePath '${component}' -Verb RunAs"`,
    elevationType: 1,
    integrityRid: 12_288,
    reasons: ['runas-request'],
    attributed: true,
    root: true,
  };
  const observedSetup: WindowsElevatedStart = {
    ...observedRequest,
    recordId: 2,
    pid: 510,
    creatorPid: 500,
    image: component,
    commandLine: `"${component}" setup --for-user ${sid}`,
    reasons: ['sandbox-privileged'],
    root: false,
  };
  const chain = (
    options: Readonly<{
      layouts: readonly WindowsSandboxLayout[];
      elevated: ReadonlyArray<readonly WindowsElevatedStart[]>;
      repair?: () => Promise<void>;
    }>,
  ) => {
    const calls: string[] = [];
    const evidence = new Map<string, unknown>();
    let layout = 0;
    let installedAt = 0;
    let collected = 0;
    const drill = createWindowsUpdateDrill({
      layout: async () => {
        calls.push('layout');
        return options.layouts[++layout]!;
      },
      observeBaseline: async () => {
        const installed = options.layouts[installedAt++]!;
        calls.push(`baseline ${installed.kind}`);
        return installed.kind === 'v1'
          ? { kind: 'v1', v1AccountSid: migrated.v1AccountSid }
          : { kind: 'component', status: migrated.status };
      },
      startObserver: (pid) => {
        calls.push(`observe ${pid}`);
        return {
          recordId: 0,
          baseline: { elevationType: 1, integrityRid: 12_288 },
          tauPids: [pid],
          tauDirectories: [],
          startedAt: '',
          control: { pid: 1, marker: 'm' },
        };
      },
      collect: () => {
        calls.push('collect');
        return {
          baseline: { elevationType: 1, integrityRid: 12_288 },
          fromRecordId: 0,
          startedAt: '',
          endedAt: '',
          control: { pid: 1, recordId: 1, commandLine: true },
          starts: 3,
          elevated: options.elevated[collected++] ?? [],
        };
      },
      repair: async (repair) => {
        calls.push(`repair ${repair.v1AccountSid}`);
        await repair.repair();
        return migrated;
      },
      clickSetUp: async (stage, pid) => {
        calls.push(`click ${stage} ${pid}`);
        await options.repair?.();
        return { stage };
      },
      writeEvidence: async (name, value) => {
        evidence.set(name, value);
      },
    });
    const run = async () => {
      for (const [index, stage] of (['a', 'b', 'c'] as const).entries()) {
        // oxlint-disable-next-line no-await-in-loop -- The route runs its stages in order.
        await drill.beforeLaunch(stage, 100 + index);
        // oxlint-disable-next-line no-await-in-loop -- The route runs its stages in order.
        await drill.afterLaunch(stage, 100 + index);
      }
    };
    return { calls, evidence, run };
  };

  /* A v1 build at A and B, the component at C: A to B is not applicable, and B to C is still the first candidate. */
  const late = chain({ layouts: [v1, v1, split], elevated: [[], [observedRequest, observedSetup]] });
  await late.run();
  assert.deepEqual(late.calls, [
    'baseline v1',
    'observe 100',
    'layout',
    'collect',
    'baseline v1',
    'observe 101',
    'layout',
    `repair ${migrated.v1AccountSid}`,
    'click c 102',
    'collect',
  ]);
  assert.deepEqual(
    [...late.evidence.entries()].map(([name, value]) => [name, (value as { mode: string }).mode]),
    [
      ['qualification-update-drill-a-b.json', 'not-applicable'],
      ['qualification-update-drill-b-c.json', 'first-candidate'],
    ],
  );

  /* The first candidate at B, then the steady drill from B to C, where an elevation fails U01. */
  const first = chain({
    layouts: [v1, split, split],
    elevated: [[observedRequest, observedSetup], [{ ...observedRequest, time: '2026-12-04T09:30:00.000Z' }]],
  });
  await assert.rejects(first.run(), /U01: Tau started 1 elevated process\(es\) across the update/u);
  assert.deepEqual(
    [...first.evidence.keys()],
    ['qualification-update-drill-a-b.json', 'qualification-update-drill-b-c.json'],
  );

  /* A click that fails still leaves the window's classified starts, and the stage fails with the click's error. */
  const failed = chain({
    layouts: [v1, split, split],
    elevated: [[observedRequest, observedSetup]],
    repair: async () => {
      throw new Error('Set up did not settle');
    },
  });
  await assert.rejects(failed.run(), /^Error: Set up did not settle$/u);
  const failure = failed.evidence.get('qualification-update-drill-a-b.json') as {
    mode: string;
    failure: string;
    window: { elevated: unknown[] };
  };
  assert.equal(failure.mode, 'first-candidate');
  assert.equal(failure.failure, 'Set up did not settle');
  assert.equal(failure.window.elevated.length, 2);
  assert.equal(failed.calls.at(-1), 'collect');
  console.log("PASS the Windows update drill observes every update and keeps a failed repair's evidence (W7b)");
};
const ancestryAcrossPidReuse = (): void => {
  /* Run 47391349259, stage C: smss.exe (5716) had exited and a sandboxed Python worker took its id. */
  const records = [
    { pid: 6904, parent: 2200, command: 'Tau.exe', created: 300 },
    { pid: 8272, parent: 6904, command: 'Tau.exe --type=utility', created: 310 },
    { pid: 4528, parent: 8272, command: 'tau-sandbox-launcher.exe', created: 320 },
    { pid: 6140, parent: 4528, command: 'tau-sandbox-component.exe runner', created: 330 },
    { pid: 5716, parent: 6140, command: 'python.exe', created: 340 },
    { pid: 1404, parent: 5716, command: '', created: 10 },
    { pid: 6456, parent: 5716, command: 'winlogon.exe', created: 11 },
    { pid: 6568, parent: 6456, command: 'dwm.exe', created: 12 },
  ];
  const descendant = qualificationDescendants(records, 6904);
  assert.deepEqual(
    records.filter((record) => descendant(record.pid)).map((record) => record.pid),
    [8272, 4528, 6140, 5716],
  );
  /* A process older than the main process is never its child, even when it names the main process's id. */
  assert.equal(
    qualificationDescendants([...records, { pid: 7000, parent: 6904, command: 'x', created: 1 }], 6904)(7000),
    false,
  );
  /* Without creation times (`ps`), the walk follows parent ids as before. */
  const untimed = records.map(({ pid, parent, command }) => ({ pid, parent, command }));
  assert.equal(qualificationDescendants(untimed, 6904)(6568), true);
  assert.equal(qualificationDescendants(untimed, 6904)(5716), true);
};

const main = async (): Promise<void> => {
  ancestryAcrossPidReuse();
  await updateDrill();
  await updateDrillChain();
  {
    /* The hosted runner sets the sandbox up before Build123d (run 44709543167 timed out on its kernel option). */
    const installationPath = String.raw`C:\Users\runner\AppData\Local\Programs\tau-q`;
    const helper = win32.join(installationPath, 'resources', 'windows-sandbox', 'win32-x64', 'tau-windows-sandbox.exe');
    const calls: Array<readonly [string, readonly string[], number]> = [];
    const answers = (status: string) => (file: string, arguments_: readonly string[], timeoutMilliseconds: number) => {
      calls.push([file, arguments_, timeoutMilliseconds]);
      if (file.endsWith('whoami.exe')) {
        return {
          status: 0,
          stdout: '"runner\\me","S-1-5-21-1-2-3-1001"\r\n',
          stderr: '',
        };
      }
      return arguments_[0] === 'setup'
        ? { status: 0, stdout: '{}', stderr: '' }
        : { status: 0, stdout: status, stderr: '' };
    };
    setUpWindowsQualificationSandbox(installationPath, {
      systemRoot: String.raw`C:\Windows`,
      run: answers('{"installed":true}'),
    });
    assert.deepEqual(calls, [
      [String.raw`C:\Windows\System32\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], 10_000],
      [helper, ['setup', '--for-user', 'S-1-5-21-1-2-3-1001'], 600_000],
      [helper, ['status', '--quick'], 10_000],
    ]);
    assert.throws(() => {
      setUpWindowsQualificationSandbox(installationPath, {
        systemRoot: 'C:/W',
        run: answers('{"installed":false}'),
      });
    }, /does not read installed/u);
    assert.throws(() => {
      setUpWindowsQualificationSandbox(installationPath, {
        systemRoot: 'C:/W',
        run: () => ({ status: 1, stdout: '', stderr: 'Access is denied.' }),
      });
    }, /account lookup failed: 1 Access is denied/u);
  }
  {
    /* Run 44537033055: the 52-character `tau-qualification-<uuid>` directory put sharp's addon at 278 characters, and
     * its kernel host failed with ERR_DLOPEN_FAILED on the runner alone. */
    const nonce = '989d781b-b4e9-4c7c-930f-aa671cc355e4';
    const localAppData = String.raw`C:\Users\runneradmin\AppData\Local`;
    const directory = windowsQualificationInstallationPath(localAppData, nonce);
    assert.equal(directory, String.raw`C:\Users\runneradmin\AppData\Local\Programs\tau-q-989d781b`);
    const sharp = String.raw`resources\app.asar.unpacked\node_modules\@gltf-transform\functions\node_modules\ndarray-pixels\node_modules\sharp\node_modules\@img\sharp-win32-x64\lib`;
    /* No longer than the installer's default directory, so the runner meets MAX_PATH wherever a person's install does. */
    assert.ok(win32.basename(directory).length <= 'Tau Staging'.length + 3);
    for (const file of ['sharp-win32-x64-0.35.5.node', 'libvips-cpp-8.18.7.dll', 'libvips-42.dll']) {
      assert.ok(win32.join(directory, sharp, file).length < 260, file);
    }
    assert.notEqual(windowsQualificationInstallationPath(localAppData, randomUUID()), directory);
    assert.throws(() => windowsQualificationInstallationPath('AppData', nonce), /absolute LOCALAPPDATA/u);
    assert.throws(() => windowsQualificationInstallationPath(localAppData, '../x'), /UUID nonce/u);
    console.log('PASS the Windows install directory keeps shipped native addons within MAX_PATH');
  }
  const consumer = {
    runner: 'stock-windows',
    identity: 'a'.repeat(64),
    osVersion: 'Microsoft Windows 11 Pro 10.0.26100',
    productType: 1,
    build: 26_100,
    nativeMachine: 34_404,
    processMachine: 0,
    elevated: 0,
    elevationType: 1,
    administrator: false,
    uacEnabled: 1,
    defender: { service: true, antivirus: true, realTime: true, mode: 'Normal' },
    existing: [],
  };
  assert.deepEqual(assertWindowsConsumerHost(consumer), consumer);
  for (const change of [
    { nativeMachine: 43_620 },
    { processMachine: 34_404 },
    { elevationType: 3 },
    { elevationType: 2 },
    { administrator: true },
    { elevated: 1 },
    { productType: 3 },
    { build: 19_045 },
    { osVersion: 'Microsoft Windows Server 2025' },
    { uacEnabled: 0 },
    { uacEnabled: null },
    { defender: null },
    { defender: { ...consumer.defender, realTime: false } },
    { defender: { ...consumer.defender, mode: 'Passive' } },
    { existing: ['prior-profile'] },
  ]) {
    assert.throws(() => assertWindowsConsumerHost({ ...consumer, ...change }));
  }
  const binding = {
    nonce: '123e4567-e89b-42d3-a456-426614174000',
    hostSha256: windowsConsumerHostDigest(consumer),
    stage: 'initial',
    artifactSha256: 'b'.repeat(64),
    requestedAt: 1000,
  } as const;
  const manual = {
    ...binding,
    observedAt: 1100,
    observer: 'operator',
    launchedFrom: 'explorer',
    defaultDestination: true,
    freshCapturesForRequest: true,
    smartScreen: { checkAppsAndFiles: 'enabled', result: 'not-shown', publisher: null },
    uac: 'not-shown',
    installer: 'completed',
    screenshots: [
      { kind: 'security-settings', name: 'security.png', capturedAt: 1050, sha256: 'c'.repeat(64), size: 10 },
      { kind: 'installer-result', name: 'installed.png', capturedAt: 1050, sha256: 'd'.repeat(64), size: 10 },
    ],
  };
  assert.deepEqual(assertWindowsConsumerManual(manual, binding, 'Publisher'), manual);
  for (const change of [
    { nonce: '123e4567-e89b-42d3-a456-426614174001' },
    { hostSha256: 'e'.repeat(64) },
    { stage: 'reinstall' },
    { artifactSha256: 'e'.repeat(64) },
    { observedAt: 999 },
    { screenshots: manual.screenshots.map((entry) => ({ ...entry, capturedAt: 999 })) },
    { freshCapturesForRequest: false },
    { defaultDestination: false },
    { screenshots: [] },
    { installer: 'unknown' },
    { uac: 'credentials-requested' },
    { smartScreen: { ...manual.smartScreen, checkAppsAndFiles: 'unknown' } },
    { smartScreen: { ...manual.smartScreen, result: 'blocked' } },
    { smartScreen: { ...manual.smartScreen, result: 'warning-approved', publisher: 'Other' } },
  ]) {
    assert.throws(() => assertWindowsConsumerManual({ ...manual, ...change }, binding, 'Publisher'));
  }
  // Exact desktopManifestFields production contract omits channel and false environmentOverrides.
  const packageMetadata = {
    version: '1.0.1',
    tauDesktop: { sourceCommit: 'a'.repeat(40), releaseTag: 'desktop@0.1.0' },
  };
  assert.equal(windowsQualificationPackageSchema.parse(packageMetadata).tauDesktop.channel, 'production');
  assert.equal(
    windowsQualificationPackageSchema.parse({
      ...packageMetadata,
      tauDesktop: { ...packageMetadata.tauDesktop, channel: 'staging' },
    }).tauDesktop.channel,
    'staging',
  );
  assert.throws(() => {
    windowsQualificationPackageSchema.parse({
      ...packageMetadata,
      tauDesktop: { ...packageMetadata.tauDesktop, environmentOverrides: true },
    });
  });
  assert.throws(() => {
    windowsQualificationPackageSchema.parse({
      ...packageMetadata,
      tauDesktop: { ...packageMetadata.tauDesktop, channel: 'unknown' },
    });
  });

  const root = await realpath(await mkdtemp(join(tmpdir(), 'tau-windows-admission-')));
  const originalGuard = process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'];
  delete process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'];
  try {
    const installationPath = join(root, 'removed-installation');
    const uninstaller = 'Uninstall Tau Staging.exe';
    const remainder = Buffer.from('inert owned uninstaller');
    const cleanup = { installationPath, uninstaller, sha256: createHash('sha256').update(remainder).digest('hex') };
    await removeWindowsUninstallerRemainder(cleanup);
    await mkdir(installationPath);
    await writeFile(join(installationPath, uninstaller), remainder);
    const retainedProfile = join(root, 'retained-profile');
    await writeFile(retainedProfile, 'preserved user bytes');
    /* oxlint-disable no-await-in-loop -- Mutate and inspect the same installation fixture in lifecycle order. */
    for (const name of ['Tau.exe', 'unexpected-project']) {
      await writeFile(join(installationPath, name), 'never delete');
      await assert.rejects(removeWindowsUninstallerRemainder(cleanup), /unexpected installation contents/u);
      assert.equal(await readFile(join(installationPath, name), 'utf8'), 'never delete');
      assert.deepEqual(await readFile(join(installationPath, uninstaller)), remainder);
      await rm(join(installationPath, name));
    }
    /* oxlint-enable no-await-in-loop */
    await writeFile(join(installationPath, uninstaller), 'changed');
    await assert.rejects(removeWindowsUninstallerRemainder(cleanup), /remainder bytes changed/u);
    await writeFile(join(installationPath, uninstaller), remainder);
    await removeWindowsUninstallerRemainder(cleanup);
    await removeWindowsUninstallerRemainder(cleanup);
    assert.equal(await readFile(retainedProfile, 'utf8'), 'preserved user bytes');
    await assert.rejects(readFile(join(installationPath, uninstaller)), { code: 'ENOENT' });
    await mkdir(installationPath);
    await removeWindowsUninstallerRemainder(cleanup);
    await symlink(root, installationPath, 'junction');
    await assert.rejects(removeWindowsUninstallerRemainder(cleanup), /path redirects/u);
    await rm(installationPath);
    if (process.platform !== 'win32') {
      await mkdir(installationPath);
      await symlink(retainedProfile, join(installationPath, uninstaller));
      await assert.rejects(removeWindowsUninstallerRemainder(cleanup), /canonical regular file/u);
      assert.equal(await readFile(retainedProfile, 'utf8'), 'preserved user bytes');
      await rm(installationPath, { recursive: true });
    }
    const responsePath = join(root, 'response.json');
    /* oxlint-disable no-await-in-loop -- Exercise successive writes to the same operator response path. */
    for (const partial of [undefined, '{"nonce":']) {
      if (partial !== undefined) {
        await writeFile(responsePath, partial);
      }
      const pending = readWindowsConsumerResponse(responsePath, Date.now() + 5000);
      const writer = (async () => {
        await wait(25);
        await writeFile(responsePath, JSON.stringify(manual));
      })();
      try {
        assert.deepEqual(assertWindowsConsumerManual(await pending, binding, 'Publisher'), manual);
      } finally {
        await writer;
      }
    }
    /* oxlint-enable no-await-in-loop */
    await writeFile(responsePath, JSON.stringify({ ...manual, nonce: '123e4567-e89b-42d3-a456-426614174001' }));
    const wrongBinding = await readWindowsConsumerResponse(responsePath, Date.now() + 5000);
    assert.throws(() => assertWindowsConsumerManual(wrongBinding, binding, 'Publisher'));
    await writeFile(responsePath, '{}');
    assert.deepEqual(await readWindowsConsumerResponse(responsePath, Date.now() + 5000), {});
    await writeFile(responsePath, '{');
    await assert.rejects(readWindowsConsumerResponse(responsePath, Date.now() + 20), /deadline expired/u);
    await rm(responsePath);
    await assert.rejects(readWindowsConsumerResponse(responsePath, Date.now() + 20), /deadline expired/u);
    await mkdir(responsePath);
    await assert.rejects(
      readWindowsConsumerResponse(responsePath, Date.now() + 5000),
      (error: unknown) =>
        error instanceof Error && 'code' in error && ['EISDIR', 'EPERM', 'EACCES'].includes(String(error.code)),
    );
    const programs = join(root, 'missing-programs');
    assert.equal(await admitWindowsConsumerDestination(programs, false), join(programs, 'tau-desktop'));
    await assert.rejects(admitWindowsConsumerDestination(programs, true), /retained installer/u);
    await mkdir(join(programs, 'tau-desktop'), { recursive: true });
    await assert.rejects(admitWindowsConsumerDestination(programs, false), /destination exists/u);
    await symlink(programs, join(root, 'redirect'), 'dir');
    await rm(join(programs, 'tau-desktop'), { recursive: true });
    await assert.rejects(admitWindowsConsumerDestination(join(root, 'redirect'), false), /parent redirects/u);
    assert.throws(
      () => createWindowsQualificationDriver({ mode: 'fixture', installationPath: join(root, 'installed') }),
      QualificationUnavailable,
    );
    const bytes = Buffer.from('explicit inert fixture, never executed');
    const name = 'Tau-win32-x64.exe';
    const path = join(root, name);
    await writeFile(path, bytes);
    const manifest = parseDesktopArtifactManifest({
      schemaVersion: 1,
      tag: 'desktop-staging@0.1.0-staging.1',
      channel: 'staging',
      version: '1.0.1',
      sourceCommit: 'a'.repeat(40),
      artifacts: [
        {
          target: 'win32-x64',
          kind: 'windows-nsis',
          name,
          format: 'exe',
          roles: ['installer', 'update'],
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sha512: createHash('sha512').update(bytes).digest('base64'),
        },
      ],
    });
    const candidate = { manifest, artifactDirectory: root, route: 'windows-nsis' } as const;
    const lifecycle = createQualificationReinstallGuard();
    const retained = [{ path: 'project', sha256: 'a'.repeat(64) }];
    assert.throws(() => {
      lifecycle.admit(candidate, retained);
    }, /own completed removal/u);
    lifecycle.installed();
    lifecycle.observed(candidate);
    assert.throws(() => {
      lifecycle.admit(candidate, retained);
    }, /own completed removal/u);
    lifecycle.removed(retained);
    assert.throws(() => {
      lifecycle.admit({ ...candidate, manifest: { ...manifest, sourceCommit: 'b'.repeat(40) } }, retained);
    }, /exact last observed candidate/u);
    assert.throws(() => {
      lifecycle.admit(candidate, []);
    }, /preserved files/u);
    lifecycle.admit(candidate, retained);
    assert.throws(() => {
      lifecycle.admit(candidate, retained);
    }, /own completed removal/u);
    assert.equal(await verifyWindowsQualificationArtifact(candidate), path);
    await writeFile(path, Buffer.alloc(bytes.length, 1));
    await assert.rejects(verifyWindowsQualificationArtifact(candidate), /bytes differ/u);
    await writeFile(path, bytes.subarray(1));
    await assert.rejects(verifyWindowsQualificationArtifact(candidate), /bytes differ/u);
    await assert.rejects(
      verifyWindowsQualificationArtifact({ ...candidate, route: 'linux-appimage' }),
      /Wrong Windows/u,
    );
    if (process.platform !== 'win32') {
      const target = join(root, 'elsewhere');
      await writeFile(target, bytes);
      await rm(path);
      await symlink(target, path);
      await assert.rejects(verifyWindowsQualificationArtifact(candidate), /canonical regular/u);
    }
    console.log(
      'PASS Windows driver guard and real installer-byte tamper/route/path refusal; native install/security execution remains a separate qualification',
    );
  } finally {
    if (originalGuard === undefined) {
      delete process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'];
    } else {
      process.env['TAU_QUALIFICATION_DISPOSABLE_HOST'] = originalGuard;
    }
    await rm(root, { recursive: true, force: true });
  }
};
try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
