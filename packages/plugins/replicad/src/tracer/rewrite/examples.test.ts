/**
 * The rewrite against the language on real models (D34): every Replicad example runs as written, rewritten with its plain
 * parameters, and rewritten with traced ones, against a library that only writes down what it is asked. The three must
 * ask for the same operations, in the same order, with the same arguments, and end or throw alike.
 */
/* oxlint-disable typescript/no-restricted-types -- a library of any shape: what it hands out is any object. */
import { runInThisContext } from 'node:vm';
import { rolldown } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import {
  createScalarTracer,
  installScalarRuntime,
  isScalar,
  nodeOf,
  scalarRuntimeKernelModules,
} from '@taucad/scalar-core/tracer';
import { rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import { exampleFiles, exampleNames } from '#tracer/trace.test-utils.js';

installScalarRuntime();
scalarRuntimeKernelModules.add('replicad');

/** Operations one run may ask for: a loop on what a library answers may never end against this one. */
const operationLimit = 20_000;

type Library = Readonly<{ log: string[]; module: (name: string) => unknown }>;

/** A library of any shape: whatever is read of it, called, made or looped over is written down and answered alike. */
const createLibrary = (): Library => {
  const log: string[] = [];
  const names = new WeakMap<object, string>();
  let made = 0;
  const note = (entry: string): void => {
    if (log.length >= operationLimit) {
      throw new Error('operation limit');
    }
    log.push(entry);
  };
  const show = (value: unknown, depth = 0): string => {
    if (isScalar(value)) {
      return show(nodeOf(value)!.value);
    }
    if (typeof value === 'object' && value !== null ? names.has(value) : typeof value === 'function') {
      const name = names.get(value as object);
      if (name !== undefined) {
        return name;
      }
      // A callback: what it does with what a library gives it is part of the order.
      return depth > 3
        ? 'callback'
        : `callback(${show((value as (...given: unknown[]) => unknown)(answer('given')), depth + 1)})`;
    }
    if (typeof value !== 'object' || value === null || depth > 6) {
      return typeof value === 'string' ? JSON.stringify(value) : Object.is(value, -0) ? '-0' : String(value);
    }
    return Array.isArray(value)
      ? `[${value.map((item) => show(item, depth + 1)).join(',')}]`
      : `{${Object.entries(value)
          .map(([key, item]) => `${key}:${show(item, depth + 1)}`)
          .join(',')}}`;
  };
  const answer = (from: string): unknown => {
    made += 1;
    const id = made;
    const name = `${from}#${String(id)}`;
    const members = new Map<PropertyKey, unknown>();
    const target = function () {
      /* Its proxy answers. */
    };
    const proxy: object = new Proxy(target, {
      get(_, key) {
        if (key === Symbol.toPrimitive) {
          return () => (id % 97) + 0.5;
        }
        if (key === Symbol.iterator) {
          return () => [answer(`${name}[0]`), answer(`${name}[1]`)].values();
        }
        if (key === 'then' || typeof key === 'symbol') {
          return undefined;
        }
        if (key === 'length') {
          return 2;
        }
        if (key === 'name') {
          // The runtime names the function it calls.
          return '';
        }
        if (!members.has(key)) {
          members.set(key, answer(`${name}.${key}`));
        }
        return members.get(key);
      },
      set(_, key, value) {
        note(`${name}.${String(key)}=${show(value)}`);
        members.set(key, value);
        return true;
      },
      has: () => true,
      apply(_, self, values) {
        note(
          `${(self === undefined ? undefined : names.get(self as object)) ?? typeof self}:${name}(${values.map((value) => show(value)).join(',')})`,
        );
        return answer('');
      },
      construct(_, values) {
        note(`new ${name}(${values.map((value) => show(value)).join(',')})`);
        return answer('') as object;
      },
    });
    names.set(proxy, name);
    return proxy;
  };
  const modules = new Map<string, unknown>();
  return {
    log,
    module(name) {
      if (!modules.has(name)) {
        modules.set(name, answer(name));
      }
      return modules.get(name);
    },
  };
};

const bundleOf = async (files: ReturnType<typeof exampleFiles>): Promise<string> => {
  const resolve = (specifier: string, importer: string): string | undefined => {
    // An asset's query (`?raw`) says how to load it; every asset loads as its text here.
    const path = new URL(specifier, `file:///${importer}`).pathname.slice(1);
    return [path, path.replace(/\.js$/u, '.ts'), `${path}.ts`, `${path}/index.ts`].find((name) => name in files);
  };
  const bundle = await rolldown({
    input: 'project/main.ts',
    logLevel: 'silent',
    plugins: [
      {
        name: 'project',
        resolveId: (specifier, importer) =>
          importer === undefined
            ? specifier
            : /^[./]/u.test(specifier)
              ? resolve(specifier, importer)
              : { id: specifier, external: true },
        load(id) {
          const content = files[id];
          return typeof content === 'string' && /\.(?:[cm]?[jt]sx?|json)$/u.test(id)
            ? content
            : { code: `export default ${JSON.stringify(String(content))}`, moduleType: 'js' };
        },
      },
    ],
  });
  const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
  await bundle.close();
  return output[0].code;
};

type Main = (...values: unknown[]) => unknown;
type Exports = Readonly<{ default?: Main; main?: Main; defaultParams?: Record<string, unknown> }>;
const run = (code: string, traced: boolean): Readonly<{ log: readonly string[]; end: string }> => {
  const library = createLibrary();
  const module = { exports: {} };
  let end = 'returned';
  try {
    const load = runInThisContext(`(function (require, module, exports) { ${code}\n})`) as (
      ...values: unknown[]
    ) => void;
    load((name: string) => library.module(name), module, module.exports);
    const { main: named, default: main = named!, defaultParams = {} } = module.exports as Exports;
    const given = structuredClone(defaultParams);
    const parameters = traced ? createScalarTracer().parameters(given) : given;
    main(...(main.length > 1 ? [library.module('replicad'), parameters] : [parameters]));
  } catch (error) {
    end = String(error);
  }
  return { log: library.log, end };
};

describe('the rewrite of real models', () => {
  it.each(exampleNames())('%s asks for the same operations', async (example) => {
    const code = await bundleOf(exampleFiles(example));
    const rewrite = rewriteScalarSource({ code, path: 'main.js', program: parseAst(code, { lang: 'js' }, 'main.js') });
    const original = run(code, false);
    // One model exports no function: it is there for the bundler's asset forms, which this bundle leaves out.
    expect(original.log.length > 0).toBe(example !== 'bundler-feature-matrix');
    expect(run(rewrite.code, false)).toEqual(original);
    expect(run(rewrite.code, true)).toEqual(original);
  });
});
