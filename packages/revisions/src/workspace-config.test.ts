import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assert, asyncProperty, boolean, constantFrom, oneof, record, stringMatching, tuple } from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isIgnored } from 'isomorphic-git';
import { pathRegistry, tauPathPolicy } from '@taucad/filesystem/path-registry';
import {
  generatedGitattributesContent,
  generatedGitattributesPath,
  generatedIgnoreContent,
  generatedIgnoreEntries,
  isAttributesPath,
  isLargeObjectPath,
  placeholderPathMatcher,
  legacyBlockMatcher,
  largeObjectThresholdBytes,
  repositoryLargeObjectMatcher,
  tauRevisionPolicy,
} from '#workspace-config.js';
import { parseRevisionCommitMessage, revisionCommitMessage } from '#revision-headers.js';
import type { RevisionTrailer } from '#revision-headers.js';
import { gitToolchainOnPath } from '#test/native-git-harness.js';
import { recordedBy } from '#test/identity.js';
import { exampleRunId } from '#test/example-ids.js';

/* The one rule over a lone root attributes file. */
const tracks = (path: string, attributes: string | undefined): boolean =>
  placeholderPathMatcher(new Map(attributes === undefined ? [] : [['.gitattributes', attributes]]))(path);

describe('generated ignore file', () => {
  let ignoreRoot: string;

  beforeAll(async () => {
    ignoreRoot = await mkdtemp(join(tmpdir(), 'tau-generated-ignore-'));
    await mkdir(join(ignoreRoot, '.git'));
    await writeFile(join(ignoreRoot, '.gitignore'), generatedIgnoreContent(undefined));
  });

  afterAll(async () => rm(ignoreRoot, { recursive: true, force: true }));

  it('excludes every unversioned path and keeps the versioned generated files', () => {
    const content = generatedIgnoreContent(undefined);
    for (const entry of generatedIgnoreEntries(tauRevisionPolicy)) {
      expect(content).toContain(entry);
    }
    expect(content).toContain('/.tau/*');
    expect(content).toContain('node_modules/');
    /* Git needs its own control files in the tree (D24), so the generated
     * ignore file no longer excludes itself. */
    expect(content).not.toContain('/.gitignore');
    expect(content).not.toContain('/.gitattributes');
  });

  /* Project Git policy rule 2: the `/.tau/*` head already excludes every
   * root-only `.tau` row, so none of them repeats as a line of its own. */
  it('should name no row the reserved head already covers', () => {
    const entries = generatedIgnoreEntries(tauRevisionPolicy);

    expect(entries.filter((entry) => entry.startsWith('/.tau/') && entry !== '/.tau/*')).toStrictEqual([]);
    expect(entries).toContain('/exports/');
  });

  /* PP5: `versioned` agrees with what stock Git tracks, through the fewest
   * lines (project Git policy). A row has a line of its own exactly when it is
   * unversioned, Git would not leave it untracked by itself, and the reserved
   * head does not already exclude it; a segment row's line matches at any depth.
   *
   * PP5 is stated over the rows, not over every spelling of them: `classify`
   * compares each row folded (G0b-8), so on a case-sensitive disk `Exports/x.step`
   * is unversioned while this block — a `.gitignore`, which git matches
   * case-sensitively there — does not name it. Widening the block with every
   * folded spelling would put Tau's case rules into the person's own ignore file;
   * the capture's own `exclude` (`!classify(path).versioned`) is what keeps such a
   * path out of every tree, and that is the half PP5 exists to protect. */
  it('should give a line only to an unversioned row nothing else excludes', () => {
    const entries = generatedIgnoreEntries(tauRevisionPolicy);
    for (const row of pathRegistry) {
      const covered = row.match === 'root' && row.prefix.startsWith('.tau/');
      const line = entries.some((entry) =>
        [`/${row.prefix}`, row.prefix, `**/${row.prefix}`].includes(entry.replace(/\/$/u, '')),
      );

      expect({ prefix: row.prefix, line }).toStrictEqual({
        prefix: row.prefix,
        line: !row.versioned && row.selfIgnored !== true && !covered,
      });
    }
  });

  it('should agree with the generated ignore block for generated project paths', async () => {
    const rowPath = record({ row: constantFrom(...pathRegistry), nested: boolean() }).map(({ row, nested }) => {
      const path = `${nested ? 'vendor/' : ''}${row.prefix}`;
      return row.directory ? `${path}/entry.txt` : path;
    });
    const authoredPath = tuple(
      stringMatching(/^[a-z][a-z0-9_-]{0,12}$/u),
      stringMatching(/^[a-z][a-z0-9_-]{0,12}$/u),
    ).map(([directory, name]) => `src/${directory}/${name}.ts`);

    /* P13: a `.tau` member no row names falls to the reserved answer, so the
     * block's `/.tau/*` head has to exclude it (R8). */
    const reservedPath = stringMatching(/^[a-z][a-z0-9_-]{0,12}$/u).map((name) => `.tau/${name}/entry.txt`);

    await assert(
      asyncProperty(oneof(rowPath, authoredPath, reservedPath), async (path) => {
        /* A self-ignored store is Git's own business; the stock-Git case below covers it. */
        if (pathRegistry.some((row) => row.selfIgnored === true && `/${path}/`.includes(`/${row.prefix}/`))) {
          return;
        }
        const excluded = await isIgnored({ fs, dir: ignoreRoot, filepath: path });
        expect(tauPathPolicy.classify(path).versioned).toBe(!excluded);
      }),
    );
  });

  /* Git never walks into `.git`, so it takes no line. Jujutsu ignores its own
   * store only when colocated with Git, so `.jj` keeps one, bare and without a
   * slash (it also covers a pointer file). `node_modules` keeps its slash (a
   * file of that name is not the cache) and needs no `**\/` either. */
  it('should leave .git to Git and spell the any-depth rows bare', () => {
    const entries = generatedIgnoreEntries(tauRevisionPolicy);

    expect(entries.filter((entry) => entry.includes('.git'))).toStrictEqual([]);
    expect(entries).toContain('.jj');
    expect(entries).toContain('node_modules/');
  });

  /* A `!` line re-includes its row's whole subtree, so an unversioned row
   * beneath a re-included one keeps its own line (CodeRabbit on tau#2909). */
  it('should keep a line for an unversioned row beneath a re-included one', () => {
    const row = { class: 'records', versioned: false, agentAccess: 'read-only', watch: 'ui', directory: true } as const;
    const entries = generatedIgnoreEntries({
      reservedDirectory: '.tau',
      rows: [
        { ...row, prefix: '.tau/parameters/private', anchored: true },
        {
          ...row,
          class: 'authored',
          versioned: true,
          agentAccess: 'read-write',
          prefix: '.tau/parameters',
          anchored: true,
        },
        { ...row, prefix: '.tau/chats', anchored: true },
      ],
    });

    expect(entries).toStrictEqual(['/.tau/*', '!/.tau/parameters', '/.tau/parameters/private/']);
  });

  /* The whole block, literally: it is the one artifact a person reads in their
   * own checkout, so a changed row has to arrive as a reviewable diff rather
   * than as a passing `toContain`. */
  it('should write the generated block exactly as the registry orders it', () => {
    expect(generatedIgnoreContent(undefined)).toBe(
      `# BEGIN Tau generated — derived content is never versioned
/.tau/*
!/.tau/parameters
!/.tau/machines
.jj
/exports/
/thumbnail.webp
node_modules/
**/.claude/settings.local.json
CLAUDE.local.md
# END Tau generated
`,
    );
  });

  /* One negation re-includes a direct member of the reserved directory only:
   * `/.tau/*` excludes `.tau/a`, and git cannot re-include `.tau/a/b` under it
   * (R8). A nested authored control needs the generator to emit a chain. */
  it('should keep every versioned row inside the reserved directory a direct member', () => {
    const inside = tauRevisionPolicy.rows.filter(
      (row) => row.versioned && row.prefix.startsWith(`${tauRevisionPolicy.reservedDirectory}/`),
    );

    expect(inside.map((row) => row.prefix)).toStrictEqual(['.tau/parameters', '.tau/machines']);
    expect(inside.filter((row) => row.prefix.split('/').length !== 2)).toStrictEqual([]);
  });

  it('should emit only the rows when a layout has no reserved directory', () => {
    expect(generatedIgnoreEntries({ rows: pathRegistry })).not.toContain('/.tau/*');
    expect(generatedIgnoreEntries({ rows: pathRegistry }).some((entry) => entry.startsWith('!'))).toBe(false);
  });

  /* Stock Git is the reader PP5 protects, so the block is checked with the real
   * binary rather than only with isomorphic-git's matcher (R8 / F9). */
  it.runIf(gitToolchainOnPath)(
    'should leave every unversioned path untracked for stock git and keep the authored controls',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'tau-generated-ignore-git-'));
      // A person's global `core.excludesFile` must not decide a verdict.
      const env: NodeJS.ProcessEnv = { ...process.env };
      env['GIT_CONFIG_GLOBAL'] = '/dev/null';
      env['GIT_CONFIG_NOSYSTEM'] = '1';
      try {
        execFileSync('git', ['init', '--quiet'], { cwd: root, env });
        await writeFile(join(root, '.gitignore'), generatedIgnoreContent(undefined));
        const paths = {
          '.tau/unknown/x': true,
          /* eslint-disable no-restricted-syntax -- the retired residue F9 found in
           * the field is this case's subject: the block has to ignore it. */
          '.tau/workspaces/project/tau.json': true,
          '.tau/revisions/objects/ab/cdef': true,
          /* eslint-enable no-restricted-syntax -- the pin is back on below. */
          '.tau/parameters/a/.git/HEAD': true,
          '.tau/binding.json': true,
          '.tau/staging/import-x/intent.json': true,
          '.tau/chats/c.jsonl': true,
          'vendor/dep/.git': true,
          '.jj/.gitignore': true,
          '.jj/repo/store/x': true,
          'vendor/.jj/.gitignore': true,
          'vendor/.jj/working_copy/x': true,
          /* A non-colocated store: Jujutsu writes no `.gitignore` into it. */
          'lib/dep/.jj/repo/store/x': true,
          'exports/part.step': true,
          'thumbnail.webp': true,
          'lib/node_modules/dep/index.js': true,
          '.tau/parameters/x.json': false,
          '.tau/machines/printer.json': false,
          /* The agent files' retired `.tau` paths have no row: whatever is left there is not versioned. */
          '.tau/skills/a/SKILL.md': true,
          '.tau/AGENTS.md': true,
          /* Where they live now, outside `.tau`, they are the project's own files. */
          'AGENTS.md': false,
          '.agents/skills/a/SKILL.md': false,
          '.tau/cache/mesh.bin': true,
          /* R1: a coding agent's per-person local file, at the root and beside a subproject. */
          '.claude/settings.local.json': true,
          'sub/.claude/settings.local.json': true,
          'CLAUDE.local.md': true,
          'sub/CLAUDE.local.md': true,
          /* The shared files beside them stay the project's. */
          '.claude/settings.json': false,
          'CLAUDE.md': false,
          'src/part.ts': false,
        };
        await Promise.all(
          Object.keys(paths).map(async (path) => {
            await mkdir(join(root, path, '..'), { recursive: true });
            /* Jujutsu writes `/*` into a colocated store's own `.gitignore`. */
            await writeFile(join(root, path), path.endsWith('.jj/.gitignore') ? '/*\n' : '');
          }),
        );
        /* What `git add -A` would track is the verdict PP5 protects: it sees the
         * block and nested ignore files as check-ignore does, and also Git's own
         * refusal to walk into `.git`, which no ignore line expresses. */
        const tracked = new Set(
          execFileSync('git', ['add', '-A', '--dry-run'], { cwd: root, env })
            .toString('utf8')
            .split('\n')
            .filter((line) => line.startsWith('add '))
            .map((line) => line.slice("add '".length, -1)),
        );

        expect(Object.fromEntries(Object.keys(paths).map((path) => [path, !tracked.has(path)]))).toStrictEqual(paths);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('keeps a hand-written ignore file and is idempotent', () => {
    const authored = '# mine\n*.log\n';
    const once = generatedIgnoreContent(authored);
    expect(once.startsWith(authored)).toBe(true);
    expect(generatedIgnoreContent(once)).toBe(once);
    expect(generatedIgnoreContent(once, ['/dist/'])).toContain('/dist/');
    // Re-running without the extra line drops it again rather than accreting.
    expect(generatedIgnoreContent(generatedIgnoreContent(once, ['/dist/']))).toBe(once);
  });
});

describe('provenance trailer', () => {
  const trailer: RevisionTrailer = {
    parents: ['a'.repeat(40)],
    provenance: { source: 'agent', ...recordedBy('actor'), runId: exampleRunId('run'), createdAt: 1_700_000_000_000 },
    summary: { generated: 'Generated title', edited: 'Edited title' },
  };

  it('puts the edited title on the subject line and round-trips the rest', () => {
    const message = revisionCommitMessage(trailer);
    expect(message.split('\n')[0]).toBe('Edited title');
    expect(parseRevisionCommitMessage(message)).toStrictEqual(trailer);
  });

  it('reports a commit that is not a Tau revision rather than inventing provenance', () => {
    expect(parseRevisionCommitMessage('some upstream commit\n')).toBeUndefined();
    expect(parseRevisionCommitMessage('x\n\nTau-Metadata: not-base64url!!\n')).toBeUndefined();
  });
});

describe('generated attributes file', () => {
  /* W9 pin (b): the large-object families the design names must be tracked by
   * git LFS, and `-text` must keep git out of their bytes (A24, S35). */
  it('tracks the large-object families as LFS objects', () => {
    const content = generatedGitattributesContent(undefined);
    for (const extension of ['step', 'stl', 'glb']) {
      expect(content).toContain(`*.${extension} filter=lfs diff=lfs merge=lfs -text`);
    }
    expect(generatedGitattributesPath).toBe('.gitattributes');
  });

  it('keeps a hand-written attributes file and is idempotent', () => {
    const authored = '* text=auto\n';
    const once = generatedGitattributesContent(authored);
    expect(once.startsWith(authored)).toBe(true);
    expect(generatedGitattributesContent(once)).toBe(once);
  });

  /* The size half of A24 has no `.gitattributes` spelling — git has no size
   * predicate — so the threshold is the value a cut reads before it adds a
   * line of its own for that path (P15). */
  it('names the large-object threshold the cut applies', () => {
    expect(largeObjectThresholdBytes).toBe(1024 * 1024);
    expect(isLargeObjectPath('part.STEP')).toBe(true);
    expect(isLargeObjectPath('src/main.ts')).toBe(false);
  });

  it('tracks one path by name, anchors it, and says so afterwards (P15)', () => {
    const families = generatedGitattributesContent(undefined);
    expect(tracks('notes.txt', families)).toBe(false);
    const tracked = generatedGitattributesContent(families, ['notes.txt', 'docs/manual.md']);
    expect(tracked).toContain('/notes.txt filter=lfs diff=lfs merge=lfs -text');
    expect(tracked).toContain('/docs/manual.md filter=lfs diff=lfs merge=lfs -text');
    expect(tracks('notes.txt', tracked)).toBe(true);
    expect(tracks('docs/manual.md', tracked)).toBe(true);
    // A family the table already names never earns a line of its own.
    expect(tracks('models/big.step', families)).toBe(true);
    // Idempotent: the same cut twice is the same file.
    expect(generatedGitattributesContent(tracked, ['notes.txt'])).toBe(tracked);
    // A path with whitespace has no quoting in gitattributes; `?` matches it.
    const spaced = generatedGitattributesContent(families, ['my notes.txt']);
    expect(spaced).toContain('/my?notes.txt filter=lfs');
    expect(tracks('my notes.txt', spaced)).toBe(true);
  });
});

describe('the one pointer rule (D16)', () => {
  it('tracks a path only when the attributes say so, never by its family alone', () => {
    expect(tracks('models/part.step', undefined)).toBe(false);
    expect(tracks('models/part.step', '* text=auto\n')).toBe(false);
    expect(tracks('models/part.step', '*.step filter=lfs\n')).toBe(true);
    /* Git matches case-sensitively; a cut gives a case variant a line of its own instead. */
    expect(tracks('PART.STEP', generatedGitattributesContent(undefined))).toBe(false);
    expect(tracks('kept.step', `${generatedGitattributesContent(undefined)}kept.step -filter\n`)).toBe(false);
  });

  it('replaces the block in place, so a later hand-written line still overrides it', () => {
    const block = generatedGitattributesContent(undefined);
    const authored = `* text=auto\n${block}kept.step -filter\n`;
    const regenerated = generatedGitattributesContent(authored, ['big.bin']);
    expect(regenerated.startsWith('* text=auto\n# BEGIN Tau generated')).toBe(true);
    expect(regenerated.endsWith('# END Tau generated\nkept.step -filter\n')).toBe(true);
    expect(regenerated).toContain('/big.bin filter=lfs');
  });
});

describe("a repository's own large-file attributes (D16)", () => {
  const matcher = (files: Readonly<Record<string, string>>) =>
    repositoryLargeObjectMatcher(new Map(Object.entries(files)));

  it('names a file by its base name at any depth when the pattern has no slash', () => {
    const isLarge = matcher({ '.gitattributes': '*.stl filter=lfs diff=lfs merge=lfs -text\n' });
    expect(isLarge('scan.stl')).toBe(true);
    expect(isLarge('models/deep/scan.stl')).toBe(true);
    expect(isLarge('scan.stl.txt')).toBe(false);
    // Tau's families table and size threshold never apply.
    expect(isLarge('part.step')).toBe(false);
  });

  it("anchors a pattern with a slash to the attributes file's directory", () => {
    const isLarge = matcher({
      '.gitattributes': '/top.bin filter=lfs\nassets/*.bin filter=lfs\ndata/** filter=lfs\n**/raw/*.dat filter=lfs\n',
    });
    expect(isLarge('top.bin')).toBe(true);
    expect(isLarge('nested/top.bin')).toBe(false);
    expect(isLarge('assets/a.bin')).toBe(true);
    expect(isLarge('assets/deeper/a.bin')).toBe(false);
    expect(isLarge('data/x/y/z.txt')).toBe(true);
    expect(isLarge('raw/a.dat')).toBe(true);
    expect(isLarge('one/two/raw/a.dat')).toBe(true);
  });

  it('lets a later line and a deeper file override, and reads every way of leaving the filter off', () => {
    const isLarge = matcher({
      '.gitattributes': '*.bin filter=lfs\nkeep.bin -filter\nplain.bin filter=other\nloose.bin !filter\n',
      'vendor/.gitattributes': '*.bin -filter\n',
      'vendor/lfs/.gitattributes': 'big.bin filter=lfs\n',
    });
    expect(isLarge('a.bin')).toBe(true);
    expect(isLarge('keep.bin')).toBe(false);
    expect(isLarge('plain.bin')).toBe(false);
    expect(isLarge('loose.bin')).toBe(false);
    expect(isLarge('vendor/a.bin')).toBe(false);
    expect(isLarge('vendor/lfs/big.bin')).toBe(true);
    expect(isLarge('vendor/lfs/small.bin')).toBe(false);
  });

  it('ignores comments, macros, negative and directory patterns, and reads classes, escapes and quotes', () => {
    const isLarge = matcher({
      '.gitattributes': [
        '# a comment filter=lfs',
        '[attr]big filter=lfs',
        '!negated.bin filter=lfs',
        'dir/ filter=lfs',
        'part[0-9].glb filter=lfs',
        'part[!0-9].obj filter=lfs',
        String.raw`odd\*.ply filter=lfs`,
        '"my scan.stl" filter=lfs',
        'image?.png filter=lfs',
      ].join('\n'),
    });
    expect(isLarge('negated.bin')).toBe(false);
    expect(isLarge('dir/file')).toBe(false);
    expect(isLarge('part1.glb')).toBe(true);
    expect(isLarge('partx.glb')).toBe(false);
    expect(isLarge('partx.obj')).toBe(true);
    expect(isLarge('part1.obj')).toBe(false);
    expect(isLarge('odd*.ply')).toBe(true);
    expect(isLarge('oddly.ply')).toBe(false);
    expect(isLarge('my scan.stl')).toBe(true);
    expect(isLarge('image1.png')).toBe(true);
    expect(isLarge('image12.png')).toBe(false);
  });

  it.runIf(gitToolchainOnPath)('agrees with git check-attr on every path', async () => {
    const files = {
      '.gitattributes': '*.stl filter=lfs\n/top.bin filter=lfs\nassets/** filter=lfs\nassets/keep.txt -filter\n',
      'models/.gitattributes': '*.stl -filter\nraw/*.stl filter=lfs\n[ab]?.glb filter=lfs\n',
    };
    const paths = [
      'a.stl',
      'deep/a.stl',
      'models/a.stl',
      'models/raw/a.stl',
      'models/raw/x/a.stl',
      'top.bin',
      'models/top.bin',
      'assets/one/two.txt',
      'assets/keep.txt',
      'models/a1.glb',
      'models/c1.glb',
      'models/sub/b2.glb',
    ];
    const root = await mkdtemp(join(tmpdir(), 'tau-attributes-'));
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: root });
      for (const [path, content] of Object.entries(files)) {
        // oxlint-disable-next-line no-await-in-loop -- parents first.
        await mkdir(join(root, path, '..'), { recursive: true });
        // oxlint-disable-next-line no-await-in-loop -- see above.
        await writeFile(join(root, path), content);
      }
      const reported = execFileSync('git', ['check-attr', 'filter', '--', ...paths], { cwd: root, encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((line) => line.endsWith(': filter: lfs'));
      const isLarge = matcher(files);
      expect(paths.map((path) => isLarge(path))).toStrictEqual(reported);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('names nothing without an attributes file that mentions the filter', () => {
    expect(matcher({})('a.stl')).toBe(false);
    expect(matcher({ '.gitattributes': '* text=auto\n' })('a.stl')).toBe(false);
    expect(isAttributesPath('.gitattributes')).toBe(true);
    expect(isAttributesPath('models/.gitattributes')).toBe(true);
    expect(isAttributesPath('models/x.gitattributes')).toBe(false);
  });
});

describe('attributes as git reads them (W11.2 review)', () => {
  /** Every path's `filter` as `git check-attr` reports it, in a scratch repository holding `files`. */
  const checkAttribute = async (
    files: Readonly<Record<string, string>>,
    paths: readonly string[],
    ignoreCase: boolean,
  ): Promise<boolean[]> => {
    const root = await mkdtemp(join(tmpdir(), 'tau-attributes-'));
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: root });
      for (const [path, content] of Object.entries(files)) {
        // oxlint-disable-next-line no-await-in-loop -- parents first.
        await mkdir(join(root, path, '..'), { recursive: true });
        // oxlint-disable-next-line no-await-in-loop -- see above.
        await writeFile(join(root, path), content);
      }
      const input = `${paths.join('\0')}\0`;
      return execFileSync(
        'git',
        ['-c', `core.ignoreCase=${String(ignoreCase)}`, 'check-attr', '-z', '--stdin', 'filter'],
        { cwd: root, encoding: 'utf8', input },
      )
        .split('\0')
        .filter((_, index) => index % 3 === 2)
        .map((value) => value === 'lfs');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const verdicts = (files: Readonly<Record<string, string>>, paths: readonly string[], ignoreCase: boolean) => {
    const isLarge = repositoryLargeObjectMatcher(new Map(Object.entries(files)), { ignoreCase });
    return paths.map((path) => isLarge(path));
  };

  it.runIf(gitToolchainOnPath)('agrees on macros, a bare or unset filter, and case folding', async () => {
    const files = {
      '.gitattributes': [
        '[attr]big filter=lfs diff=lfs merge=lfs -text',
        '[attr]plain -big',
        '*.bin filter=lfs',
        'raw.bin binary',
        'unsetmacro.bin -big',
        'unspecifiedmacro.bin !big',
        '*.big big',
        'off.big -big',
        'neg.big !big',
        'flat.big plain',
        '*.stl filter=lfs',
        'bare.stl filter',
        'unset.stl -filter',
        'unspecified.stl !filter',
        'other.stl filter=other',
        '*.STEP filter=lfs',
      ].join('\n'),
      'sub/.gitattributes': '[attr]small -filter\n*.bin small\n',
    };
    const paths = [
      'a.bin',
      'raw.bin',
      'unsetmacro.bin',
      'unspecifiedmacro.bin',
      'sub/a.bin',
      'a.big',
      'off.big',
      'neg.big',
      'flat.big',
      'a.stl',
      'bare.stl',
      'unset.stl',
      'unspecified.stl',
      'other.stl',
      'part.STEP',
      'part.step',
      'A.STL',
      'Sub/a.bin',
    ];
    const [exact, folded] = await Promise.all(
      [false, true].map(async (ignoreCase) => checkAttribute(files, paths, ignoreCase)),
    );
    expect(verdicts(files, paths, false), 'core.ignoreCase=false').toStrictEqual(exact);
    expect(verdicts(files, paths, true), 'core.ignoreCase=true').toStrictEqual(folded);
  });

  it.runIf(gitToolchainOnPath)(
    "escapes glob characters in Tau's per-path lines, so each names its own path",
    async () => {
      const named = [
        'models/a[1].note',
        'models/star*.note',
        'models/what?.note',
        String.raw`models/back\slash.note`,
        'my scan.dat',
      ];
      const others = ['models/a1.note', 'models/starry.note', 'models/whatx.note', 'models/backslash.note'];
      const files = { '.gitattributes': generatedGitattributesContent(undefined, named) };
      /* Git for Windows reads a backslash in a path as a separator, and no Windows file name holds one, so Git is
       * asked only where it can answer; Tau's own verdict on every path is checked below. */
      const paths = [...named, ...others].filter((path) => process.platform !== 'win32' || !path.includes('\\'));

      expect(verdicts(files, paths, false)).toStrictEqual(await checkAttribute(files, paths, false));
      expect(verdicts(files, named, false)).toStrictEqual(named.map(() => true));
      expect(verdicts(files, others, false)).toStrictEqual(others.map(() => false));
    },
  );

  it.runIf(gitToolchainOnPath)(
    "reads an older build's unescaped line in Tau's block as Git does, and escapes it when regenerated",
    async () => {
      const older = generatedGitattributesContent(undefined).replace(
        '# END Tau generated',
        '/renders/shot[final].bin filter=lfs diff=lfs merge=lfs -text\n# END Tau generated',
      );
      const paths = ['renders/shot[final].bin', 'renders/shotf.bin', 'renders/shotx.bin'];
      const files = { '.gitattributes': older };

      /* A class to Git: the file itself is unspecified, so a pointer there could not be smudged by a stock clone. */
      expect(verdicts(files, paths, false)).toStrictEqual(await checkAttribute(files, paths, false));
      expect(verdicts(files, paths, false)).toStrictEqual([false, true, false]);
      expect(legacyBlockMatcher(older)?.('renders/shot[final].bin')).toBe(true);
      const regenerated = { '.gitattributes': generatedGitattributesContent(older) };
      expect(regenerated['.gitattributes']).toContain(String.raw`/renders/shot\[final].bin filter=lfs`);
      expect(verdicts(regenerated, paths, false)).toStrictEqual(await checkAttribute(regenerated, paths, false));
      expect(verdicts(regenerated, paths, false)).toStrictEqual([true, false, false]);
      expect(legacyBlockMatcher(regenerated['.gitattributes'])).toBeUndefined();
    },
  );

  it('leaves a file whose Tau block lost its end marker exactly as it is', () => {
    const malformed = `*.psd filter=lfs\n# BEGIN Tau generated — large objects are git LFS objects\n*.stl filter=lfs\nmine.txt -filter\n`;
    expect(generatedGitattributesContent(malformed, ['big.bin'])).toBe(malformed);
    const ignore = `dist/\n# BEGIN Tau generated — derived content is never versioned\n/.tau/cache/\nkeep.me\n`;
    expect(generatedIgnoreContent(ignore)).toBe(ignore);
  });
});
