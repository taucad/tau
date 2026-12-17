/**
 * Project identity blueprint, Discovery classification: one case per row of the classification table, then the
 * guards around it (a probe that does not read vacant, an ambiguous move, the binding-repair restatement) and the
 * byte-copy detection registration compares (F8, OQ20).
 */
import { describe, expect, it } from 'vitest';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { projectToManifest } from '@taucad/types';
import type { ProjectLocator, ProjectRootDiscoveryStatus } from '@taucad/filesystem';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { LibraryDiscoveryEntry } from '#types/library-discovery.types.js';
import { copiedFolderKey } from '@taucad/files-ui/filesystem/working-copy-row';
import {
  copyEvidenceFiles,
  detectByteCopy,
  readCopyEvidence,
  reconcileWorkingCopies,
  rowsToProbe,
} from '#runtime/working-copy-reconciliation.js';
import type { CopyEvidence, ReconcileInput, RowProbe } from '#runtime/working-copy-reconciliation.js';
import { heldCopiesInFolder } from '#runtime/held-copy-folder.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const id = (letter: string): ProjectId => projectIdSchema.parse(`proj_${letter.repeat(21)}`);
const key = (letter: string): WorkingCopyId => workingCopyIdSchema.parse(`wc_${letter.repeat(21)}`);
const projectP = id('p');
const projectQ = id('q');
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });

/* Two roots: Home (`opfs`) and a connected folder (`webaccess:` and its workspace id). */
const at = (directory: string, root: 'home' | 'folder' = 'home'): ProjectLocator =>
  root === 'home'
    ? { backend: 'opfs', storageRootKey: 'opfs', relativeDirectory: directory }
    : {
        backend: 'webaccess',
        storageRootKey: `webaccess:${testWorkspaceId('w1')}`,
        workspaceId: testWorkspaceId('w1'),
        relativeDirectory: directory,
      };

// oxlint-disable-next-line eslint/max-params -- a classification table's row reads as positional columns.
const row = (
  workingCopyId: WorkingCopyId,
  projectId: ProjectId,
  directory: string,
  root: 'home' | 'folder' | 'away' | 'gone-workspace' = 'home',
  extra: Partial<
    Pick<WorkingCopyRow, 'origin' | 'recordDevices' | 'cloudRemote' | 'unsyncedAtClose' | 'cloudHeld' | 'separating'>
  > = {},
): WorkingCopyRow => {
  const keys = { workingCopyId, projectId, origin: 'discovered' } as const;
  const fixture: WorkingCopyRow =
    root === 'home'
      ? { backend: 'opfs', providerBasePath: directory, ...keys, ...extra }
      : {
          backend: 'webaccess',
          workspaceId:
            root === 'folder' ? testWorkspaceId('w1') : root === 'away' ? testWorkspaceId('w2') : testWorkspaceId('w9'),
          providerBasePath: directory,
          ...keys,
          ...extra,
        };
  return fixture;
};

const valid = (projectId: ProjectId, locator: ProjectLocator): LibraryDiscoveryEntry => ({
  status: 'valid',
  projectId,
  manifest,
  locator,
});

const rootKeyOf = (copy: WorkingCopyRow): string | undefined =>
  copy.backend === 'webaccess' ? `webaccess:${copy.workspaceId}` : copy.backend === 'memory' ? undefined : copy.backend;

const input = (
  rows: readonly WorkingCopyRow[],
  entries: readonly LibraryDiscoveryEntry[],
  options: Partial<
    Readonly<{
      probes: Readonly<Record<string, RowProbe>>;
      statuses: Readonly<Record<string, ProjectRootDiscoveryStatus['status']>>;
      evidence: ReadonlyMap<string, CopyEvidence>;
    }>
  > = {},
): ReconcileInput => ({
  rows,
  entries,
  rootStatuses: new Map(
    Object.entries({
      opfs: 'complete',
      [`webaccess:${testWorkspaceId('w1')}`]: 'complete',
      [`webaccess:${testWorkspaceId('w2')}`]: 'inaccessible',
      ...options.statuses,
    }),
  ),
  knownWorkspaces: new Set([testWorkspaceId('w1'), testWorkspaceId('w2')]),
  quarantined: new Set(),
  rootKeyOf,
  probes: new Map(
    Object.entries(options.probes ?? {}).map(([copy, probe]) => [workingCopyIdSchema.parse(copy), probe]),
  ),
  evidence: options.evidence ?? new Map(),
});

/** What a reconciliation decided, in a form one table row can state. */
const decided = (
  reconciliation: ReturnType<typeof reconcileWorkingCopies>,
): Readonly<{ known: string[]; repoint: string[]; register: string[]; drop: string[]; blocked: string[] }> => ({
  known: reconciliation.known.map(({ row: copy }) => copy.workingCopyId),
  repoint: reconciliation.repoints.map(
    ({ row: copy, entry }) => `${copy.workingCopyId}->${entry.locator.relativeDirectory}`,
  ),
  register: reconciliation.registrations.map(({ entry }) => entry.locator.relativeDirectory),
  drop: reconciliation.drops.map(({ row: copy, reason }) => `${copy.workingCopyId}:${reason}`),
  blocked: reconciliation.blocked.map((entry) => entry.locator.relativeDirectory),
});

const none = { known: [], repoint: [], register: [], drop: [], blocked: [] };

describe('reconcileWorkingCopies: the classification table, one case per row', () => {
  it.each([
    {
      observation: 'a row names D and holds P: a known working copy',
      rows: [row(key('a'), projectP, 'd')],
      entries: [valid(projectP, at('d'))],
      probes: {},
      expected: { ...none, known: [key('a')] },
    },
    {
      observation: 'a row names D and holds another id: drop that row and its device state, register D',
      rows: [row(key('a'), projectQ, 'd')],
      entries: [valid(projectP, at('d'))],
      probes: { [key('a')]: 'vacant' },
      expected: { ...none, drop: [`${key('a')}:identity-changed`], register: ['d'] },
    },
    {
      observation: 'no row names D, one row for P names a vacant place, D the only new copy: re-point it',
      rows: [row(key('a'), projectP, 'old')],
      entries: [valid(projectP, at('new'))],
      probes: { [key('a')]: 'vacant' },
      expected: { ...none, repoint: [`${key('a')}->new`] },
    },
    {
      observation: 'no row names D, any other case: another working copy, registered',
      rows: [row(key('a'), projectP, 'd')],
      entries: [valid(projectP, at('d')), valid(projectP, at('copy', 'folder'))],
      probes: {},
      expected: { ...none, known: [key('a')], register: ['copy'] },
    },
    {
      observation: 'a row names a vacant place in a complete root and nothing re-pointed it: the copy is gone',
      rows: [row(key('a'), projectP, 'd')],
      entries: [],
      probes: { [key('a')]: 'vacant' },
      expected: { ...none, drop: [`${key('a')}:gone`] },
    },
    {
      observation: "a row's root is not completely scanned: kept, never re-pointed, still held",
      rows: [row(key('a'), projectP, 'd', 'away')],
      entries: [valid(projectP, at('elsewhere'))],
      probes: {},
      expected: { ...none, register: ['elsewhere'] },
    },
    {
      observation: "a row's root is no longer a root (dangling): the move rule re-points it",
      rows: [row(key('a'), projectP, 'd', 'gone-workspace')],
      entries: [valid(projectP, at('d', 'folder'))],
      probes: {},
      expected: { ...none, repoint: [`${key('a')}->d`] },
    },
    {
      observation: 'a dangling row nothing claims: deleted with its device state',
      rows: [row(key('a'), projectP, 'd', 'gone-workspace')],
      entries: [],
      probes: {},
      expected: { ...none, drop: [`${key('a')}:dangling`] },
    },
  ])('$observation', ({ rows, entries, probes, expected }) => {
    expect(
      decided(reconcileWorkingCopies(input(rows, entries, { probes: probes as Record<string, RowProbe> }))),
    ).toEqual(expected);
  });
});

describe('reconcileWorkingCopies: storage decides, the pass only nominates', () => {
  it('should keep a row whose place a probe does not read vacant, however the pass read it', () => {
    for (const probe of ['held', 'unknown'] as const) {
      const result = reconcileWorkingCopies(
        input([row(key('a'), projectP, 'd')], [], { probes: { [key('a')]: probe } }),
      );

      expect(decided(result)).toEqual(none);
    }
  });

  it('should keep a row whose place the pass saw holding another id until a probe reads it vacant, and list neither', () => {
    const result = reconcileWorkingCopies(
      input([row(key('a'), projectQ, 'd')], [valid(projectP, at('d'))], { probes: { [key('a')]: 'unknown' } }),
    );

    expect(decided(result)).toEqual({ ...none, blocked: ['d'] });
  });

  it('should never re-point a row whose place is unproven: the new directory is registered beside it', () => {
    const result = reconcileWorkingCopies(
      input([row(key('a'), projectP, 'old')], [valid(projectP, at('new'))], { probes: { [key('a')]: 'unknown' } }),
    );

    expect(decided(result)).toEqual({ ...none, register: ['new'] });
  });

  it('should keep a row whose place holds an unreadable directory, and probe nothing for it', () => {
    const entries: LibraryDiscoveryEntry[] = [
      { status: 'invalid', locator: at('d'), issue: { code: 'manifest-missing' } },
    ];
    const rows = [row(key('a'), projectP, 'd')];

    expect(rowsToProbe(input(rows, entries))).toEqual([]);
    expect(decided(reconcileWorkingCopies(input(rows, entries)))).toEqual(none);
  });

  it('should know a row whose own place the pass read holding its id, whatever its root reported', () => {
    const result = reconcileWorkingCopies(
      input([row(key('a'), projectP, 'd')], [valid(projectP, at('d'))], { statuses: { opfs: 'inaccessible' } }),
    );

    expect(decided(result)).toEqual({ ...none, known: [key('a')] });
  });

  it('should never register a second row for a directory a kept row names on a root not completely scanned', () => {
    const result = reconcileWorkingCopies(
      input([row(key('a'), projectQ, 'd')], [valid(projectP, at('d'))], { statuses: { opfs: 'inaccessible' } }),
    );

    expect(decided(result)).toEqual({ ...none, blocked: ['d'] });
  });

  it('should probe only rows whose place in a complete root does not show their id', () => {
    const rows = [row(key('a'), projectP, 'd'), row(key('b'), projectP, 'gone'), row(key('c'), projectP, 'x', 'away')];

    expect(rowsToProbe(input(rows, [valid(projectP, at('d'))])).map((copy) => copy.workingCopyId)).toEqual([key('b')]);
  });
});

describe('reconcileWorkingCopies: a separation under way (W9, OQ22)', () => {
  it('should keep a separating row whose directory a pass reads under the new id, listing it and probing nothing', () => {
    const separating = { ...row(key('a'), projectP, 'd'), separating: { projectId: projectQ } };
    const entries = [valid(projectQ, at('d'))];

    expect(rowsToProbe(input([separating], entries))).toEqual([]);
    const result = reconcileWorkingCopies(input([separating], entries, { probes: { [key('a')]: 'vacant' } }));

    expect(result.drops).toEqual([]);
    expect(result.registrations).toEqual([]);
    expect(result.known.map(({ row: known }) => known.workingCopyId)).toEqual([key('a')]);
  });

  it('should keep a separating row whose identity write has not landed yet', () => {
    const separating = { ...row(key('a'), projectP, 'd'), separating: { projectId: projectQ } };

    const result = reconcileWorkingCopies(input([separating], [valid(projectP, at('d'))]));

    expect(result.known.map(({ row: known }) => known.workingCopyId)).toEqual([key('a')]);
  });

  /* W10 review: an undo of a separation is under way until its record goes, the directory still naming the new id. */
  it('should keep a row undoing a separation whose directory a pass still reads under the new id', () => {
    const undoing = { ...row(key('a'), projectP, 'd'), rollingBack: { projectId: projectQ } };
    const entries = [valid(projectQ, at('d'))];

    const result = reconcileWorkingCopies(input([undoing], entries, { probes: { [key('a')]: 'vacant' } }));

    expect(result.drops).toEqual([]);
    expect(result.registrations).toEqual([]);
    expect(result.known.map(({ row: known }) => known.workingCopyId)).toEqual([key('a')]);
  });
});

describe('reconcileWorkingCopies: an ambiguous move (OQ23)', () => {
  const devices = (current: string[]): CopyEvidence => ({
    devices: { current, retired: [] },
    cloudRepository: false,
    held: false,
  });

  it('should match two copies renamed together by the record devices stored on each row', () => {
    const rows = [
      row(key('a'), projectP, 'one', 'home', { recordDevices: { current: ['d-a'], retired: [] } }),
      row(key('b'), projectP, 'two', 'home', { recordDevices: { current: ['d-b'], retired: [] } }),
    ];
    const evidence = new Map([
      ['opfs\u0000uno', devices(['d-b'])],
      ['opfs\u0000dos', devices(['d-a'])],
    ]);

    const result = reconcileWorkingCopies(
      input(rows, [valid(projectP, at('uno')), valid(projectP, at('dos'))], {
        probes: { [key('a')]: 'vacant', [key('b')]: 'vacant' },
        evidence,
      }),
    );

    expect(decided(result).repoint.toSorted()).toEqual([`${key('a')}->dos`, `${key('b')}->uno`]);
  });

  /* CodeRabbit on taucad/tau#3397: a new directory whose devices could not be read may be the renamed original, so the
   * readable byte copy beside it is no unique match. The group waits, its row and device state kept, for a pass that
   * reads it. */
  it('should hold back a move whose candidates include one whose devices could not be read', () => {
    const rows = [row(key('a'), projectP, 'one', 'home', { recordDevices: { current: ['d-a'], retired: [] } })];
    /* `uno` is the renamed original, unread; `dos` a byte copy carrying the same device. */
    const evidence = new Map([['opfs\u0000dos', devices(['d-a'])]]);

    const result = reconcileWorkingCopies(
      input(rows, [valid(projectP, at('uno')), valid(projectP, at('dos'))], {
        probes: { [key('a')]: 'vacant' },
        evidence,
      }),
    );

    expect(decided(result)).toEqual({ ...none, blocked: ['uno', 'dos'] });
  });

  it('should degrade what still ties to gone plus new', () => {
    const rows = [row(key('a'), projectP, 'one'), row(key('b'), projectP, 'two')];

    const result = reconcileWorkingCopies(
      input(rows, [valid(projectP, at('uno')), valid(projectP, at('dos'))], {
        probes: { [key('a')]: 'vacant', [key('b')]: 'vacant' },
      }),
    );

    expect(decided(result)).toEqual({
      ...none,
      drop: [`${key('a')}:gone`, `${key('b')}:gone`],
      register: ['uno', 'dos'],
    });
  });
});

describe('reconcileWorkingCopies: a duplicated workspace row (audit row 12)', () => {
  it('should hold back a directory whose row names the same directory in a known workspace that is away', () => {
    const result = reconcileWorkingCopies(
      input([row(key('a'), projectP, 'd', 'away')], [valid(projectP, at('d', 'folder'))]),
    );

    expect(decided(result)).toEqual({ ...none, blocked: ['d'] });
  });
});

describe('detectByteCopy (F8, OQ20)', () => {
  const evidence = (current: string[], extra: Partial<CopyEvidence> = {}): CopyEvidence => ({
    devices: { current, retired: [] },
    cloudRepository: false,
    held: false,
    ...extra,
  });

  it('should leave a copy with no sibling unheld, whatever its evidence says', () => {
    expect(detectByteCopy(evidence(['d1']), [])).toBeUndefined();
    /* Nothing to be a copy of: unreadable evidence, a hold record or a cloud remote with no devices hold nothing. */
    expect(detectByteCopy(undefined, [])).toBeUndefined();
    expect(detectByteCopy(evidence(['d1'], { held: true }), [])).toBeUndefined();
    expect(detectByteCopy(evidence([], { cloudRepository: true }), [])).toBeUndefined();
  });

  it("should hold a copy one of whose current devices is among a sibling's own, current or retired", () => {
    expect(detectByteCopy(evidence(['d1']), [{ current: ['d1'], retired: [] }])).toEqual({ devices: ['d1'] });
    expect(detectByteCopy(evidence(['d0']), [{ current: ['d2'], retired: ['d0'] }])).toEqual({ devices: ['d0'] });
  });

  it('should leave a clone with its own devices unheld', () => {
    expect(detectByteCopy(evidence(['d1']), [{ current: ['d2'], retired: ['d3'] }])).toBeUndefined();
  });

  it('should hold a copy naming a cloud repository when one side has no devices to compare', () => {
    expect(detectByteCopy(evidence([], { cloudRepository: true }), [{ current: ['d2'], retired: [] }])).toEqual({
      devices: [],
    });
    expect(detectByteCopy(evidence(['d1'], { cloudRepository: true }), [undefined])).toEqual({ devices: ['d1'] });
    expect(detectByteCopy(evidence([], { cloudRepository: false }), [undefined])).toBeUndefined();
  });

  it('should hold a copy of a held copy, and a copy whose evidence could not be read', () => {
    expect(detectByteCopy(evidence(['d1'], { held: true }), [{ current: ['d2'], retired: [] }])).toEqual({
      devices: ['d1'],
    });
    expect(detectByteCopy(undefined, [{ current: ['d2'], retired: [] }])).toEqual({ devices: [] });
  });
});

describe('readCopyEvidence', () => {
  const d1 = '11111111-1111-4111-8111-111111111111';
  const d2 = '22222222-2222-4222-8222-222222222222';
  const reader =
    (files: Readonly<Record<string, string>>, failing?: string) =>
    async (path: string): Promise<string | undefined> => {
      if (path === failing) {
        throw new Error('EIO');
      }
      return files[path];
    };

  it('should read the record devices, a cloud remote naming this project and the hold record', async () => {
    const read = reader({
      [copyEvidenceFiles.devices]: JSON.stringify({
        version: 1,
        devices: { me: d1, 'not-a-uuid': 'x' },
        retired: [d2],
      }),
      [copyEvidenceFiles.config]: `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${projectP}.git\n`,
      [copyEvidenceFiles.hold]: '{"version":1}',
    });
    await expect(readCopyEvidence(read, projectP)).resolves.toEqual({
      devices: { current: [d1], retired: [d2] },
      cloudRepository: true,
      held: true,
    });
  });

  it("should not count another project's cloud repository, and read missing files as none", async () => {
    const read = reader({
      [copyEvidenceFiles.config]: `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${projectQ}.git\n`,
    });
    await expect(readCopyEvidence(read, projectP)).resolves.toEqual({ cloudRepository: false, held: false });
  });

  it.each([
    ['a quoted value', `[remote "origin"]\n\turl = "https://api.tau.new/v1/git/${projectP}.git"\n`],
    ['an upper-case key', `[remote "origin"]\n\tURL = https://api.tau.new/v1/git/${projectP}\n`],
    ['a trailing comment', `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${projectP}.git # tau\n`],
    [
      'a semicolon comment on a CRLF line',
      `[remote "origin"]\r\n\turl = https://api.tau.new/v1/git/${projectP}.git ;tau\r\n`,
    ],
  ])('should read a cloud remote written with %s as git reads it', async (_, config) => {
    await expect(readCopyEvidence(reader({ [copyEvidenceFiles.config]: config }), projectP)).resolves.toEqual({
      cloudRepository: true,
      held: false,
    });
  });

  it("should not count a url outside a remote's section", async () => {
    const config = `[submodule "parts"]\n\turl = https://api.tau.new/v1/git/${projectP}.git\n`;
    await expect(readCopyEvidence(reader({ [copyEvidenceFiles.config]: config }), projectP)).resolves.toEqual({
      cloudRepository: false,
      held: false,
    });
  });

  it('should not count a hold naming a separation into the project the directory carries, and count any other (W9)', async () => {
    const holdOf = (record: string) => reader({ [copyEvidenceFiles.hold]: record });

    await expect(
      readCopyEvidence(holdOf(JSON.stringify({ version: 1, separated: projectP })), projectP),
    ).resolves.toEqual({
      cloudRepository: false,
      held: false,
    });
    /* A separation into another project, one still completing its first-open step, one that does not parse, and one
     * of a shape the revisions' reader refuses (W9 review) hold. */
    for (const record of [
      JSON.stringify({ version: 1, separated: projectQ }),
      JSON.stringify({ version: 1, separated: projectP, completing: true }),
      'not json',
      JSON.stringify({ version: 2, separated: projectP }),
      JSON.stringify({ version: 1, separated: projectP, completing: false }),
      JSON.stringify({ version: 1, separated: projectP, remote: 'origin' }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one record after another.
      await expect(readCopyEvidence(holdOf(record), projectP)).resolves.toMatchObject({ held: true });
    }
  });

  it('should answer unreadable for a file that is there but does not parse, or a read that fails', async () => {
    await expect(readCopyEvidence(reader({ [copyEvidenceFiles.devices]: '{' }), projectP)).resolves.toBeUndefined();
    await expect(readCopyEvidence(reader({}, copyEvidenceFiles.hold), projectP)).resolves.toBeUndefined();
  });
});

/* W9, OQ1 option B: the choice is offered once for a copied folder; it reaches only the held copies in that folder. */
describe('heldCopiesInFolder (project identity W9)', () => {
  const held = { devices: ['d0'] };
  const opened = { current: ['d1'], retired: ['d0'] };
  const projectR = id('r');
  const projectS = id('s');
  /** The `.git` evidence each copy's directory holds, by key; a key absent here could not be read. */
  const evidenceOf =
    (byKey: Readonly<Record<string, CopyEvidence>>) =>
    async (copy: WorkingCopyRow): Promise<CopyEvidence | undefined> =>
      byKey[copy.workingCopyId];
  const holdRecord: CopyEvidence = {
    devices: opened,
    cloudRepository: false,
    held: true,
  };
  const noHold: CopyEvidence = {
    devices: opened,
    cloudRepository: true,
    held: false,
  };

  it('should find three held copies in one copied folder, the open one first', async () => {
    const rows = [
      row(key('b'), projectQ, 'b', 'folder', { cloudHeld: held }),
      row(key('a'), projectP, 'a', 'folder', { recordDevices: opened }),
      row(key('c'), projectR, 'c', 'folder', { recordDevices: opened }),
    ];

    await expect(heldCopiesInFolder(rows, key('a'), evidenceOf({ [key('c')]: holdRecord }))).resolves.toEqual([
      key('a'),
      key('b'),
      key('c'),
    ]);
  });

  it('should leave out a held copy in another folder, in Home or in the browser’s own store', async () => {
    const rows = [
      row(key('a'), projectP, 'a', 'folder', { recordDevices: opened }),
      row(key('b'), projectQ, 'b', 'folder', { cloudHeld: held }),
      row(key('d'), projectR, 'd', 'away', { cloudHeld: held }),
      row(key('e'), projectS, 'e', 'home', { cloudHeld: held }),
    ];

    await expect(heldCopiesInFolder(rows, key('a'), evidenceOf({}))).resolves.toEqual([key('a'), key('b')]);
    expect(copiedFolderKey(rows[3]!)).toBeUndefined();
    await expect(heldCopiesInFolder(rows, key('e'), evidenceOf({}))).resolves.toEqual([]);
  });

  it('should skip a copy that is not held, one whose evidence cannot be read, and one being separated', async () => {
    const rows = [
      row(key('a'), projectP, 'a', 'folder', { recordDevices: opened }),
      row(key('b'), projectQ, 'b', 'folder', { recordDevices: opened }),
      row(key('c'), projectR, 'c', 'folder'),
      row(key('d'), projectS, 'd', 'folder', { recordDevices: opened }),
      row(key('f'), projectS, 'f', 'folder', {
        cloudHeld: held,
        separating: { projectId: id('x') },
      }),
    ];

    await expect(
      heldCopiesInFolder(
        rows,
        key('a'),
        evidenceOf({
          [key('b')]: noHold,
          [key('c')]: { ...noHold, held: false },
        }),
      ),
    ).resolves.toEqual([key('a')]);
  });

  it('should count a never-opened copy whose own .git carries a hold copied from a held copy', async () => {
    const rows = [
      row(key('a'), projectP, 'a', 'folder', { recordDevices: opened }),
      row(key('b'), projectQ, 'b', 'folder'),
    ];

    await expect(heldCopiesInFolder(rows, key('a'), evidenceOf({ [key('b')]: holdRecord }))).resolves.toEqual([
      key('a'),
      key('b'),
    ]);
  });
});
