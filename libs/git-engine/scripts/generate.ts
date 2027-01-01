/**
 * Reads `GitRules.lean` and writes `GitPrograms.lean`: each rule as data (`Code`), with a proof that the
 * data means the same as the rule. Nothing here has to be trusted: a mistake makes a proof fail. Then Lean
 * checks those proofs and prints the Rust, its trial and the model's answers to `specs/lean/corpus/*.expected`.
 *
 * Usage: node libs/git-engine/scripts/generate.ts [--check]
 *
 * `--check` writes nothing and fails when `GitPrograms.lean` is not current. The Lean tier
 * (`pnpm nx formal:lean git-engine`) holds the Rust to it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const lean = path.join(import.meta.dirname, '../specs/lean');
const source = readFileSync(path.join(lean, 'GitRules.lean'), 'utf8')
  .replaceAll(/\/-[\S\s]*?-\//g, (comment) => comment.replaceAll(/[^\n]/g, ' '))
  .replaceAll(/--.*$/gm, '');

type Kind = 'bool' | 'nat' | 'enum';
type Type = { readonly kind: Kind | 'structure'; readonly name: string };
type Field = { readonly name: string; readonly type: Type };
/** An expression: how Lean writes it as `Code`, and what it is. */
type Code = { readonly kind: Kind; readonly text: string; readonly enumeration?: string };
type Value = Code | { readonly kind: 'structure'; readonly name: string; readonly fields: ReadonlyMap<string, Value> };
type Rule = {
  readonly name: string;
  readonly inputs: readonly Field[];
  readonly output: Type;
  readonly body: readonly string[];
};

const enumerations = new Map<string, readonly string[]>();
const structures = new Map<string, readonly Field[]>();
const rules = new Map<string, Rule>();

const fail = (message: string): never => {
  throw new Error(message);
};

const typeOf = (name: string): Type =>
  name === 'Bool'
    ? { kind: 'bool', name }
    : name === 'Nat'
      ? { kind: 'nat', name }
      : enumerations.has(name)
        ? { kind: 'enum', name }
        : structures.has(name)
          ? { kind: 'structure', name }
          : fail(`unknown type ${name}`);

const fieldsIn = (names: string, type: string): Field[] =>
  names
    .trim()
    .split(/\s+/)
    .map((name) => ({ name, type: typeOf(type) }));

const tokensOf = (text: string): string[] =>
  text.match(/:=|==|&&|\|\||\.?[A-Za-z_][\w']*(?:\.[A-Za-z_]\w*)*|\d+|[(){}⟨⟩,!<≤+-]|\S/gu) ?? [];

for (const block of source.split(/\n(?=inductive |structure |def )/)) {
  const text = block.split(/\nend |\nnamespace /)[0] ?? '';
  const [, keyword, name] = /^(inductive|structure|def)\s+([\w']+)/.exec(text) ?? ['', '', ''];
  if (name === '') {
    continue;
  }
  if (keyword === 'inductive') {
    enumerations.set(
      name,
      [...(text.split('deriving')[0] ?? '').matchAll(/\|\s*([\s\w]*?)(?=\||$|\n)/g)]
        .map((match) => (match[1] ?? '').trim())
        .filter((item) => item !== ''),
    );
  } else if (keyword === 'structure') {
    structures.set(
      name,
      [...(text.split('deriving')[0] ?? '').matchAll(/^ {2}(\w[\w ]*?)\s*:\s*(\w+)\s*$/gm)].flatMap((match) =>
        fieldsIn(match[1] ?? '', match[2] ?? ''),
      ),
    );
  } else {
    const [, inputs = '', output = '', body = ''] =
      /^def\s+[\w']+((?:\s*\([^)]*\))*)\s*:\s*(\w+)\s*:=([\S\s]*)$/.exec(text) ?? fail(`cannot read ${name}`);
    rules.set(name, {
      name,
      inputs: [...inputs.matchAll(/\(([^):]*):\s*(\w+)\)/g)].flatMap((match) =>
        fieldsIn(match[1] ?? '', match[2] ?? ''),
      ),
      output: typeOf(output),
      body: tokensOf(body),
    });
  }
}

const camel = (name: string): string =>
  name.replace(/'$/, '').replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const pascal = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);
/** Names that are words of Rust. */
const rustName = (name: string): string => (name === 'nothing' ? 'nothing' : camel(name));

const caseOf = (enumeration: string, name: string): Code => {
  const place = (enumerations.get(enumeration) ?? []).indexOf(name);
  return place === -1
    ? fail(`${enumeration} has no ${name}`)
    : { kind: 'enum', enumeration, text: `(.case ${String(place)} "${enumeration}::${pascal(name)}")` };
};

const isCode = (value: Value): value is Code => value.kind !== 'structure';
const code = (value: Value): Code => (isCode(value) ? value : fail('a structure where a value was expected'));

const choose = (condition: Code, yes: Value, no: Value): Value => {
  if (isCode(yes) && isCode(no)) {
    if (yes.text === no.text) {
      return yes;
    }
    return { ...yes, text: `(.choose ${condition.text} ${yes.text} ${no.text})` };
  }
  if (isCode(yes) || isCode(no)) {
    return fail('the two sides of an if differ');
  }
  return {
    ...yes,
    fields: new Map(
      [...yes.fields].map(([name, value]) => [name, choose(condition, value, no.fields.get(name) ?? fail(name))]),
    ),
  };
};

/** Works out `body` with the inputs bound in `scope`. Precedence, loosest first: `if`, `||`, `&&`, comparison, `+ -`, `!`. */
const evaluate = (tokens: readonly string[], scope: ReadonlyMap<string, Value>, expected: Type): Value => {
  let at = 0;
  const peek = (): string => tokens[at] ?? '';
  const take = (token?: string): string => {
    const next = peek();
    at += 1;
    return token !== undefined && next !== token
      ? fail(`expected ${token}, found ${next} in ${tokens.slice(Math.max(0, at - 8), at + 3).join(' ')}`)
      : next;
  };
  const make = (kind: Kind, operation: string, ...parts: readonly Value[]): Code => ({
    kind,
    text: `(.${operation} ${parts.map((part) => code(part).text).join(' ')})`,
  });

  const expression = (want?: Type): Value => {
    if (peek() === 'if') {
      take('if');
      const condition = code(or());
      take('then');
      const yes = expression(want);
      take('else');
      return choose(condition, yes, expression(want));
    }
    return or(want);
  };
  const or = (want?: Type): Value => {
    let left = and(want);
    while (peek() === '||') {
      take();
      left = make('bool', 'or', left, and());
    }
    return left;
  };
  const and = (want?: Type): Value => {
    let left = comparison(want);
    while (peek() === '&&') {
      take();
      left = make('bool', 'and', left, comparison());
    }
    return left;
  };
  const comparison = (want?: Type): Value => {
    const left = sum(want);
    const operation = peek();
    if (operation === '==') {
      take();
      const { enumeration } = code(left);
      const right = sum(enumeration === undefined ? undefined : typeOf(enumeration));
      return code(left).kind === 'enum'
        ? make('bool', 'same', left, right)
        : code(left).kind === 'nat'
          ? make('bool', 'equal', left, right)
          : fail('== on Bool');
    }
    if (operation === '<' || operation === '≤') {
      take();
      return make('bool', operation === '<' ? 'less' : 'atMost', left, sum());
    }
    return left;
  };
  const sum = (want?: Type): Value => {
    let left = unary(want);
    while (peek() === '+' || peek() === '-') {
      const operation = take() === '+' ? 'add' : 'sub';
      left = make('nat', operation, left, unary());
    }
    return left;
  };
  const unary = (want?: Type): Value => {
    if (peek() === '!') {
      take();
      return make('bool', 'not', unary());
    }
    return atom(want);
  };
  // oxlint-disable-next-line complexity -- one branch for each form an expression starts with
  const atom = (want?: Type): Value => {
    const token = take();
    if (token === '(') {
      const inner = expression(want);
      take(')');
      return inner;
    }
    if (/^\d+$/.test(token)) {
      return { kind: 'nat', text: `(.nat ${token})` };
    }
    if (token === 'true' || token === 'false') {
      return { kind: 'bool', text: `(.bool ${token})` };
    }
    if (token.startsWith('.')) {
      return caseOf(want?.name ?? fail(`no type for ${token}`), token.slice(1));
    }
    if (token === '⟨') {
      const structure = want?.name ?? fail('no type for ⟨');
      const fields = new Map<string, Value>();
      for (const [index, field] of (structures.get(structure) ?? fail(structure)).entries()) {
        if (index > 0) {
          take(',');
        }
        fields.set(field.name, expression(field.type));
      }
      take('⟩');
      return { kind: 'structure', name: structure, fields };
    }
    if (token === '{') {
      const base = expression();
      if (isCode(base)) {
        return fail('{ with } needs a structure');
      }
      take('with');
      const fields = new Map(base.fields);
      do {
        const name = take();
        take(':=');
        fields.set(
          name,
          expression((structures.get(base.name) ?? []).find((field) => field.name === name)?.type ?? fail(name)),
        );
      } while (peek() === ',' && take());
      take('}');
      return { ...base, fields };
    }
    const rule = rules.get(token);
    if (rule) {
      const inner = new Map(rule.inputs.map((input) => [input.name, atom(input.type)] as const));
      return evaluate(rule.body, inner, rule.output);
    }
    const [head = '', ...steps] = token.split('.');
    let value = scope.get(head) ?? fail(`unknown name ${token}`);
    for (const step of steps) {
      value = isCode(value) ? fail(`${token} is not a structure`) : (value.fields.get(step) ?? fail(token));
    }
    return value;
  };
  const result = expression(expected);
  return at === tokens.length ? result : fail(`left over: ${tokens.slice(at, at + 6).join(' ')}`);
};

type Input = { readonly path: string; readonly rust: string; readonly type: Type };

const flatInputs = (rule: Rule): Input[] =>
  rule.inputs.flatMap((input) =>
    input.type.kind === 'structure'
      ? (structures.get(input.type.name) ?? []).map((field) => ({
          path: `${input.name}.${field.name}`,
          rust: `${rustName(input.name)}.${rustName(field.name)}`,
          type: field.type,
        }))
      : [{ path: input.name, rust: rustName(input.name), type: input.type }],
  );

const inputCode = (type: Type, place: number): Code => ({
  kind: type.kind as Kind,
  text: `(.${type.kind}In ${String(place)})`,
  ...(type.kind === 'enum' ? { enumeration: type.name } : {}),
});

const flatten = (value: Value, prefix: string): Array<{ readonly path: string; readonly code: Code }> =>
  isCode(value)
    ? [{ path: prefix, code: value }]
    : [...value.fields].flatMap(([name, field]) => flatten(field, `${prefix}.${name}`));

const rustType = (type: Type): string => (type.kind === 'bool' ? 'bool' : type.kind === 'nat' ? 'u64' : type.name);
const local = (at: string): string =>
  at === ''
    ? 'answer'
    : at
        .slice(1)
        .split('.')
        .map((part) => rustName(part))
        .join('_');

const made = (type: Type, at: string): string =>
  type.kind === 'structure'
    ? `${type.name} { ${(structures.get(type.name) ?? []).map((field) => `${rustName(field.name)}: ${made(field.type, `${at}.${field.name}`)}`).join(', ')} }`
    : local(at);

/** The rule called with inputs `i0`, `i1` and so on, in the order of `flatInputs`. */
const call = (rule: Rule): string => {
  let place = 0;
  const next = (): string => {
    place += 1;
    return `i${String(place - 1)}`;
  };
  const values = rule.inputs.map((input) =>
    input.type.kind === 'structure'
      ? `${input.type.name} { ${(structures.get(input.type.name) ?? []).map((field) => `${rustName(field.name)}: ${next()}`).join(', ')} }`
      : next(),
  );
  return `${rustName(rule.name)}(${values.join(', ')})`;
};

const parts: string[] = [
  `import GitCode\nimport GitRules\n\n/-! Generated by \`scripts/reify.ts\` from \`GitRules.lean\`. Do not edit: run \`node libs/git-engine/scripts/generate.ts\`. -/\nnamespace GitRules\n`,
];
const theorems: string[] = [];

for (const [name, cases] of enumerations) {
  parts.push(
    `def ${name}.place : ${name} → Nat\n${cases.map((item, index) => `  | .${item} => ${String(index)}`).join('\n')}\n`,
    `def ${name}.cases : List String := [${cases.map((item) => `"${name}::${pascal(item)}"`).join(', ')}]\n`,
    `theorem same_${name} (a b : ${name}) : (a == b) = Nat.beq a.place b.place := by cases a <;> cases b <;> rfl\n`,
  );
  theorems.push(`same_${name}`);
}

/** Takes the inputs apart and looks at each case of each enumeration: with those known, most sides are the same term. */
const lookAtEachCase = (rule: Rule): string => {
  const apart: string[] = [];
  const cases: string[] = [];
  for (const input of rule.inputs) {
    const fields = input.type.kind === 'structure' ? (structures.get(input.type.name) ?? []) : [];
    if (fields.some((field) => field.type.kind === 'enum')) {
      apart.push(`  obtain ⟨${fields.map((field) => `${input.name}_${field.name}`).join(', ')}⟩ := ${input.name}\n`);
      cases.push(...fields.filter((field) => field.type.kind === 'enum').map((field) => `${input.name}_${field.name}`));
    }
    if (input.type.kind === 'enum') {
      cases.push(input.name);
    }
  }
  return `${apart.join('')}${cases.length === 0 ? '' : `  ${cases.map((name) => `cases ${name}`).join(' <;> ')} <;>\n`}`;
};

const ruleNames: string[] = [];
for (const rule of rules.values()) {
  const inputs = flatInputs(rule);
  let place = 0;
  const scope = new Map<string, Value>(
    rule.inputs.map((input) => {
      if (input.type.kind !== 'structure') {
        place += 1;
        return [input.name, inputCode(input.type, place - 1)];
      }
      const fields = new Map<string, Value>();
      for (const field of structures.get(input.type.name) ?? []) {
        fields.set(field.name, inputCode(field.type, place));
        place += 1;
      }
      return [input.name, { kind: 'structure', name: input.type.name, fields }];
    }),
  );
  const results = flatten(evaluate(rule.body, scope, rule.output), '');
  const id = rule.name.replace(/'$/, '');
  const binders = rule.inputs.map((input) => `(${input.name} : ${input.type.name})`).join(' ');
  const values = (kind: 'bool' | 'nat'): string =>
    `fun ${inputs.some((input) => (kind === 'bool') === (input.type.kind === 'bool')) ? 'p => match p with\n' : '_ => '}${inputs
      .map((input, index) => ({ input, index }))
      .filter(({ input }) => (kind === 'bool') === (input.type.kind === 'bool'))
      .map(
        ({ input, index }) =>
          `      | ${String(index)} => ${input.path}${input.type.kind === 'enum' ? '.place' : ''}\n`,
      )
      .join(
        '',
      )}${inputs.some((input) => (kind === 'bool') === (input.type.kind === 'bool')) ? '      | _ => ' : ''}${kind === 'bool' ? 'false' : '0'}`;
  parts.push(`@[simp] def ${id}In ${binders} : Inputs where\n  bool := ${values('bool')}\n  nat := ${values('nat')}\n`);
  for (const result of results) {
    const definition = `${id}_${local(result.path)}`;
    const call = `(${rule.name} ${rule.inputs.map((input) => input.name).join(' ')})${result.path}${result.code.kind === 'enum' ? '.place' : ''}`;
    parts.push(
      `def ${definition} : Code .${result.code.kind} :=\n  ${result.code.text}\n`,
      `theorem ${definition}_right ${binders} :\n    ${definition}.mean (${id}In ${rule.inputs.map((input) => input.name).join(' ')}) = ${call} := by\n${lookAtEachCase(rule)}  meaning ${definition} ${rule.name} ${id}In\n`,
    );
    theorems.push(`${definition}_right`);
  }
  const signature = `${rustName(id)}(${rule.inputs.map((input) => `${rustName(input.name)}: ${input.type.kind === 'structure' ? input.type.name : rustType(input.type)}`).join(', ')}) -> ${rustType(rule.output)}`;
  parts.push(
    `def ${id}Rule : Rule where\n  signature := "${signature}"\n  inputs := [${inputs.map((input) => `"${input.rust}"`).join(', ')}]\n  results := [${results.map((result) => `⟨"${local(result.path)}", .${result.code.kind}, ${id}_${local(result.path)}⟩`).join(', ')}]\n  made := "${made(rule.output, '')}"\n  kinds := [${inputs.map((input) => (input.type.kind === 'enum' ? `.enum ${input.type.name}.cases` : `.${input.type.kind}`)).join(', ')}]\n  call := "${call(rule)}"\n  answers := [${results
      .map(
        (result) =>
          `"answer${result.path
            .split('.')
            .map((part) => rustName(part))
            .join('.')} as u64"`,
      )
      .join(', ')}]\n`,
  );
  ruleNames.push(`${id}Rule`);
}

const rulesReturn = (name: string): boolean =>
  [...rules.values()].some(
    (rule) =>
      rule.output.name === name || (structures.get(rule.output.name) ?? []).some((field) => field.type.name === name),
  );

const types = [
  ...[...enumerations].map(
    ([name, cases]) =>
      `#[derive(Clone, Copy, Debug, PartialEq, Eq)]\n#[repr(u8)]\npub enum ${name} {\n${cases.map((item) => `    ${pascal(item)},\n`).join('')}}\n`,
  ),
  ...[...structures].map(
    ([name, fields]) =>
      `#[derive(Clone, Copy, Debug, PartialEq, Eq)]\npub struct ${name} {\n${fields.map((field) => `    pub ${rustName(field.name)}: ${rustType(field.type)},\n`).join('')}}\n`,
  ),
].join('\n');

parts.push(
  `def rustTypes : String := ${JSON.stringify(types)}\n`,
  `def allRules : List Rule := [${ruleNames.join(', ')}]\n`,
  'end GitRules\n',
  theorems.map((name) => `#print axioms GitRules.${name}`).join('\n'),
  '',
);

/** Builds what the oracle imports in a directory of its own, then answers each corpus file. */
const printRust = (): void => {
  const version = readFileSync(path.join(lean, 'lean-toolchain'), 'utf8').trim().split(':v')[1] ?? '';
  const tool = path.join(import.meta.dirname, '../../../node_modules/.cache/formal', `lean-${version}`);
  const build = mkdtempSync(path.join(tmpdir(), 'git-rules-'));
  const run = (...options: readonly string[]): string => {
    const result = spawnSync(path.join(tool, 'bin/lean'), options, {
      cwd: lean,
      encoding: 'utf8',
      env: { ...process.env, LEAN_PATH: `${build}:${path.join(tool, 'lib/lean')}` }, // eslint-disable-line @typescript-eslint/naming-convention -- environment variable
    });
    return result.status === 0
      ? result.stdout
      : fail(`lean ${options.join(' ')} failed (is it at ${tool}?)\n${result.stdout}`);
  };
  try {
    for (const module of ['GitRules', 'GitCode', 'GitPrograms']) {
      run('-o', path.join(build, `${module}.olean`), `${module}.lean`);
    }
    for (const request of ['rules', 'trial', 'answers']) {
      writeFileSync(
        path.join(lean, `corpus/${request}.expected`),
        run('--run', 'GitOracle.lean', `corpus/${request}.trace`),
      );
    }
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
};

const target = path.join(lean, 'GitPrograms.lean');
const through = [
  ...[...enumerations.keys()].map((name) => `apply_ite ${name}.place`),
  ...[...structures]
    .filter(([name]) => rulesReturn(name))
    .flatMap(([name, fields]) => fields.map((field) => `apply_ite ${name}.${field.name}`)),
];
const ending = `/-- Ends each proof below: carries the last step inward through every \`if\`, after which both sides are the same term. -/
macro "meaning" code:ident rule:ident inputs:ident : tactic => \`(tactic| first
  | rfl
  | (simp only [$code:ident, $rule:ident, $inputs:ident, Code.mean, writeOrStop, decide_eq_true_eq, ite_self, ${[...enumerations.keys()].map((name) => `same_${name}`).join(', ')},
      ${through.join(', ')}] <;> rfl))
`;
const text = parts
  .join('\n')
  .replace('@[simp] def admitRefIn', `${ending}\n@[simp] def admitRefIn`)
  .replaceAll('@[simp] def', 'def');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== text) {
    fail('GitPrograms.lean is not current: run node libs/git-engine/scripts/generate.ts');
  }
} else {
  writeFileSync(target, text);
  printRust();
}
