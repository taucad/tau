/**
 * Puts one mistake at a time into `GitRules.lean` and checks that a proof fails. A mistake
 * no proof notices is a hole in what is proved.
 *
 * Usage: node libs/git-engine/scripts/mutants.ts
 *
 * Needs Lean: `node tools/formal/src/cli.ts setup --tools lean`. Takes about four minutes on four cores.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';

const lean = path.join(import.meta.dirname, '../specs/lean');
const root = path.join(import.meta.dirname, '../../..');
const version = readFileSync(path.join(lean, 'lean-toolchain'), 'utf8').trim().split(':v')[1] ?? '';
const tool = path.join(root, 'node_modules/.cache/formal', `lean-${version}`);

/** What goes wrong, what the rule says, and what it says instead. */
const mutants: ReadonlyArray<readonly [drift: string, find: string, replace: string]> = [
  ['a branch moves though someone else moved it first', 'else if !f.expected then .stale', 'else if false then .stale'],
  ['a branch points to nothing', 'else if !f.present then .missing', 'else if false then .missing'],
  ['history is replaced', 'else if !f.isNew && !f.forward then .notForward', 'else if false then .notForward'],
  ['a log is rewritten', 'f.log && !f.isNew && !f.grows', 'f.log && f.isNew && !f.grows'],
  [
    'an undecided conflict reaches a branch',
    'else if !f.conflictSpace && f.undecided',
    'else if f.conflictSpace && f.undecided',
  ],
  ['a number is used twice', 'else if f.numbered && !f.numberFree then .numberTaken\n', ''],
  ['half a push is accepted', 'if soFar == .accept then next else soFar', 'if next == .accept then next else soFar'],
  ['a plan is exceeded', 'else if f.planLeft < f.incoming then .overPlan\n', ''],
  ['the manifest names an object that is not stored', 'if w.left ≤ 1 then', 'if w.left ≤ 2 then'],
  ['the manifest is written after a sweep may have run', 'if now - w.started ≤ deadline then', 'if true then'],
  [
    'success is said without an answer',
    'else if e == .noAnswer then ⟨⟨.checking, 0, w.started⟩, .readManifest⟩',
    'else if e == .noAnswer then ⟨⟨.idle, 0, 0⟩, .confirm⟩',
  ],
  [
    'success is said for another push',
    'else if e == .sawAnother then ⟨⟨.idle, 0, 0⟩, .tryLater⟩',
    'else if e == .sawAnother then ⟨⟨.idle, 0, 0⟩, .confirm⟩',
  ],
  ['a pack leaves the manifest before its file is stored', 'listed && !fileStored', 'false'],
  ['a pack stays in the manifest for ever', 'listed && !fileStored', 'listed'],
  ['a manifest carries more than its limit', '&& carried + size ≤ total', ''],
  ['a large pack is put into the manifest', 'size ≤ limit && ', ''],
  ['a listed pack is swept', '!listed && grace <', 'grace <'],
  ['a pack is swept while its push is under way', 'grace < readAt - storedAt', 'true'],
  ['equal packs are never joined', 'size ≤ newer', 'size < newer'],
  ['a client is not sent a pack it lacks', 'listed && !clientHas', 'listed && clientHas'],
  ['a server refuses a version it has not heard of', 'f.allThere && !f.byName', '!f.byName'],
  ['a branch is given as an old manifest has it', '&& !f.byName', ''],
  ['a history ends where a branch was', ' && !f.upToBranch', ''],
  ['a history is measured from an end that is not known', ' && !f.endsElsewhere', ''],
  ['newer work lands on an edit', 'else if d.unsaved || d.busy then .nothing', 'else if d.busy then .nothing'],
  ['newer work lands under a finger', 'else if d.unsaved || d.busy then .nothing', 'else if d.unsaved then .nothing'],
  ['an interrupted landing is not finished', 'if d.landing == .noted then .writeFiles', 'if false then .writeFiles'],
  ['a version is sent before newer work is fetched', 'else if d.behind then .fetch\n', ''],
  ['a device goes quiet with work unsent', 'else if d.ahead then .send\n', ''],
  ['a version made during a send counts as sent', 'ahead := d.ahead && !d.sentNewest', 'ahead := false'],
  [
    'a save that was never recorded is forgotten',
    'unrecorded := d.unrecorded || d.unsaved',
    'unrecorded := d.unrecorded',
  ],
  ['the screen is written over a landing', '!(d.landing == .noted)\n', 'true\n'],
  [
    'a merge is not sent',
    'landing := .none, ahead := true, sentNewest := false',
    'landing := .none, ahead := false, sentNewest := false',
  ],
  ['a deletion takes unsent work with it', 'd.unrecorded || d.ahead || d.landing', 'd.unrecorded || d.landing'],
  ['a removed device is not answered with a seal', 'deviceRemoved || (unsealed', 'deviceRemoved && (unsealed'],
  [
    'anyone can turn a version red',
    'if f.sealForm == .valid && f.sealKey == .trusted && f.covers == .otherContent',
    'if f.sealForm == .valid && f.covers == .otherContent',
  ],
  [
    'a SHA-1 collision shows as good',
    'f.covers == .otherContent then .wrong\n  else if',
    'f.covers == .otherContent then .signed\n  else if',
  ],
  [
    'an unknown key shows as the person',
    'f.classicalForm == .unread || f.classicalKey == .unknown',
    'f.classicalForm == .unread',
  ],
  ['a link opens without permission', 'if !allowed then .notAllowed else ', ''],
  ['a link opens other content', 'else if !hashMatches then .notWhatItNames else', 'else'],
  ['an artifact replaces one nobody has seen', 'if !f.expected then .stale\n  else if !f.lasting', 'if !f.lasting'],
  ['an artifact is of a version that can go', 'else if !f.lasting then .unsaved', 'else if false then .unsaved'],
  ['an empty artifact', 'else if f.files == 0 then .empty', 'else if false then .empty'],
  ['an artifact shows a pointer for a file', 'else if f.elsewhere then .elsewhere', 'else if false then .elsewhere'],
  ['artifacts without end', 'else if f.isNew && f.heldLimit ≤ f.held then .full', 'else if false then .full'],
  [
    'a link is not taken back',
    'if share then if shared then .keep else .make else .drop',
    'if shared then .keep else .make',
  ],
  ['a private artifact is shown', 'member || shared && keyMatches', 'member || keyMatches'],
  ['any key opens', 'member || shared && keyMatches', 'member || shared'],
  ['a member is asked for a key', 'member || shared && keyMatches', 'shared && keyMatches'],
];

const run = async (directory: string, module: string): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawn(path.join(tool, 'bin/lean'), ['-o', `${module}.olean`, `${module}.lean`], {
      cwd: directory,
      env: { ...process.env, LEAN_PATH: `${directory}:${path.join(tool, 'lib/lean')}` }, // eslint-disable-line @typescript-eslint/naming-convention -- environment variable
      stdio: 'ignore',
    });
    child.on('error', () => {
      throw new Error(`no Lean at ${tool}`);
    });
    child.on('close', (status) => {
      resolve(status === 0);
    });
  });

const rules = readFileSync(path.join(lean, 'GitRules.lean'), 'utf8');
const modules = ['ArtifactProofs', 'GitProofs'];

const check = async (find: string, replace: string): Promise<string> => {
  if (find !== '' && rules.split(find).length !== 2) {
    return 'STALE: its text is not in the rules exactly once';
  }
  const directory = mkdtempSync(path.join(tmpdir(), 'git-rules-'));
  try {
    writeFileSync(
      path.join(directory, 'GitRules.lean'),
      rules.replace(find, () => replace),
    );
    if (!(await run(directory, 'GitRules'))) {
      return 'STALE: the rules no longer build';
    }
    for (const module of modules) {
      copyFileSync(path.join(lean, `${module}.lean`), path.join(directory, `${module}.lean`));
      // oxlint-disable-next-line no-await-in-loop -- the second is needed only if the first noticed nothing
      if (!(await run(directory, module))) {
        return 'caught';
      }
    }
    return 'SURVIVED';
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

// Without a mistake every proof must pass, or "caught" would mean nothing.
if ((await check('', '')) !== 'SURVIVED') {
  throw new Error('The proofs do not build');
}
const waiting = [...mutants];
const bad: string[] = [];
await Promise.all(
  Array.from({ length: availableParallelism() }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [drift, find, replace] = next;
      const verdict = await check(find, replace); // oxlint-disable-line no-await-in-loop -- one at a time per core
      console.log(`${verdict}: ${drift}`);
      if (verdict !== 'caught') {
        bad.push(drift);
      }
    }
  }),
);
console.log(`${String(mutants.length - bad.length)} of ${String(mutants.length)} caught`);
process.exitCode = bad.length === 0 ? 0 : 1;
