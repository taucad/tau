// Asks tscircuit itself what its own tests mean, for `core/examples/tscircuit.rs` to hold Rev0's reader against. It writes
// `core/examples/tscircuit/answers.tsv`: for each piece its file, where in the file it is, and the sum of tscircuit's answer, with a `!`
// where tscircuit found something wrong in it.
// Nothing of tscircuit is copied into this repository. The pieces stay in its source, which is fetched at one commit.
//
// A piece is the JSX that a test gives to `circuit.add(…)`. One that uses a name from outside itself is left out, and so is one
// that was there before. No test is run.
//
//   git clone https://github.com/tscircuit/core /tmp/tscircuit && git -C /tmp/tscircuit checkout da6ca1e
//   bun scripts/tscircuit-answers.ts /tmp/tscircuit core/examples/tscircuit/answers.tsv /tmp/answers [<a checkout of Tau>]
//
// The third path gets each answer in full, to look at where the two differ. It takes a few minutes, and goes on where it was.
/* oxlint-disable typescript/no-explicit-any, typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/prefer-nullish-coalescing -- tscircuit and TypeScript come from a path that is given, so nothing here knows their types. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [source = '', out = '', full = '', tau = resolve(import.meta.dir, '../../..'), worker] = process.argv.slice(
  2,
) as Array<string | undefined>;
const modules = `${tau}/packages/plugins/tscircuit/node_modules`;
const { default: ts } = await import(`${tau}/node_modules/typescript/lib/typescript.js`);

type Piece = { file: string; from: number; to: number; text: string };

/** Every piece, in the order of the files. Places are in bytes. */
const pieces = (): Piece[] => {
  const found: Piece[] = [];
  const seen = new Set<string>();
  const root = `${source}/tests`;
  for (const file of (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.test.tsx'))
    .sort()) {
    const text = readFileSync(`${root}/${file}`, 'utf8');
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: any): void => {
      if (ts.isCallExpression(node) && node.expression.getText().endsWith('.add') && node.arguments.length === 1) {
        let given: any = node.arguments[0];
        while (ts.isParenthesizedExpression(given)) {
          given = given.expression;
        }
        const isPiece = ts.isJsxElement(given) || ts.isJsxSelfClosingElement(given) || ts.isJsxFragment(given);
        if (isPiece && stands(given) && !seen.has(given.getText())) {
          seen.add(given.getText());
          const at = (end: number) => Buffer.byteLength(text.slice(0, end));
          found.push({ file, from: at(given.getStart()), to: at(given.getEnd()), text: given.getText() });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  return found;
};

/** Whether it uses no name from outside itself. */
const stands = (piece: any): boolean => {
  const own = new Set(['undefined', 'Array', 'Object', 'Math', 'String', 'Number', 'Infinity']);
  const names = (it: any): void => {
    if ((ts.isParameter(it) || ts.isVariableDeclaration(it) || ts.isBindingElement(it)) && ts.isIdentifier(it.name)) {
      own.add(it.name.text);
    }
    ts.forEachChild(it, names);
  };
  let stands = true;
  const uses = (it: any): void => {
    if (ts.isTypeNode(it)) {
      return;
    }
    if (ts.isIdentifier(it)) {
      const above = it.parent;
      const isTag = ts.isJsxOpeningElement(above) || ts.isJsxSelfClosingElement(above) || ts.isJsxClosingElement(above);
      const isName =
        (ts.isPropertyAccessExpression(above) && above.name === it) ||
        (ts.isPropertyAssignment(above) && above.name === it) ||
        (ts.isJsxAttribute(above) && above.name === it) ||
        (isTag && /^[a-z]/.test(it.text));
      stands &&= isName || own.has(it.text);
    }
    if (ts.isCallExpression(it) && it.expression.kind === ts.SyntaxKind.ImportKeyword) {
      stands = false;
    }
    ts.forEachChild(it, uses);
  };
  names(piece);
  uses(piece);
  return stands;
};

const kinds = new Map([
  ['simple_push_button', 'pushbutton'],
  ['simple_power_source', 'battery'],
  ['simple_voltage_source', 'voltagesource'],
  ['simple_pin_header', 'pinheader'],
  ['simple_test_point', 'testpoint'],
]);
const numbers = new Map([
  ['resistance', 'resistance'],
  ['capacitance', 'capacitance'],
  ['inductance', 'inductance'],
  ['max_resistance', 'maxResistance'],
  ['frequency', 'frequency'],
  ['voltage', 'voltage'],
  ['current_rating_amps', 'currentRating'],
]);

/** The parts with their pins and numbers, and which pins are one net under which words, as `said` of the example writes it. */
const told = (all: any[]): string => {
  const of = (type: string) => all.filter((it) => it.type === type);
  const circuits = new Map(
    of('source_group')
      .filter((it) => it.is_subcircuit)
      .map((it) => [it.subcircuit_id, it]),
  );
  // An unnamed circuit has no name in tscircuit. Ours is numbered in the order of the tree.
  const unnamed = new Map<string, number>();
  for (const it of circuits.values()) {
    if (it.parent_subcircuit_id && !it.name) {
      const count = (unnamed.get(it.parent_subcircuit_id) ?? 0) + 1;
      unnamed.set(it.parent_subcircuit_id, count);
      it.name = `unnamed_subcircuit${count}`;
    }
  }
  const within = (id: string): string[] => {
    const it = circuits.get(id);
    return it?.parent_subcircuit_id ? [...within(it.parent_subcircuit_id), it.name] : [];
  };
  const ports = of('source_port').filter((it) => it.source_component_id);
  const parts = of('source_component');
  const home = new Map(parts.map((it) => [it.source_component_id, it.subcircuit_id]));
  for (const port of ports) {
    home.set(port.source_component_id, port.subcircuit_id);
  }
  const names = new Map(
    parts.map((it) => [it.source_component_id, [...within(home.get(it.source_component_id)), it.name].join('/')]),
  );
  const called = (port: any) => String(port.pin_number ?? port.name);
  const lines = parts.map((part) => {
    const pins = ports
      .filter((it) => it.source_component_id === part.source_component_id)
      .map((it) => called(it))
      .sort();
    const given = [...numbers].filter(([key]) => typeof part[key] === 'number');
    const said = given.map(([key, name]) => `${name}=${part[key].toExponential(5)}`).sort();
    const kind = kinds.get(part.ftype) ?? String(part.ftype).replace(/^simple_/, '');
    return ['part', names.get(part.source_component_id), kind, ...said, `[${pins.join(' ')}]`].join(' ');
  });
  const up = new Map<string, string>();
  const top = (id: string): string => {
    const above = up.get(id);
    if (above === undefined) {
      up.set(id, id);
      return id;
    }
    return above === id ? id : top(above);
  };
  const nets = of('source_net');
  for (const it of nets) {
    top(it.source_net_id);
  }
  for (const trace of of('source_trace')) {
    const ends = [...trace.connected_source_port_ids, ...trace.connected_source_net_ids];
    for (const end of ends) {
      up.set(top(end), top(ends[0]));
    }
  }
  const sets = new Map<string, { pins: string[]; words: string[] }>();
  const set = (id: string) => sets.get(top(id)) ?? sets.set(top(id), { pins: [], words: [] }).get(top(id))!;
  for (const port of ports.filter((it) => up.has(it.source_port_id))) {
    set(port.source_port_id).pins.push(`${names.get(port.source_component_id)}.${called(port)}`);
  }
  for (const it of nets) {
    set(it.source_net_id).words.push([...within(it.subcircuit_id), it.name].join('/'));
  }
  for (const { pins, words } of sets.values()) {
    if (pins.length + words.length > 0) {
      lines.push(`net [${pins.sort().join(' ')}] ${[...new Set(words)].sort().join(' ')}`.trimEnd());
    }
  }
  return lines.sort().join('\n');
};

/** What tscircuit makes of a piece, or why it makes nothing. Nothing is laid out. */
const answer = async (text: string, lib: any): Promise<string> => {
  const code = ts.transpileModule(`exports.main = () => (${text});`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const made: any = {};
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func -- These are tscircuit's own tests, read at one commit.
  new Function('exports', 'require', code)(made, () => lib.jsx);
  const circuit = new lib.core.RootCircuit({ platform: { autorouter: 'auto', placementDrcChecksDisabled: true } });
  Object.assign(circuit, { pcbDisabled: true, schematicDisabled: true, pcbRoutingDisabled: true });
  circuit.add(lib.react.createElement(made.main, {}));
  const late = new Promise((_resolve, reject) => {
    setTimeout(() => {
      reject(new Error('did not end in 20 s'));
    }, 20_000);
  });
  await Promise.race([circuit.renderUntilSettled(), late]);
  const all = circuit.getCircuitJson();
  const wrong = all
    .filter((it: any) => /^source_.*_error$/.test(it.type))
    .map((it: any) => `error ${String(it.message).split('\n')[0]}`);
  return [told(all), ...wrong].filter(Boolean).join('\n');
};

mkdirSync(full, { recursive: true });
const all = pieces();
const place = (at: number) => `${full}/${String(at).padStart(4, '0')}.txt`;
if (worker !== undefined) {
  const react = await import(`${modules}/react/index.js`);
  const jsx = await import(`${modules}/react/jsx-runtime.js`);
  const lib = {
    core: await import(`${modules}/@tscircuit/core/dist/index.js`),
    react: react.default,
    jsx: jsx.default,
  };
  process.on('unhandledRejection', () => undefined).on('uncaughtException', () => undefined);
  const [part = 0, parts = 1] = worker.split('/').map(Number);
  for (const [at, piece] of all.entries()) {
    if (at % parts === part && !existsSync(place(at))) {
      // Left as it is when the piece takes this program with it.
      writeFileSync(place(at), 'failed: did not end');
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, in its own place.
      const made = await answer(piece.text, lib).catch(
        (error: unknown) => `failed: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`,
      );
      writeFileSync(place(at), made);
    }
  }
  process.exit(0);
}
await Promise.all(
  [0, 1, 2].map(async (part) => {
    while (all.some((_, at) => at % 3 === part && !existsSync(place(at)))) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- It starts again only after the one before has ended.
      await Bun.spawn([process.execPath, import.meta.path, source, out, full, tau, `${part}/3`], {
        stdout: 'ignore',
        stderr: 'ignore',
      }).exited;
    }
  }),
);
const sum = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const rows = all.map((piece, at) => {
  const made = readFileSync(place(at), 'utf8');
  const said = made
    .split('\n')
    .filter((line) => !line.startsWith('error '))
    .join('\n');
  const has = said.length < made.length;
  return [
    piece.file,
    piece.from,
    piece.to,
    sum(piece.text),
    made.startsWith('failed: ') ? 'fails' : `${sum(said)}${has ? '!' : ''}`,
  ].join('\t');
});
writeFileSync(out, `${rows.join('\n')}\n`);
