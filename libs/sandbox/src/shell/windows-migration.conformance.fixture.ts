/**
 * M01 and M02, the WIN-X64 conformance rows of migrating a v1 install (Windows sandbox target state, W6, "Migration for
 * existing installs"). A helper from before the launcher protocol installed one shared `TauSandbox` account, its
 * profile, firewall rules and WFP filters scoped to that account, and `%ProgramData%\Tau\Sandbox`. One `setup` of
 * this component converts it: the person gets their own account and the v2 record, the rules and filters name the
 * group, and the v1 account, profile and folder go, the folder only when it is a real folder Administrators or SYSTEM
 * own.
 *
 * A v1 install exists only before this component's first setup, so the elevated step of
 * `libs/sandbox/scripts/shell-conformance-windows.ps1` runs both cases with the helper built from c192af5388, before its
 * provisioning drill, and writes what happened to `%ProgramFiles%\TauShellConformance\out\migration.json` without judging it:
 * the machine state as an administrator reads it, and the person's own view (their installer's `plan` and their app's
 * full `status`), before and after. These rows decide, reading `status` through the app's own state reader.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readWindowsNativeSandboxState } from '#native-sandbox-windows.js';
import type { WindowsSandboxStateReading } from '#native-sandbox-windows.js';

type LegacyState = Readonly<{
  account?: string;
  profilePresent: boolean;
  groupSid?: string;
  folder: Readonly<{ exists: boolean; owner?: string; files: Readonly<Record<string, string>> }>;
  rules: Readonly<Record<string, string>>;
  wfpDumped: boolean;
  wfpAccountSid: number;
  wfpGroupSid: number;
}>;

type PersonView = Readonly<{
  sid: string;
  plan: string;
  planExit: number;
  status: string;
  statusExit: number;
  statusError: string;
}>;

type MigrationCase = Readonly<{
  person: string;
  foreignOwned: boolean;
  v1Exit: number;
  v1Output: string;
  before: LegacyState;
  personBefore: PersonView;
  setupExit: number;
  setupOutput: string;
  after: LegacyState;
  personAfter: PersonView;
}>;

type SetupAnswer = Readonly<{
  version?: number;
  persons?: ReadonlyArray<Readonly<{ sid: string; account: string; accountSid: string }>>;
  migrated?: Readonly<{
    account: Readonly<{ name: string; state: string }>;
    folder: Readonly<{ path?: string; state: string; reason?: string; record?: Readonly<Record<string, unknown>> }>;
  }>;
}>;

/* Written by the elevated step under the payload's administrator-only folder, where the standard user can only read. */
const drillPath =
  process.env['TAU_SHELL_CONFORMANCE_MIGRATION'] ??
  join(process.env['ProgramFiles'] ?? String.raw`C:\Program Files`, 'TauShellConformance', 'out', 'migration.json');

/** The four firewall rules v1 and v2 both install, by name: a lookup that misses one fails the row. */
const ruleNames = [
  'tau_sandbox_block_inbound',
  'tau_sandbox_block_loopback_tcp',
  'tau_sandbox_block_loopback_udp',
  'tau_sandbox_block_outbound',
];

const migrationCase = (id: 'M01' | 'M02'): MigrationCase => {
  assert.ok(existsSync(drillPath), `no migration drill at ${drillPath}; the elevated setup step writes it`);
  /* PowerShell writes an absent value as `null`; read it as absent. */
  const drill = JSON.parse(readFileSync(drillPath, 'utf8').replace(/^\uFEFF/u, ''), (_key, value: unknown) =>
    value === null ? undefined : value,
  ) as Record<string, MigrationCase>;
  const found = drill[id];
  assert.ok(found !== undefined, `the migration drill has no case ${id}`);
  return found;
};

/** `TauSandbox_` and the first eight hex digits of the SHA-256 of the SID's string form (`install::account_name`). */
const accountOf = (sid: string): string =>
  `TauSandbox_${createHash('sha256').update(sid, 'utf8').digest('hex').slice(0, 8)}`;

/** The JSON line of `setup`'s answer; its standard error is around it. */
const setupAnswer = (output: string): SetupAnswer => {
  const line = output.split(/\r?\n/u).find((text) => text.trimStart().startsWith('{'));
  assert.ok(line !== undefined, `setup printed no record: ${output}`);
  return JSON.parse(line) as SetupAnswer;
};

/**
 * The state the app reads from the person's full `status`, through its own reader: the captured answer stands in for
 * the launcher.
 */
const stateOf = async (view: PersonView): Promise<WindowsSandboxStateReading> => {
  assert.equal(view.statusExit, 0, `the launcher's status as the person failed: ${view.statusError}`);
  const environment: NodeJS.ProcessEnv = { ...process.env };
  environment['TAU_CAPTURED_STATUS'] = view.status;
  return readWindowsNativeSandboxState(
    {
      helperPath: 'status-as-captured',
      journalDirectory: 'unused',
      spawnHelper: () =>
        spawn(process.execPath, ['-e', 'process.stdout.write(process.env.TAU_CAPTURED_STATUS ?? "")'], {
          env: environment,
          windowsHide: true,
        }),
    },
    { full: true },
  );
};

/** Before conversion: a v1 install for the person, which their plan and their app both read as a migration. */
const assertV1Installed = async (drill: MigrationCase): Promise<void> => {
  const context = JSON.stringify({ before: drill.before, v1Output: drill.v1Output });
  assert.equal(drill.v1Exit, 0, context);
  const { before } = drill;
  assert.ok(before.account !== undefined, context);
  assert.equal(before.profilePresent, true, context);
  assert.equal(before.folder.exists, true, context);
  assert.ok(String.raw`\install.json` in before.folder.files, context);
  /* The v1 fence names the v1 account; the dump is seen to name it, so its absence afterwards means something. */
  assert.deepEqual(Object.keys(before.rules).toSorted(), ruleNames, context);
  for (const users of Object.values(before.rules)) {
    assert.ok(users.includes(before.account), context);
  }
  assert.equal(before.wfpDumped, true, context);
  assert.ok(before.wfpAccountSid > 0, context);
  assert.equal(drill.personBefore.planExit, 0, JSON.stringify(drill.personBefore));
  assert.equal(drill.personBefore.plan, 'migrate', JSON.stringify(drill.personBefore));
  const reading = await stateOf(drill.personBefore);
  assert.equal(reading.state, 'needs-repair', JSON.stringify(reading));
  assert.match(reading.reason, /^migrate: /u);
};

/**
 * After the one setup: the person is served by their own account, ready, and nothing of the v1 account remains: no
 * account, no profile, no rule or WFP filter naming it. Answers setup's report of what it removed.
 */
const assertConverted = async (drill: MigrationCase): Promise<NonNullable<SetupAnswer['migrated']>> => {
  const context = JSON.stringify({ setupOutput: drill.setupOutput, after: drill.after });
  assert.equal(drill.setupExit, 0, context);
  const answer = setupAnswer(drill.setupOutput);
  assert.equal(answer.version, 2, context);
  const person = answer.persons?.find((entry) => entry.sid === drill.person);
  assert.ok(person !== undefined, context);
  assert.equal(person.account, accountOf(drill.person), context);
  assert.ok(answer.migrated !== undefined, context);
  assert.deepEqual(answer.migrated.account, { name: 'TauSandbox', state: 'removed' }, context);

  const { after } = drill;
  const v1Account = drill.before.account;
  assert.equal(after.account, undefined, context);
  assert.equal(after.profilePresent, false, context);
  assert.ok(v1Account !== undefined && after.groupSid !== undefined, context);
  assert.deepEqual(Object.keys(after.rules).toSorted(), ruleNames, context);
  for (const users of Object.values(after.rules)) {
    assert.ok(!users.includes(v1Account), context);
    assert.ok(users.includes(after.groupSid), context);
  }
  assert.equal(after.wfpDumped, true, context);
  assert.equal(after.wfpAccountSid, 0, context);
  assert.ok(after.wfpGroupSid > 0, context);

  assert.equal(drill.personAfter.planExit, 0, JSON.stringify(drill.personAfter));
  assert.equal(drill.personAfter.plan, 'current', JSON.stringify(drill.personAfter));
  const reading = await stateOf(drill.personAfter);
  assert.equal(reading.state, 'ready', JSON.stringify({ reading, status: drill.personAfter.status }));
  return answer.migrated;
};

/** M01: a v1 install reaches `ready` after one setup, and nothing of it is left. */
const migrationConformance = async (): Promise<void> => {
  const drill = migrationCase('M01');
  await assertV1Installed(drill);
  const migrated = await assertConverted(drill);
  const context = JSON.stringify({ migrated, after: drill.after });
  assert.equal(migrated.folder.state, 'removed', context);
  assert.equal(migrated.folder.record?.['forUser'], drill.person, context);
  assert.equal(drill.after.folder.exists, false, context);
};

/**
 * M02: the v1 folder is someone else's (a standard user owns it, as a squat would): migration leaves it exactly as it
 * was, says so, and still reaches `ready`.
 */
const foreignFolderConformance = async (): Promise<void> => {
  const drill = migrationCase('M02');
  assert.equal(drill.foreignOwned, true);
  assert.notEqual(drill.before.folder.owner, undefined);
  assert.ok(
    !['S-1-5-32-544', 'S-1-5-18'].includes(drill.before.folder.owner ?? ''),
    `the harness did not hand the v1 folder to the standard user: ${String(drill.before.folder.owner)}`,
  );
  await assertV1Installed(drill);
  const migrated = await assertConverted(drill);
  const context = JSON.stringify({ migrated, setupOutput: drill.setupOutput, after: drill.after });
  assert.equal(migrated.folder.state, 'left', context);
  assert.match(migrated.folder.reason ?? '', /owned by S-1-5-21-/u, context);
  assert.equal(migrated.folder.record, undefined, `a record in a folder setup does not trust was read: ${context}`);
  assert.match(drill.setupOutput, /the v1 install folder was left in place/u, context);
  assert.equal(drill.after.folder.exists, true, context);
  assert.equal(drill.after.folder.owner, drill.before.folder.owner, context);
  assert.deepEqual(drill.after.folder.files, drill.before.folder.files, context);
};

/**
 * The migration rows, as `[id, title, body]`, for the conformance suite to register.
 *
 * @returns M01 and M02.
 */
export const migrationRows = (): ReadonlyArray<readonly [string, string, () => Promise<void>]> => [
  [
    'M01',
    'a v1 install reaches ready after one setup, with no TauSandbox account or profile, no v1 rule or filter and no ProgramData folder left',
    migrationConformance,
  ],
  [
    'M02',
    'a v1 folder that is not a real administrator-owned folder is left as it was and said so, and migration still reaches ready',
    foreignFolderConformance,
  ],
];
