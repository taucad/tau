/**
 * The one classifier for a project-relative path (A5, Rule 16).
 *
 * Versioning, agent access, visibility and watch plane used to be six private
 * prefix tests that agreed by coincidence: the revision path policy, the
 * generated ignore file, the agent write mask, the restore timeline's
 * `.tau/` test, the project machine's activity test, and the file tree's
 * `node_modules` checks. They are one table here, and every caller asks it.
 *
 * The table is structural, not a glob: its rows are the project's reserved
 * layout as the architecture states it, and a linked checkout classifies its
 * own `.tau/**` exactly as the live one does, so no checkout context is
 * needed to answer.
 *
 * A path no row names is authored, versioned, agent-writable and observed on
 * the UI plane — except inside `.tau`, where the default is
 * {@link reservedTauPathClassification} (P13). The authored `.tau` controls —
 * `.tau/parameters/**` and `.tau/machines/**` — are rows of their own, which is
 * what keeps that default from swallowing them the way a blanket `.tau`
 * exclusion once did.
 *
 * The project's agent files are not among them. They sit where every agent
 * looks for them — `AGENTS.md` at the project root and skills under
 * `.agents/skills` — so they are unlisted paths, authored and versioned like
 * any source file, and need neither a row nor an ignore line.
 *
 * Every row is compared as the filesystem folds it rather than as spelled: one
 * rule, no row that is reserved under one spelling and the user's under another.
 * A revision tree has never been allowed to carry a case alias of a reserved
 * path (`portable-tree.ts`), so calling one authored only moved the failure to a
 * wedged commit. Accepted cost: on a case-sensitive disk a directory a person
 * named `Exports` is Tau's `exports`.
 *
 * @module
 */

import type { PathClassification, PathPolicy } from '#types.js';
import { foldPathSpelling } from '#path-fold.js';

/** One reserved path family and its answers. @public */
export type PathRegistryRow = PathClassification &
  Readonly<{
    /** Project-relative prefix, or the exact path when `directory` is false. */
    prefix: string;
    /**
     * Whether an ignore pattern for this row is anchored at the project root.
     *
     * The generated ignore file's spelling and nothing else. How the row
     * *classifies* a path is {@link PathRegistryRow.match}: one flag meant both
     * once, which is how a nested `.git` became the agent's to write.
     */
    anchored: boolean;
    /**
     * Where the row matches: only at the project root, or wherever its name
     * appears as a path segment.
     *
     * Control-plane rows are `segment` so their answer cannot depend on how deep
     * a repository sits (PP3); the `.tau/*`, `exports` and `thumbnail.webp` rows
     * are `root` because that is the only place they are Tau's.
     */
    match: 'root' | 'segment';
    directory: boolean;
    /**
     * Whether stock Git already leaves this path untracked without a line from
     * Tau: `.git` is Git's own store, which its directory walk never enters. The
     * generated ignore block omits such a row (project Git policy, rule 3).
     * `.jj` is not one: Jujutsu writes its own `.jj/.gitignore` only in a store
     * colocated with Git, so a nested non-colocated store needs Tau's line.
     */
    selfIgnored?: boolean;
  }>;

/**
 * What an unlisted path is.
 *
 * Sources, `tau.json`, `.gitignore` and `.gitattributes` land here: they are
 * the revision. The authored `.tau` controls answer the same, through their own
 * rows — inside `.tau` the default is the reserved one below (P13).
 *
 * @public
 */
export const unlistedPathClassification: PathClassification = Object.freeze({
  class: 'authored',
  versioned: true,
  agentAccess: 'read-write',
  watch: 'ui',
});

/**
 * What an unlisted path *inside* `.tau` is (P13).
 *
 * `.tau` is Tau's own directory, so a member of it that no row names is either
 * a residue of a retired layout — the `.tau/workspaces` trees no migration
 * deletes (I15) — or a family this build does not know. Either way it is not
 * the user's design, so it is never versioned. It is the agent's to read and
 * write like the rest of the project: nothing Tau trusts lives under a name no
 * row declares, and hiding names that do not exist yet is what made the shell
 * mask every spelling of `.tau` (retired 2026-10-31). Watched on the UI plane
 * like the records rows, so the file tree still sees it move.
 *
 * It is the fallback rather than a row because a row would name `.tau` itself:
 * the directory holds the authored controls too, and hiding the container hides
 * their discovery. The generated ignore file excludes it the same way — the
 * members, `/.tau/*`, then each authored control re-included — never `/.tau/`:
 * git cannot re-include a path under an excluded directory, so that one pattern
 * would un-version `.tau/parameters` in the user's own checkout.
 *
 * @public
 */
export const reservedTauPathClassification: PathClassification = Object.freeze({
  class: 'records',
  versioned: false,
  agentAccess: 'read-write',
  watch: 'ui',
});

/**
 * Tau's own directory: the one prefix whose unlisted members answer
 * {@link reservedTauPathClassification}.
 *
 * Exported so the generated ignore block can exclude those members without
 * restating the layout (PP5).
 *
 * @public
 */
export const reservedTauDirectory = '.tau';

/**
 * The reserved project layout, most specific first.
 *
 * `versioned: false` is the single source of the generated ignore file and of
 * every capture exclusion, so the two can no longer drift — which is how
 * `.git/HEAD` and `node_modules` once reached a captured tree.
 *
 * @public
 */
export const pathRegistry: readonly PathRegistryRow[] = Object.freeze([
  /* Control plane: hidden from every composed view, refused before provider
   * I/O. A revision hash never covers its own store — its own or a vendored
   * dependency's, a submodule's, a second project's (EQ1, CI1), which is why
   * the store rows match a segment. Stock Git never walks into `.git`
   * (`selfIgnored`), so only `.jj` takes an ignore line, unanchored; the two
   * `.tau` rows are root-only and fall under the block's `/.tau/*` head (PP5).
   *
   * They lead the table because {@link classify} takes the *first* match: behind
   * the rows below, a store vendored into `node_modules` was the cache's and one
   * under `.tau/parameters` was authored — and therefore versioned, captured into
   * every revision (G0-3). */
  /* The workspace binding: root-only, like every other `.tau` member, so the
   * generated block's `/.tau/*` head already excludes it and it needs no line of
   * its own. Nothing writes it yet; the architecture places it in a workspace's
   * host-private `.tau/`, which is never inside a project. */
  {
    prefix: '.tau/binding.json',
    class: 'control-plane',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'none',
    anchored: true,
    match: 'root',
    directory: false,
  },
  {
    prefix: '.jj',
    class: 'control-plane',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'none',
    anchored: false,
    match: 'segment',
    directory: true,
  },
  {
    prefix: '.git',
    class: 'control-plane',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'none',
    anchored: false,
    match: 'segment',
    directory: true,
    selfIgnored: true,
  },
  /* The storage root's staging directory: bytes a large OPFS write or an import
   * is still writing, moved into place once whole and swept when their writer is
   * gone (I1, I9). It sits in the storage root's own `.tau/`, beside the index
   * snapshot, so it adds no top-level name and no ignore line. */
  {
    prefix: '.tau/staging',
    class: 'control-plane',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'none',
    anchored: true,
    match: 'root',
    directory: true,
  },

  /* Generated from the registry itself on every host, so versioning them would
   * put tooling output into revisions. `.gitignore` and `.gitattributes` are
   * deliberately absent: git needs them in the tree, so they take the authored
   * default. */
  {
    prefix: '.tau/types',
    class: 'authored',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/tsconfig.generated.json',
    class: 'authored',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: false,
  },
  {
    prefix: '.tau/lockfile.json',
    class: 'authored',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: false,
  },

  /* The authored `.tau` controls: the user's own bytes that happen to live in
   * Tau's directory. They answer exactly the authored default and exist only to
   * win over {@link reservedTauPathClassification}. */
  {
    prefix: '.tau/parameters',
    class: 'authored',
    versioned: true,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  /* The project's print intent (`printer.json`). The printers themselves are
   * per-user files outside every project, never here. */
  {
    prefix: '.tau/machines',
    class: 'authored',
    versioned: true,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },

  /* Records are unversioned and travel on their own refs when sync is on.
   * Workbench records are the agent-writable exception; the remaining rows
   * are host-written and read-only to agents. */
  {
    prefix: '.tau/workbench',
    class: 'records',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/chats',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/runs',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/export',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  /* `.tau/transcripts` is *not* a row: W17's reconciliation (W1 review R3)
   * found it is `.tau/chats` under an older name. Nothing has written it since
   * `refactor(api)!: Remove the agent execution plane` deleted its only writer,
   * and nothing ever read it from disk — the two remaining spellings were a
   * synthetic @-mention path and a prompt line, both now pointing at the chat's
   * real log. One records family, one row. */
  {
    prefix: '.tau/artifacts',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/tool-results',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: '.tau/offloaded-tool-results',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  /* Identity belongs to the host lifecycle; changes must reach discovery. */
  {
    prefix: '.tau/project.json',
    class: 'records',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: false,
  },
  /* The per-device trash tombstone the project library mirrors to disk
   * (`use-project-manager.tsx`). It answers exactly the reserved `.tau` default
   * it fell to before; the row exists so the generated ignore file names it and
   * stock Git stops listing it as untracked (R14 R7). */
  {
    prefix: '.tau/library.json',
    class: 'records',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: false,
  },
  {
    prefix: 'exports',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: true,
  },
  {
    prefix: 'thumbnail.webp',
    class: 'records',
    versioned: false,
    agentAccess: 'read-only',
    watch: 'ui',
    anchored: true,
    match: 'root',
    directory: false,
  },

  /* The Project Index's snapshot (D5): regenerable, at the project root only,
   * where every released client already leaves an unlisted `.tau` member
   * unversioned. No agent lists or reads it, and no watcher echoes its writes. */
  {
    prefix: '.tau/index',
    class: 'cache',
    versioned: false,
    agentAccess: 'hidden',
    watch: 'none',
    anchored: true,
    match: 'root',
    directory: true,
  },
  /* Cache: regenerable, never versioned, never transferred, never watched. */
  {
    prefix: '.tau/cache',
    class: 'cache',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'none',
    anchored: true,
    match: 'root',
    directory: true,
  },
  /* A nested `node_modules` is derived too, so the ignore file names it wherever
   * it appears as well. */
  {
    prefix: 'node_modules',
    class: 'cache',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'none',
    anchored: false,
    match: 'segment',
    directory: true,
  },

  /* Agent-local state: a person's own grants and notes for one coding agent on
   * one device, which the agent's CLI writes into the project and documents as
   * never shared. Versioning it published one person's "Always Allow" to every
   * collaborator, and Claude Code distrusts a `settings.local.json` Git tracks,
   * so every grant it saved there was dropped and asked again (R1). Authored —
   * the bytes are the person's, the agent may write them and nothing
   * regenerates them — but never versioned, so capture leaves them out and a
   * copy an older revision carried is removed at the next one while the file
   * stays on disk. The vendor's CLI fixes the path, so it cannot move under
   * `.tau/` (project Git policy rules 5 and 9), and it writes it beside
   * whichever directory it was started in, so the rows match a segment: a
   * person's local file is nobody's design at any depth, and a root-only row
   * with an inner `/` would also mark `.claude` itself reserved to the
   * `@`-mention filter. Codex and Grok keep theirs under their own homes, outside every
   * project, so they need no row; `.claude/settings.json` is the shared,
   * versioned project file and stays authored. */
  {
    prefix: '.claude/settings.local.json',
    class: 'authored',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: false,
    match: 'segment',
    directory: false,
  },
  {
    prefix: 'CLAUDE.local.md',
    class: 'authored',
    versioned: false,
    agentAccess: 'read-write',
    watch: 'ui',
    anchored: false,
    match: 'segment',
    directory: false,
  },
] satisfies readonly PathRegistryRow[]);

/**
 * Whether one row covers one already-normalized path.
 *
 * A `root` row matches at the project root only; a `segment` row matches
 * wherever its prefix sits on segment boundaries, so `lib/node_modules/x` is
 * cache and `vendor/dep/.git/config` is the control plane however deep the
 * repository is. Every row covers itself and everything beneath it: a file
 * row's answer then never depends on whether someone built a directory of that
 * name, and a `.git` that is a worktree or submodule pointer file rather than a
 * directory matches the same way.
 */
const covers = (row: PathRegistryRow, relative: string): boolean => {
  const bounded = `/${relative}/`;
  const pattern = `/${row.prefix}/`;
  return row.match === 'segment' ? bounded.includes(pattern) : bounded.startsWith(pattern);
};

/**
 * Each row's answer alone, built once.
 *
 * A row carries its prefix and matching rules as well as its answer; callers
 * (and equality in tests) get the answer, so the projection happens here rather
 * than on every classified path.
 */
const rowClassifications: readonly PathClassification[] = Object.freeze(
  pathRegistry.map(({ class: storageClass, versioned, agentAccess, watch }) =>
    Object.freeze({ class: storageClass, versioned, agentAccess, watch }),
  ),
);

/**
 * Every row with its prefix folded, so one comparison answers every spelling.
 *
 * Built once at module load. A row's prefix is a literal this repository owns,
 * and every one of them is its own fold today; folding them here keeps a row
 * added with another spelling from being reserved under that spelling alone
 * (G0b-8).
 */
const foldedRegistry: readonly PathRegistryRow[] = Object.freeze(
  pathRegistry.map((row) => Object.freeze({ ...row, prefix: foldPathSpelling(row.prefix) })),
);

/**
 * Classify one project-relative path.
 *
 * @param projectRelativePath - Path relative to the project root; a leading `/` is tolerated.
 * @returns Storage class, whether the bytes are versioned, the agent's access and the watch plane.
 * @public
 *
 * @example <caption>The agent mask asks once</caption>
 * ```typescript
 * import { classify } from '@taucad/filesystem/path-registry';
 *
 * classify('.git/HEAD').agentAccess; // 'hidden'
 * classify('src/part.ts').versioned; // true
 * ```
 */
export const classify = (projectRelativePath: string): PathClassification => {
  const relative = projectRelativePath.replace(/^\/+/u, '');
  /* Fold once, then match every row folded (G0b-8, G0b-9): a spelling the
   * filesystem resolves onto a reserved path is that path, and `portable-tree`
   * has always refused to carry one as the user's content. A path that is
   * already its own fold pays one regex test and allocates nothing. */
  const subject = foldPathSpelling(relative);
  const index = foldedRegistry.findIndex((row) => covers(row, subject));
  return (
    rowClassifications[index] ??
    (subject.startsWith(`${reservedTauDirectory}/`) ? reservedTauPathClassification : unlistedPathClassification)
  );
};

/**
 * Tau's own reserved layout as the port a composed view takes (D6).
 *
 * The one instance every composition site passes: `composeView` never imports
 * this module, so the mask carries no layout of its own and a test can compose
 * a view over a layout that is not Tau's at all.
 *
 * @public
 */
export const tauPathPolicy: PathPolicy = Object.freeze({ classify });
