// The script side of the kernel: gives a model its modules and Replicad, and collects its shapes.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return -- Models and the native side have no types here. */
/* oxlint-disable eslint/no-bitwise -- The repeatable random numbers and the font's bytes are 32-bit arithmetic. */
import { modeRgb, parse, useMode } from 'culori/fn';
import * as replicad from 'replicad';

// oxlint-disable-next-line eslint/no-restricted-imports -- Both become one script, and the folder is no package.
import { flat, sides } from './flat.js';

const { __oc: native, __echo: echo } = globalThis;

// In OpenCascade's JavaScript form an enum value is its own name.
const enums =
  /^(TopAbs_|GeomAbs_|BRepOffset_Mode|BRepBuilderAPI_(TransitionMode|WireError)|BRepFill_TypeOfContact|ChFi3d_|BOPAlgo_GlueEnum|Extrema_ExtAlgo)/;
const names = new Proxy({}, { get: (_, name) => name });
replicad.setOC(
  new Proxy(native, {
    get(target, name) {
      if (name in target) {
        return target[name];
      }
      if (typeof name !== 'string') {
        return undefined;
      }
      if (enums.test(name)) {
        return names;
      }
      if (/^[A-Z]/.test(name)) {
        throw new Error(
          name === 'ReplicadMeshExtractor'
            ? 'Rev0 makes the triangles itself, so a model has none to count. A shape has faces, edges, a boundingBox, and measureVolume(shape) and measureArea(shape)'
            : `Rev0 does not have ${name} yet`,
        );
      }
      return undefined;
    },
  }),
);

// A model gives the same shapes every time it runs, so nothing in it may differ between runs.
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
  throw new Error('A model cannot make code from text');
};
// oxlint-disable-next-line eslint/no-empty-function -- Only their kinds matter.
for (const f of [function () {}, function* () {}, async function () {}, async function* () {}]) {
  Object.defineProperty(Object.getPrototypeOf(f), 'constructor', { value: refuse });
}
for (const name of ['eval', 'Function']) {
  Object.defineProperty(globalThis, name, { value: refuse });
}
delete globalThis.WebAssembly;
globalThis.console = Object.fromEntries(['log', 'info', 'error', 'debug'].map((name) => [name, echo]));
// The app tells a warning from what a model only writes down by how it begins.
globalThis.console.warn = (...said) => echo(`Warning: ${said.join(' ')}`);

/** What a name of Replicad is that is no export: a method, or nothing we know. */
const method = (name) => {
  const kinds = [
    [replicad.Drawing, 'a drawing: drawing'],
    [replicad.DrawingPen, 'draw(): draw()'],
    [replicad.Solid, 'a solid: solid'],
    [replicad.Sketch, 'a sketch: sketch'],
    [replicad.FaceFinder, 'a FaceFinder: new FaceFinder()'],
    [replicad.EdgeFinder, 'an EdgeFinder: new EdgeFinder()'],
  ];
  const found = kinds.find(([kind]) => name in kind.prototype);
  return found ? `. It is a method of ${String(found[1])}.${name}(…)` : '';
};
/** Stands for a name that a module does not have. A type may be such a name, and nobody ever uses it, so only its use fails. */
const missing = (name, path) => {
  const where = path === 'replicad' ? 'Replicad' : `“${path}”`;
  const what = name === 'default' ? `${where} has no default export` : `${where} does not export “${name}”`;
  const fail = () => {
    throw new TypeError(path === 'replicad' ? what + method(name) : what);
  };
  return new Proxy(() => undefined, { get: fail, apply: fail, construct: fail });
};
const libraries = { replicad };
const modules = {};
const paths = new WeakMap([[replicad, 'replicad']]);
const load = (path) => {
  if (Object.hasOwn(libraries, path)) {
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

useMode(modeRgb);
/** Red, green and blue as the screen shows them, from 0 to 1, or nothing. */
const paint = ({ color, material }) => {
  // A material's own colour is in proportion to light, not to what the eye sees.
  const base = material?.pbrMetallicRoughness?.baseColorFactor;
  if (base) {
    return base.slice(0, 3).map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  }
  if (color === undefined) {
    return undefined;
  }
  const found = parse(String(color));
  if (!found) {
    echo(`“${color}” is not a colour`);
  }
  return found && [found.r, found.g, found.b];
};
/** How metallic and how rough it is, from 0 to 1, or nothing. */
const finish = ({ metalness, roughness, material }) => {
  const { metallicFactor = metalness, roughnessFactor = roughness } = material?.pbrMetallicRoughness ?? {};
  if (metallicFactor === undefined && roughnessFactor === undefined) {
    return undefined;
  }
  const share = (value, usual) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : usual);
  return [share(metallicFactor, 0), share(roughnessFactor, 0.5)];
};
const outcome = {};
/** A mistake in Replicad's own code names its own shortened variables, which tell nobody anything. */
const failed = (error) => {
  const [first = ''] = String(error?.stack ?? '').split('\n');
  if (error instanceof TypeError && /\((evaluating|In) '/.test(error.message) && !first.includes('module:')) {
    error.message =
      'Replicad failed in this call without saying why. What it was given is mostly the reason: an empty drawing, a size of 0, or an edge with no room for what was asked of it';
  }
  outcome.error = error;
};
const settle = async (value) => {
  try {
    outcome.value = await value;
  } catch (error) {
    failed(error);
  }
};
const part = (entry) => {
  // Replicad's own name for it is `alpha`.
  const { shape = entry, alpha = 1, opacity = alpha } = entry;
  const name = shape === entry ? '' : String(entry.name ?? '');
  if (typeof shape.toSVGPaths === 'function') {
    throw new TypeError('The model is a flat drawing. Extrude it to make a part');
  }
  if (!shape.wrapped) {
    throw new Error('The model gave something that is not a shape');
  }
  const color = shape === entry ? undefined : paint(entry);
  // Replicad gives a density in g/cm³.
  const { material, density, made, flat: sheet } = shape === entry ? {} : entry;
  return {
    shape: shape.wrapped,
    color,
    opacity,
    finish: shape === entry ? undefined : finish(entry),
    name,
    material: [material, material?.id].find((name) => typeof name === 'string') ?? '',
    density: Number.isFinite(density) ? density * 1000 : 0,
    // What has a flat pattern is sheet metal without saying so.
    made: typeof made === 'string' ? made : sheet ? 'sheet-metal' : '',
  };
};
Object.assign(globalThis, {
  __module(path, code) {
    modules[path] = { code };
  },
  /** For text. Read only by models that write some, because reading it takes time. */
  async __font(base64) {
    const at = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const code = new Uint8Array(128);
    for (let i = 0; i < 64; i++) {
      code[at.codePointAt(i)] = i;
    }
    const text = base64.replace(/=+$/, '');
    const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
    for (let i = 0, o = 0; i < text.length; i += 4) {
      const [a, b, c, d] = [0, 1, 2, 3].map((k) => code[text.codePointAt(i + k)] ?? 0);
      const all = (a << 18) | (b << 12) | (c << 6) | d;
      bytes[o++] = all >> 16;
      bytes[o++] = all >> 8;
      bytes[o++] = all;
    }
    await replicad.loadFont(bytes.buffer, 'default');
  },
  /** Most models answer at once, and those must not depend on when the engine settles promises. */
  __start(path, values) {
    try {
      const { default: standard, main = standard, defaultParams } = load(path);
      if (typeof main !== 'function') {
        throw new TypeError('The model has no main function to export');
      }
      const value = main({ ...defaultParams, ...JSON.parse(values) });
      if (typeof value?.then === 'function') {
        void settle(value);
      } else {
        outcome.value = value;
      }
    } catch (error) {
      failed(error);
    }
  },
  __settled: () => 'value' in outcome || 'error' in outcome,
  /** `want` is a number of `RzWant`: the parts, or a text about their flat patterns. */
  __finish(want) {
    if ('error' in outcome) {
      throw outcome.error;
    }
    if (!('value' in outcome)) {
      throw new Error('The model waits for something that never comes');
    }
    const entries = [outcome.value?.shapes ?? outcome.value].flat(Infinity).filter(Boolean);
    const write = [undefined, flat, sides][want];
    return write ? [write(entries)] : entries.map((entry) => part(entry));
  },
});
