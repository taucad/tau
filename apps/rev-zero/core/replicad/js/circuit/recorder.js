// The script side of a circuit: gives a circuit script its modules, and writes down what it says.
//
// It computes nothing. A component of the script is called, and a word such as `<resistor>` is written down with its
// properties, its children and its line. What a word means is up to the core (`core/src/tscircuit`), which refuses what it does
// not know. So whatever is no plain value stays visible here as `$not`, and is never left out.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return -- A script and the native side have no types here. */
/* oxlint-disable eslint/no-bitwise -- The repeatable random numbers are 32-bit arithmetic. */
(() => {
  const echo = globalThis.__echo;

  // A script says the same every time it runs, so nothing in it may differ between runs.
  let seed = 1;
  Math.random = () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
    return seed / 4_294_967_296;
  };
  Date.now = () => 0;
  globalThis.Date = class extends Date {
    constructor(...given) {
      super(...(given.length > 0 ? given : [0]));
    }
  };
  // Every script passes through the step that makes it stoppable. Text cannot become code after it.
  const refuse = () => {
    throw new Error('A circuit cannot make code from text');
  };
  // oxlint-disable-next-line eslint/no-empty-function -- Only their kinds matter.
  for (const f of [function () {}, function* () {}, async function () {}, async function* () {}]) {
    Object.defineProperty(Object.getPrototypeOf(f), 'constructor', { value: refuse });
  }
  for (const name of ['eval', 'Function']) {
    Object.defineProperty(globalThis, name, { value: refuse });
  }
  delete globalThis.WebAssembly;
  globalThis.console = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, echo]));

  // The script's own code can change what these lead to, so each is taken before it runs.
  const { isArray } = Array;
  const { entries, fromEntries, getPrototypeOf, hasOwn } = Object;
  const { isFinite: isNumber } = Number;
  const { stringify } = JSON;
  const plain = Object.prototype;

  const Fragment = Symbol('Fragment');

  const modules = {};
  let count = 0;
  /** Where a word stands, as the step before says it: its module, as its place among the program's, and its line. */
  const place = (source) =>
    source && hasOwn(modules, source.fileName) ? [modules[source.fileName].at, source.lineNumber] : null;

  // oxlint-disable-next-line typescript/no-extraneous-class -- Only its kind tells a word from the script's own plain data.
  class Element {
    constructor(said) {
      Object.assign(this, said);
    }
  }

  const flat = (children) =>
    (isArray(children) ? children.flat(Infinity) : [children]).filter(
      (it) => it !== null && it !== undefined && it !== false && it !== true && it !== '',
    );

  /** A value as plain data. */
  const data = (value, depth = 0) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number') {
      return isNumber(value) ? value : { $not: String(value) };
    }
    if (depth > 16) {
      return { $not: 'something too deep' };
    }
    if (value instanceof Element) {
      return { $element: written(value, depth + 1) };
    }
    if (isArray(value)) {
      return value.map((it) => (it === undefined ? null : data(it, depth + 1)));
    }
    if (typeof value === 'object') {
      const kind = getPrototypeOf(value);
      // Two scripts of one circuit may each have an Object of their own, but there is one realm here.
      if (kind !== plain && kind !== null) {
        return { $not: 'a thing with a class' };
      }
      return fromEntries(
        entries(value)
          .filter(([, it]) => it !== undefined)
          .map(([key, it]) => [key, data(it, depth + 1)]),
      );
    }
    return { $not: `a ${typeof value}` };
  };

  const text = (value, at) => ({ word: '#text', at, props: { text: String(value) }, children: [] });
  const written = (it, depth = 0) => {
    if (depth > 200) {
      throw new Error('The circuit is nested too deep');
    }
    return {
      word: it.word,
      at: it.at,
      props: data(it.props),
      children: it.children.map((child) => (child instanceof Element ? written(child, depth + 1) : text(child, it.at))),
    };
  };

  // oxlint-disable-next-line eslint/max-params -- The step that reads JSX decides what it is given.
  const jsx = (type, props, key, _, source) => {
    const { children, ...rest } = props ?? {};
    if (typeof type === 'function') {
      return type(props ?? {});
    }
    if (type === Fragment) {
      return flat(children);
    }
    if (typeof type !== 'string') {
      throw new TypeError(`A component here is ${typeof type}, which is no component`);
    }
    return new Element({
      word: type,
      props: key === undefined ? rest : { key, ...rest },
      children: flat(children),
      at: place(source),
    });
  };

  // `sel.R1.pin1` is the text ".R1 > .pin1", and `sel.net.GND` is "net.GND", as tscircuit has them.
  const names = (get) => new Proxy({}, { get: (_, name) => (typeof name === 'string' ? get(name) : undefined) });
  const sel = names((first) => {
    const second = (name) => (first === 'net' ? `net.${name}` : `.${first} > .${name}`);
    const below = names((name) =>
      first === 'subcircuit' ? names((part) => names((pin) => `.${name} > .${part} > .${pin}`)) : second(name),
    );
    // `sel.U1(MyChip).VCC` says the kind of the chip, for its types alone.
    return new Proxy(() => undefined, {
      get: (_, name) => below[name],
      apply: () => below,
    });
  });

  const missing = (name, path) => {
    const fail = () => {
      if (path === 'tscircuit') {
        throw new TypeError(
          `Rev0 does not have “${name}” of tscircuit. A circuit uses its words, such as <resistor>, and “sel”`,
        );
      }
      throw new TypeError(
        name === 'default' ? `“${path}” has no default export` : `“${path}” does not export “${name}”`,
      );
    };
    return new Proxy(() => undefined, { get: fail, apply: fail, construct: fail });
  };
  const libraries = { 'react/jsx-dev-runtime': { jsxDEV: jsx, Fragment }, tscircuit: { sel } };
  const paths = new WeakMap(entries(libraries).map(([path, library]) => [library, path]));
  const load = (path) => {
    if (hasOwn(libraries, path)) {
      return libraries[path];
    }
    const module = modules[path];
    if (!module) {
      throw new Error(`There is no module “${path}”`);
    }
    if (!module.exports) {
      module.exports = {};
      paths.set(module.exports, path);
      const define = (from) => Object.defineProperties(module.exports, Object.getOwnPropertyDescriptors(from));
      const all = (from) => {
        for (const name of Object.keys(from)) {
          if (name === 'default' || name in module.exports) {
            continue;
          }
          Object.defineProperty(module.exports, name, { get: () => from[name], enumerable: true });
        }
      };
      module.code(load, define, all);
    }
    return module.exports;
  };
  load.names = (from) =>
    new Proxy(from, { get: (_, name) => (name in from ? from[name] : missing(String(name), paths.get(from))) });

  Object.assign(globalThis, {
    __module(path, code) {
      modules[path] = { code, at: count++ };
    },
    /** The tree of what the script at `path` gives, as JSON. */
    __record(path) {
      const { default: main } = load(path);
      if (main === undefined) {
        throw new TypeError('The circuit has no default export. Write “export default () => (<board>…</board>)”');
      }
      const made = typeof main === 'function' ? main({}) : main;
      if (typeof made?.then === 'function') {
        throw new TypeError('The circuit has to answer at once, and this waits for something');
      }
      return stringify(flat(made).map((it) => (it instanceof Element ? written(it) : text(it, null))));
    },
  });
})();
