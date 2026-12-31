/**
 * Ties the proofs of this folder to the program. `tie.json` holds the tables. Usage: `node specs/physics/tie.ts`.
 *
 * 1. The core names no thing and no solver, and does not import the everyday words.
 * 2. The everyday words are the words of the program, case for case and field for field.
 * 3. A number still counts what it counted when it was given its place: what the program says of it says so.
 * 4. Every word has a theorem that says what it means and names it, or a reason why it needs none.
 * 5. The core of the program (`core/src/laws`) names no thing either, and has the cases and fields of the core here.
 *
 * Whether the theorems hold is for Lean (`scripts/specs.sh`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

type Meaning = { readonly theorems?: readonly string[]; readonly choice?: string };
type Tables = {
  readonly core: readonly string[];
  readonly everyday: readonly string[];
  readonly meanings: Readonly<Record<string, Meaning>>;
  readonly helpers: Readonly<Record<string, string>>;
  readonly counts: Readonly<Record<string, Readonly<Record<string, string>>>>;
};

const here = import.meta.dirname;
const app = path.join(here, '../..');
const tables = JSON.parse(readFileSync(path.join(here, 'tie.json'), 'utf8')) as Tables;
const expected = JSON.parse(readFileSync(path.join(here, 'expected.json'), 'utf8')) as {
  readonly lean: { readonly modules: readonly string[] };
};
const problems: string[] = [];

const lean = new Map(
  expected.lean.modules.map((name) => [name, readFileSync(path.join(here, `${name}.lean`), 'utf8')] as const),
);
const withoutComments = (text: string): string => text.replaceAll(/\/-[\S\s]*?-\//g, ' ').replaceAll(/--.*$/gm, ' ');
const everyday = withoutComments(lean.get('Everyday') ?? '');
// The words of a circuit have a file of their own, and are held to a meaning like all others.
const spoken = `${everyday}\n${withoutComments(lean.get('Electronics') ?? '')}`;

// 1.
const things =
  /\b(?:tendon|muscle|spring|rope|hinge|gear|motor|cloth|clay|contact|film|wire|pulley|joint|weld|cable|belt|chain|magnet|resistor|capacitor|coil|diode|mujoco|mjcf|usd|mjc|voxel|boltzmann|drive|friction|damper|actuator)s?\b/i;
for (const module of expected.lean.modules) {
  if (tables.core.includes(module) === tables.everyday.includes(module)) {
    problems.push(`${module}: is in neither or in both of the lists of tie.json`);
  }
}
for (const module of tables.core) {
  const text = lean.get(module) ?? '';
  const thing = things.exec(text);
  if (thing) {
    problems.push(`${module}: names "${thing[0]}", and the core knows no thing and no solver`);
  }
  for (const found of text.matchAll(/^import\s+(\S+)/gm)) {
    if (!tables.core.includes(found[1] ?? '')) {
      problems.push(`${module}: imports ${found[1]}, which is not of the core`);
    }
  }
}

// 2.
const leanBlock = (kind: string, name: string, text = everyday): string => {
  const start = new RegExp(`^${kind} ${name}\\b.*$`, 'm').exec(text);
  if (!start) {
    return '';
  }
  const rest = text.slice(start.index + start[0].length);
  const end = /^\S/m.exec(rest);
  return end ? rest.slice(0, end.index) : rest;
};
const leanCases = (name: string, text?: string): string[] =>
  [...leanBlock('inductive', name, text).matchAll(/\|\s*(\w+)/g)].map((match) => match[1] ?? '');
const leanFields = (name: string, text?: string): string[] =>
  [...leanBlock('structure', name, text).matchAll(/^\s+(\w+)\s*:/gm)].map((match) => match[1] ?? '');

type Named = { readonly name: string; readonly says: string };
/** What an enum or a struct of the program has, each with the comment above it. */
const rust = (file: string, name: string): Named[] => {
  const text = readFileSync(path.join(app, file), 'utf8');
  const start = new RegExp(`^pub (?:enum|struct) ${name}\\b[^{;]*\\{$`, 'm').exec(text);
  const found: Named[] = [];
  if (!start) {
    problems.push(`${name}: is not in ${file}`);
    return found;
  }
  let says = '';
  for (const line of text.slice(start.index + start[0].length + 1).split('\n')) {
    if (line.startsWith('}')) {
      break;
    }
    const comment = /^ {4}\/{3} ?(.*)$/.exec(line);
    const item = /^ {4}(?:pub )?(\w+)/.exec(line);
    if (comment) {
      says = `${says} ${comment[1] ?? ''}`.trim();
    } else if (item) {
      // `by_length` there is `byLength` here.
      const name = (item[1] ?? '').replaceAll(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
      found.push({ name, says });
      says = '';
    }
  }
  return found;
};

const world = 'core/src/world/mod.rs';
const drive = 'core/src/world/drive.rs';
const muscle = 'core/src/world/muscle.rs';
const homes = new Map([
  ['Drive', drive],
  ['Muscle', muscle],
]);
const words = 'core/src/study/words.rs';
const circuit = 'core/src/electric/circuit.rs';
const files: ReadonlyMap<string, string> = new Map([
  ...['Kind', 'Form', 'SoftForm', 'Motion', 'Route', 'GuideKind', 'PullOn', 'Hold'].map(
    (name) => [name, world] as const,
  ),
  ...['StudyKind', 'StudyHold', 'StudyCause'].map((name) => [name, words] as const),
  ...['Wave', 'Is'].map((name) => [name, circuit] as const),
  ['Physics', 'core/analysis/src/problem.rs'] as const,
  ['Stood', 'core/src/electronics/parts.rs'] as const,
]);
const structs = ['Drive', 'Tendon', 'Pull', 'Muscle', 'Breaks'];
const compare = (name: string, ours: readonly string[], theirs: readonly string[]): void => {
  const isSame = ours.length === theirs.length && ours.every((word) => theirs.includes(word));
  if (!isSame || ours.length === 0) {
    problems.push(`${name}: the proofs have [${ours.join(', ')}] and the program has [${theirs.join(', ')}]`);
  }
};
const program = new Map<string, Named[]>();
for (const [name, file] of files) {
  program.set(name, rust(file, name));
  compare(name, leanCases(name, spoken), program.get(name)?.map((item) => item.name) ?? []);
}
for (const name of [...structs, 'MaterialValues']) {
  // What a thing is called has no place in physics.
  program.set(
    name,
    rust(homes.get(name) ?? world, name).filter((item) => item.name !== 'name'),
  );
  const ours = name === 'MaterialValues' ? leanCases('MaterialValue') : leanFields(name);
  compare(name, ours, program.get(name)?.map((item) => item.name) ?? []);
}

// 3.
let counted = 0;
for (const [word, numbers] of Object.entries(tables.counts)) {
  for (const [name, says] of Object.entries(numbers)) {
    const item = program.get(word)?.find((one) => one.name === name);
    if (item?.says.includes(says)) {
      counted += 1;
    } else {
      problems.push(
        `${word}.${name}: its translation takes it as "${says}", and the program says "${item?.says ?? 'nothing'}"`,
      );
    }
  }
}
for (const name of structs) {
  for (const item of program.get(name) ?? []) {
    if (!(item.name in (tables.counts[name] ?? {})) && !['route', 'on', 'muscle'].includes(item.name)) {
      problems.push(`${name}.${item.name}: tie.json does not say what it counts`);
    }
  }
}

// 4.
const statements = new Map<string, string>();
for (const text of lean.values()) {
  for (const match of withoutComments(text).matchAll(/^theorem\s+(\S+)([\S\s]*?):=/gm)) {
    statements.set(match[1] ?? '', match[2] ?? '');
  }
}
const defined = new Set(
  [...spoken.matchAll(/^(?:noncomputable )?(?:def|structure|inductive)\s+(\S+)/gm)].map((match) => match[1] ?? ''),
);
for (const match of spoken.matchAll(/^(?:structure|inductive)\s+(\S+)/gm)) {
  const type = match[1] ?? '';
  if (!(type in tables.meanings) && !(type in tables.helpers)) {
    problems.push(`${type}: has no meaning and no reason in tie.json`);
  }
}
for (const name of [...Object.keys(tables.meanings), ...Object.keys(tables.helpers)]) {
  if (!defined.has(name)) {
    problems.push(`${name}: is in tie.json and neither in Everyday.lean nor in Electronics.lean`);
  }
}
for (const [word, { theorems = [], choice = '' }] of Object.entries(tables.meanings)) {
  if (theorems.length === 0 && choice === '') {
    problems.push(`${word}: has no theorem that says what it means, and no reason`);
  }
  for (const name of theorems) {
    if (!new RegExp(`(?<![\\w.])${word}(?!\\w)`).test(statements.get(name) ?? '')) {
      problems.push(`${word}: the theorem ${name} does not exist or does not name it`);
    }
  }
}

// 5.
const laws = 'core/src/laws';
for (const file of readdirSync(path.join(app, laws))) {
  // A method of the language is no thing.
  const thing = things.exec(readFileSync(path.join(app, laws, file), 'utf8').replaceAll('.chain(', '('));
  if (thing) {
    problems.push(`${laws}/${file}: names "${thing[0]}", and the core knows no thing and no solver`);
  }
}
const core = tables.core.map((module) => withoutComments(lean.get(module) ?? '')).join('\n');
const lower = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1);
const inCore = (name: string, file: string, ours: readonly string[]): void => {
  const theirs = rust(`${laws}/${file}.rs`, name).map((item) => lower(item.name));
  compare(`${laws}/${file}.rs ${name}`, ours, theirs);
};
inCore('Shape', 'part', leanCases('Law', core));
inCore('Now', 'rules', leanCases('Law', core));
inCore('Signal', 'part', leanCases('Signal', core));
inCore('Prim', 'part', leanCases('Prim'));
inCore('Region', 'region', leanCases('Enc'));
inCore('Dim', 'quantity', leanFields('Dim', core));
inCore('Counts', 'question', leanCases('Counts', core));
inCore('Asks', 'question', leanCases('Asks', core));
for (const name of ['First', 'Free', 'Limit', 'Question']) {
  inCore(name, 'question', leanFields(name, core));
}
// How many measures a part has is the length of its list there.
const partFields = leanFields('Part', core).filter((field) => field !== 'k');
inCore(
  'Part',
  'part',
  partFields.map((field) => (field === 'measure' ? 'measures' : field)),
);

for (const problem of problems) {
  console.error(problem);
}
console.log(
  `specs/physics: ${program.size} types tied to the program, ${counted} numbers, ` +
    `${Object.keys(tables.meanings).length} words with a meaning, ${problems.length} problems`,
);
process.exitCode = problems.length === 0 ? 0 : 1;
