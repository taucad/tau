import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { classify, pathRegistry, reservedTauPathClassification, unlistedPathClassification } from '#path-registry.js';
import type { PathRegistryRow } from '#path-registry.js';

/** A path inside the family a row names, so the table drives its own test. */
const memberOf = (row: PathRegistryRow): string => (row.directory ? `${row.prefix}/child/leaf.bin` : row.prefix);

/** The one answer every control-plane row gives. */
const controlPlane = Object.freeze({
  class: 'control-plane',
  versioned: false,
  agentAccess: 'hidden',
  watch: 'none',
} as const);

const safeSegment = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._- é́'), {
    minLength: 1,
    maxLength: 12,
  })
  .map((characters) => characters.join(''))
  .filter((segment) => segment !== '.' && segment !== '..');
const canonicalRelativePath = fc.array(safeSegment, { maxLength: 6 }).map((segments) => segments.join('/'));

describe('path registry', () => {
  it('should classify every generated canonical relative path completely', () => {
    fc.assert(
      fc.property(canonicalRelativePath, (path) => {
        const answer = classify(path);

        expect(['authored', 'records', 'cache', 'control-plane']).toContain(answer.class);
        expect(typeof answer.versioned).toBe('boolean');
        expect(['read-write', 'read-only', 'hidden']).toContain(answer.agentAccess);
        expect(['ui', 'kernel', 'none']).toContain(answer.watch);
      }),
    );
  });

  it('should inherit hidden classification through every generated descendant', () => {
    const hiddenRows = pathRegistry.filter((row) => row.agentAccess === 'hidden');
    fc.assert(
      fc.property(fc.constantFrom(...hiddenRows), canonicalRelativePath, (row, descendant) => {
        const member = memberOf(row);
        const path = descendant === '' ? member : `${member}/${descendant}`;

        expect(classify(member).agentAccess).toBe('hidden');
        expect(classify(path).agentAccess).toBe('hidden');
      }),
    );
  });

  it('should fold generated control-plane spellings at any depth', () => {
    const rows = pathRegistry.filter((row) => row.class === 'control-plane' && row.match === 'segment');
    fc.assert(
      fc.property(
        fc.record({
          row: fc.constantFrom(...rows),
          depth: fc.array(safeSegment, { maxLength: 4 }),
          uppercase: fc.boolean(),
          trailing: fc.constantFrom('', '.', ' ', '. '),
          stream: fc.constantFrom('', ':$DATA', '::$INDEX_ALLOCATION'),
          decomposed: fc.boolean(),
        }),
        ({ row, depth, uppercase, trailing, stream, decomposed }) => {
          const foldedPrefix = (uppercase ? row.prefix.toUpperCase() : row.prefix) + trailing + stream;
          const ancestor = decomposed ? ['Café', ...depth] : ['Café', ...depth];
          const path = [...ancestor, foldedPrefix, ...(row.directory ? ['leaf'] : [])].join('/');

          expect(classify(path)).toStrictEqual(controlPlane);
        },
      ),
    );
  });

  it.each(pathRegistry.map((row) => [row.prefix, row] as const))('classifies everything under %s', (_prefix, row) => {
    const { class: storageClass, versioned, agentAccess, watch } = classify(memberOf(row));

    expect({ class: storageClass, versioned, agentAccess, watch }).toStrictEqual({
      class: row.class,
      versioned: row.versioned,
      agentAccess: row.agentAccess,
      watch: row.watch,
    });
  });

  it('should hide generated identity from authored views while observing its changes', () => {
    expect(classify('.tau/project.json')).toStrictEqual({
      class: 'records',
      versioned: false,
      agentAccess: 'hidden',
      watch: 'ui',
    });
    expect(classify('.TAU/PROJECT.json')).toStrictEqual(classify('.tau/project.json'));
  });

  it('names each family once, so no two rows can disagree', () => {
    expect(new Set(pathRegistry.map((row) => row.prefix)).size).toBe(pathRegistry.length);
  });

  it.each([
    '.tau/export/preferences.json',
    '.tau/artifacts/export/model.stl',
    '.tau/tool-results/chat/result.json',
    '.tau/offloaded-tool-results/chat/result.json',
  ])('keeps the host record %s read-only to agents', (path) => {
    expect(classify(path)).toMatchObject({ class: 'records', agentAccess: 'read-only' });
  });

  it.each(['.tau/workbench/layout.json', '.tau/workbench/views/x.json', '.tau/workbench/entries.json'])(
    'allows agent edits to unversioned UI workbench record %s',
    (path) => {
      expect(classify(path)).toStrictEqual({
        class: 'records',
        versioned: false,
        agentAccess: 'read-write',
        watch: 'ui',
      });
    },
  );

  it.each([
    'main.ts',
    'src/parts/bracket.ts',
    'tau.json',
    '.gitignore',
    '.gitattributes',
    /* The authored `.tau` controls answer the authored default through their
     * own rows, which is what re-opens them above the reserved `.tau` default. */
    '.tau/parameters/main.json',
    '.tau/machines/printer.json',
    /* The project's agent files sit at the paths every agent reads, outside
     * `.tau`: no row names them, so they are the user's like any source. */
    'AGENTS.md',
    'lib/gears/AGENTS.md',
    '.agents/skills/cad/SKILL.md',
    '.agents/plugins/installed.json',
    /* No project-level `.cache` directory exists anywhere in the tree; the
     * project machine's exclusion named nothing, so it is authored like any
     * other unlisted path. */
    '.cache/render.bin',
  ])('gives %s the authored default', (path) => {
    expect(classify(path)).toStrictEqual(unlistedPathClassification);
  });

  it('answers the same for the directory itself and for anything beneath it', () => {
    expect(classify('.git').agentAccess).toBe('hidden');
    expect(classify('.git/objects/ab/cdef').agentAccess).toBe('hidden');
    expect(classify('/.git/HEAD').agentAccess).toBe('hidden');
  });

  /* CI1, ruling EQ1: a repository nested in the design — a vendored dependency,
   * a submodule, a second Tau project — is the control plane wherever it sits.
   * A `.git` with no children is a worktree or submodule pointer file, which
   * names the real store somewhere else, so it is covered by the same row. */
  it.each(['vendor/lib/.git/hooks/pre-commit', 'a/b/.jj/x', 'sub/.git'])(
    'should keep %s in the control plane whatever its depth',
    (path) => {
      expect(classify(path)).toStrictEqual({
        class: 'control-plane',
        versioned: false,
        agentAccess: 'hidden',
        watch: 'none',
      });
    },
  );

  /* G0-3: `classify` takes the first matching row, so a row that matched at the
   * project root used to claim a control plane nested inside it — the cache row
   * for `node_modules`, and the authored `.tau/machines` and `.tau/parameters`
   * rows, which made a vendored store *versioned* and captured into every
   * revision. The control plane answers before the family it sits inside. */
  it.each([
    'node_modules/pkg/.git/hooks/pre-commit',
    '.tau/machines/x/.git/config',
    '.tau/parameters/x/.git/config',
    'exports/x/.git/config',
    '.tau/chats/x/.git/config',
  ])('should answer the control plane for %s rather than the family it sits inside', (path) => {
    expect(classify(path)).toStrictEqual(controlPlane);
  });

  /* What the answer above rests on, stated where a reordering would break it. */
  it('should order the control-plane rows before every other row', () => {
    const rows = pathRegistry.filter((row) => row.class === 'control-plane');

    expect(pathRegistry.slice(0, rows.length)).toStrictEqual(rows);
  });

  /* G0-1, G0-5: every filesystem a `NodeFsProvider` runs on folds case, and
   * Win32 folds trailing dots and spaces as well, so each of these spellings
   * opens the real store while a byte comparison calls it the user's content.
   * The fold is unconditional: a genuinely separate `.GIT` directory on a
   * case-sensitive disk being hidden is the fail-closed answer, and asking the
   * provider would make the mask depend on where the project sits. */
  it.each([
    '.Git/config',
    '.GIT/config',
    '.giT',
    '/.Git/config',
    'vendor/lib/.Git/hooks/pre-commit',
    'vendor/lib/.GIT',
    '.git.',
    '.git ',
    'vendor/.GIT. ',
    'vendor/.git./hooks/pre-commit',
    '.JJ',
    'a/b/.Jj/x',
    '.jj.',
    /* `.tau/binding.json` names the store this project is bound to, so a
     * spelling the filesystem folds onto it is the same control file. */
    '.TAU/Binding.JSON',
  ])('should fold %s onto the control plane on every filesystem', (path) => {
    expect(classify(path)).toStrictEqual(controlPlane);
  });

  /* `.tau` is Tau's namespace rather than a name a person claims, so a first
   * segment the filesystem folds onto it is classified as `.tau` is: on a
   * case-insensitive disk `.TAU/chats/**` *is* the agent's durable log, and
   * calling it authored made it agent-writable and captured it into revisions. */
  it.each(['.TAU/chats/c1.json', '.Tau/chats/c1/events.jsonl', '.tau./chats/c1.json'])(
    'should answer the records row for %s',
    (path) => {
      expect(classify(path)).toStrictEqual({
        class: 'records',
        versioned: false,
        agentAccess: 'read-only',
        watch: 'ui',
      });
    },
  );

  it('should keep a folded `.tau` control writable and a folded generated one unversioned', () => {
    expect(classify('.TAU/parameters/main.json')).toStrictEqual(unlistedPathClassification);
    expect(classify('.TAU/Machines/printer.json')).toStrictEqual(unlistedPathClassification);
    expect(classify('.tau./types/kernel.d.ts')).toMatchObject({ versioned: false, agentAccess: 'read-write' });
  });

  /* A family no row names falls to the reserved answer through the folded
   * spelling too. */
  it.each(['.Tau/retired.json', '.TAU/Foo/x', '.tau./unknown/y'])(
    'should give %s the reserved `.tau` answer',
    (path) => {
      expect(classify(path)).toStrictEqual(reservedTauPathClassification);
    },
  );

  /* G0b-8, G0b-9: one rule, every row. `portable-tree` has always refused a
   * revision tree carrying a case alias of a reserved path, so a spelling the
   * filesystem folds onto a row was never the user's content — calling it
   * authored only hid the row behind its own spelling and wedged the next
   * commit. `.TAU/Chats/c1.json` answered the reserved default before this
   * (fail-closed either way); it answers the chats row now. */
  it('should fold every row, not only the control plane', () => {
    expect(classify('Exports/model.step')).toMatchObject({ class: 'records', versioned: false });
    expect(classify('Thumbnail.webp')).toMatchObject({ class: 'records', versioned: false });
    expect(classify('Node_Modules/replicad/index.d.ts')).toMatchObject({ class: 'cache', versioned: false });
    expect(classify('.TAU/Chats/c1.json')).toMatchObject({ class: 'records', agentAccess: 'read-only' });
  });

  /* The agent files moved to the conventional paths (`AGENTS.md`, `.agents/skills`). Their old `.tau` paths have
   * no row any more, so whatever a project still keeps there is a reserved `.tau` member: unversioned, and the
   * agent's to read and move, under every spelling. */
  it.each(['.tau/AGENTS.md', '.tau/agents.md', '.TAU/Agents.MD', '.tau/skills/cad/SKILL.md', '.tau/skills'])(
    'should give the retired agent path %s the reserved `.tau` answer',
    (path) => {
      expect(classify(path)).toStrictEqual(reservedTauPathClassification);
    },
  );

  /* Q11/3h C3: full Unicode case folding, as ext4 casefold, APFS and NTFS
   * approximate it, maps the long s (U+017F) onto `s` and the Kelvin sign
   * (U+212A) onto `k`. A lower-case mapping alone leaves `ſ` unchanged, so
   * `exportſ` would have stayed the user's directory beside `exports`. */
  it('should fold the long s and the Kelvin sign as full case folding does', () => {
    expect(classify('exportſ/model.step')).toStrictEqual(classify('exports/model.step'));
    expect(classify('.tau/chatſ/c1.json')).toStrictEqual(classify('.tau/chats/c1.json'));
    expect(classify('.tau/machineſ/printer.json')).toStrictEqual(classify('.tau/machines/printer.json'));
    expect(classify('.tau/loc\u212Afile.json')).toStrictEqual(classify('.tau/lockfile.json'));
    expect(classify('ſrc/part.ts')).toStrictEqual(unlistedPathClassification);
  });

  /* G0b-3: NTFS resolves an alternate data stream to the file it hangs off, so
   * `.git::$INDEX_ALLOCATION/config` opens the real store. A `:` stays legal in
   * a name a person types, so the fold drops the suffix instead of the
   * canonicaliser rejecting the spelling. */
  it('should fold an alternate data stream onto the path it names', () => {
    expect(classify('.git::$INDEX_ALLOCATION/config')).toStrictEqual(controlPlane);
    expect(classify('vendor/.git:$DATA/config')).toStrictEqual(controlPlane);
    expect(classify('notes: draft.md')).toStrictEqual(unlistedPathClassification);
    expect(classify('a:b/c.ts')).toStrictEqual(unlistedPathClassification);
  });

  /* A fold is not a prefix collision: these are ordinary names that merely
   * resemble a row's, and the rows below `.tau/` are root-matched, so a nested
   * `.TAU` is the user's directory like any other. Normalization is in the fold
   * for the reason `portable-tree.ts` applies it, not because it can change an
   * answer — every prefix is ASCII, which normalization never rewrites, so a
   * decomposed path answers by its segments alone. */
  it.each([
    'Café/README.md',
    '.GitHub/workflows/ci.yml',
    '.taurus/main.scad',
    '.tau-old/chats/c1.json',
    'x/.TAU/chats/y',
    '.TAU',
    'Exportsx/model.step',
    'my-exports/model.step',
  ])('should leave %s on the authored default rather than folding it onto a row', (path) => {
    expect(classify(path)).toStrictEqual(unlistedPathClassification);
  });

  it('should classify a decomposed path by its segments', () => {
    expect(classify('café/.git/config')).toStrictEqual(controlPlane);
    expect(classify('café/main.ts')).toStrictEqual(unlistedPathClassification);
  });

  /* A prefix collision is not a fold: these are ordinary names that merely start
   * or end like a control-plane one, and git needs the first four in the tree. */
  it.each([
    '.github/workflows/ci.yml',
    '.gitignore',
    '.gitattributes',
    '.gitmodules',
    'x.git',
    '.git-foo',
    '.gitx',
    'a.git.b',
    'src/.git.old/config',
  ])('should leave %s outside the control plane', (path) => {
    expect(classify(path)).toStrictEqual(unlistedPathClassification);
  });

  /* PP3: a repository store's row matches a path segment, never a root, so its
   * answer cannot depend on how deep the repository sits. Tau's own control
   * files live in a root's `.tau/` and match there only, like every `.tau` row. */
  it('should match every repository store by segment and every .tau control file by root', () => {
    const controlPlane = pathRegistry.filter((row) => row.class === 'control-plane');

    expect(
      controlPlane.filter((row) => row.match !== (row.prefix.startsWith('.tau/') ? 'root' : 'segment')),
    ).toStrictEqual([]);
  });

  /* PP2: hidden is inherited. The mask relies on it for every descent and
   * nothing pinned it — it held because of how the prefix match happened to be
   * written. */
  it.each(pathRegistry.filter((row) => row.agentAccess === 'hidden').map((row) => [row.prefix, row] as const))(
    'should hide every path beneath %s',
    (_prefix, row) => {
      expect(classify(memberOf(row)).agentAccess).toBe('hidden');
      expect(classify(`${memberOf(row)}/deeper/still.bin`).agentAccess).toBe('hidden');
    },
  );

  /* Ruling D29: one repository name on every host. `.tau/revisions` was the
   * browser's second name for the same directory; nothing but the `.git` row may
   * claim the control plane now. */
  it('names the repository once, at .git', () => {
    expect(pathRegistry.filter((row) => row.class === 'control-plane').map((row) => row.prefix)).toStrictEqual([
      '.tau/binding.json',
      '.jj',
      '.git',
      '.tau/staging',
    ]);
  });

  /* Project Git policy: the `.tau` control rows are root-only, like every other
   * `.tau` member, so the generated block's `/.tau/*` head excludes them with no
   * line of their own. Nothing writes either below a project root: the binding
   * belongs to a workspace's own `.tau/` and staging to the storage root's. */
  it('should keep the .tau control rows at the root only', () => {
    expect(classify('.tau/staging/import-x/intent.json')).toStrictEqual(controlPlane);
    expect(classify('packages/kernel/.tau/binding.json')).toStrictEqual(unlistedPathClassification);
    expect(classify('vendor/.tau-staging/x')).toStrictEqual(unlistedPathClassification);
  });

  /* D5: an agent that lists or greps the project never walks into the Project
   * Index's snapshot, and no watcher echoes the index's own write. */
  it('hides the project-root Project Index snapshot from agents and watchers, and only at the root', () => {
    expect(classify('.tau/index/snapshot.json')).toStrictEqual({
      class: 'cache',
      versioned: false,
      agentAccess: 'hidden',
      watch: 'none',
    });
    expect(classify('src/.tau/index/snapshot.json')).toStrictEqual(unlistedPathClassification);
  });

  it('matches a nested node_modules but only a project-root exports', () => {
    expect(classify('node_modules/replicad/index.d.ts').class).toBe('cache');
    expect(classify('packages/kernel/node_modules/x.js').class).toBe('cache');
    expect(classify('exports/model.step').class).toBe('records');
    expect(classify('src/exports/helper.ts')).toStrictEqual(unlistedPathClassification);
  });

  it('does not let a path that merely starts like a reserved one inherit it', () => {
    /* Inside `.tau` the near miss lands on the reserved default, never on the
     * row it resembles: the chats row is read-only, the default is the agent's. */
    expect(classify('.tau/chats-notes.md')).toStrictEqual(reservedTauPathClassification);
    expect(classify('.gitignore-old')).toStrictEqual(unlistedPathClassification);
    expect(classify('thumbnail.webp.bak')).toStrictEqual(unlistedPathClassification);
  });

  /* Ruling P13: no migration deletes a residual `.tau/workspaces` directory, and
   * an unlisted path is otherwise authored, versioned and agent-writable — which
   * would capture the residue into the next revision and hand it to the agent. */
  /* The reserved answer is anchored and segment-bounded: a sibling file whose
   * name merely starts with `.tau`, and a nested `.tau` that is some package's
   * own, are the user's content like any other unlisted path. */
  it.each(['.tau-notes.md', '.taurus/main.scad', 'x/.tau/y', 'src/.tau/parameters/main.json'])(
    'keeps %s on the authored default',
    (path) => {
      expect(classify(path)).toStrictEqual(unlistedPathClassification);
    },
  );

  /* The container itself keeps the authored answer: it holds the authored
   * controls too, and an agent that cannot list `.tau` cannot find them. */
  it('leaves the `.tau` directory itself listable', () => {
    expect(classify('.tau')).toStrictEqual(unlistedPathClassification);
  });

  /* Project print intent fell to the reserved default, hidden from every view,
   * until `.tau/machines` became a directory row of its own: the Print pane
   * could not read or watch its own file. */
  it('should give `.tau/machines` and everything beneath it the authored answer', () => {
    expect(pathRegistry.find((row) => row.prefix === '.tau/machines')).toMatchObject({
      anchored: true,
      match: 'root',
      directory: true,
    });
    expect(classify('.tau/machines')).toStrictEqual(unlistedPathClassification);
    expect(classify('.tau/machines/printer.json')).toStrictEqual(unlistedPathClassification);
    expect(classify('.tau/machines/printer.json.bak')).toStrictEqual(unlistedPathClassification);
    expect(classify('.tau/machines-old/printer.json')).toStrictEqual(reservedTauPathClassification);
  });

  /* eslint-disable no-restricted-syntax -- the retired directory is this case's
   * subject: P13 is the row that makes a residual one harmless. */
  it.each(['.tau/workspaces/w1/main.scad', '.tau/workspaces', '.tau/unknown/y', '.tau/config.json'])(
    'gives %s the reserved `.tau` answer rather than the authored default',
    (path) => {
      expect(classify(path)).toStrictEqual(reservedTauPathClassification);
    },
  );
  /* eslint-enable no-restricted-syntax -- the pin is back on below. */

  it('keeps every unversioned row out of a revision and every versioned row in', () => {
    /* Rows exist to carve exceptions out of a revision. The only versioned rows
     * are the authored `.tau` controls, which exist to carve themselves back
     * out of the reserved `.tau` default, and they answer the authored one. */
    for (const row of pathRegistry.filter((entry) => entry.versioned)) {
      expect(classify(memberOf(row))).toStrictEqual(unlistedPathClassification);
      expect(row.prefix.startsWith('.tau/')).toBe(true);
    }
    expect(classify('src/model.ts').versioned).toBe(true);
    expect(classify('.tau/types/kernel.d.ts').versioned).toBe(false);
  });

  /* R1: a coding agent's per-person local file is the person's on one device.
   * Versioned, it reached every collaborator and Claude Code stopped trusting
   * the grants it saved there; the shared project files beside it stay the
   * project's. */
  it.each(['.claude/settings.local.json', 'CLAUDE.local.md', 'sub/.claude/settings.local.json', 'sub/CLAUDE.local.md'])(
    'should keep the agent-local file %s writable and out of every revision',
    (path) => {
      expect(classify(path)).toStrictEqual({
        class: 'authored',
        versioned: false,
        agentAccess: 'read-write',
        watch: 'ui',
      });
    },
  );

  it.each(['.claude/settings.json', '.claude/commands/review.md', '.claude', 'CLAUDE.md', 'AGENTS.md'])(
    'should keep the shared agent file %s on the authored default',
    (path) => {
      expect(classify(path)).toStrictEqual(unlistedPathClassification);
    },
  );
});
