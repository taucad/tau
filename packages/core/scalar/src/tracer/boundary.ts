/**
 * The boundary of the trace: what the tracer is proven to observe, and what happens to everything else.
 *
 * Rewritten code reaches other code in few ways, and each has one door here. Code outside the script (a built-in) may
 * have primitives and pure data. A scalar in either becomes its number, in place, and its parameters record an escape. For
 * anything else (a function, a class instance, an accessor, a graph past the bound) and for every way to change what
 * the engine or a built-in does on its own (a well-known symbol, a write to a built-in, a class over most of them, a
 * proxy, compiled text, another library), the trace cannot say what was read: `leak` makes every parameter structural.
 * So a construct nobody thought of costs levels, never correctness.
 */
/* oxlint-disable typescript/no-restricted-types -- what a script can hold: any object, and the end of a prototype chain. */
import { nodeOf } from '#tracer/scalar.js';
import type { ScalarEscapeCategory } from '#tracer/scalar.js';

export type AnyFunction = (...values: unknown[]) => unknown;

/** Objects and properties one run may show outside code before the trace gives up: a count, so the answer is stable. */
const walkLimit = 262_144;
let walked = 0;
const listeners = new Set<(detail: string) => void>();

/**
 * Be told of everything the trace cannot follow while rewritten code runs. Hand each detail to `ScalarTracer.leak`. Observe
 * the modules' own evaluation too: what it sets up reaches the run.
 * @param listener - Called with what leaked and where.
 * @returns A function that stops observing.
 * @public
 */
export function observeScalarLeaks(listener: (detail: string) => void): () => void {
  if (listeners.size === 0) {
    walked = 0;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The trace lost sight of a value: no parameter can be better than structural. */
export const leak = (detail: string): void => {
  for (const listener of listeners) {
    listener(detail);
  }
};

export const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

/** Whether functions are built-ins; platform objects are marked below. */
const builtIns = new WeakMap<object, boolean>();
/** No expression here or below: a test of one would change `RegExp.$1`, which a script can read. */
const isNativeText = (text: string): boolean => text.slice(text.lastIndexOf('{') + 1, -1).trim() === '[native code]';
export const isBuiltIn = (value: object): boolean => {
  let known = builtIns.get(value);
  if (known === undefined) {
    known = typeof value === 'function' && isNativeText(Function.prototype.toString.call(value));
    builtIns.set(value, known);
  }
  return known;
};
/** A function of another library: it has what a built-in has. */
export const asOutside = (value: object): void => {
  builtIns.set(value, true);
};
/** A function that stands for a script's own though the engine made it (`bind`). */
export const asScript = <T extends object>(value: T): T => {
  builtIns.set(value, false);
  return value;
};
// Namespaces (`Math`), and what a platform writes in JavaScript (Node: `structuredClone`, `URL`).
for (const { value } of Object.values(Object.getOwnPropertyDescriptors(globalThis)) as Array<{ value?: unknown }>) {
  for (const item of [value, (value as AnyFunction | undefined)?.prototype as unknown]) {
    if (isObject(item)) {
      builtIns.set(item, true);
      for (const { value: held } of Object.values(Object.getOwnPropertyDescriptors(item)) as Array<{
        value?: unknown;
      }>) {
        if (typeof held === 'function') {
          builtIns.set(held, true);
        }
      }
    }
  }
}

/** Functions of the kernel library, which resolves scalars at its own seam, and their names. */
export const kernelFunctions = new WeakMap<object, string>();
/** Prototypes of the kernel library's classes. */
const kernelPrototypes = new WeakSet();
/** Tell the boundary what the kernel library exports. */
export const trustKernel = (namespace: object): void => {
  for (const [name, value] of Object.entries(namespace as Record<string, unknown>)) {
    if (typeof value === 'function') {
      kernelFunctions.set(asScript(value), name);
      const { prototype } = value as { prototype?: unknown };
      if (isObject(prototype)) {
        kernelPrototypes.add(prototype);
      }
    }
  }
};
/**
 * Whether a value is an object of a class of the kernel library.
 * @param value - Any value.
 * @returns `true` for one, also behind the proxy `ScalarTracer.read` gives.
 * @public
 */
export const isKernelObject = (value: unknown): value is object => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  let holder = prototypeOf(value);
  while (holder && !kernelPrototypes.has(holder)) {
    holder = prototypeOf(holder);
  }
  return holder !== null;
};

/**
 * One answer of the kernel library to a script: what a function or a method gave or threw, or what a member holds.
 * @public
 */
export type KernelAnswer = Readonly<{
  /** The exported function, class or member. */
  member: PropertyKey;
  /** The library object asked, if any. */
  receiver: unknown;
  /** What the script gave, or compares the object with. */
  values: readonly unknown[];
  /**
   * `read`: a member that is not called. `call`: a function, a method or a constructor. `test`: what the object is.
   * `write`: a member that is assigned.
   */
  kind: 'read' | 'call' | 'test' | 'write';
  answer?: unknown;
  hasThrown?: boolean;
}>;
let kernelObserver: ((answer: KernelAnswer) => void) | undefined;

/**
 * Be told of every answer the kernel library gives rewritten code. The library's own seam reports the numbers; whether
 * any other answer may change with a parameter is the observer's to say.
 * @param library - The library's exports.
 * @param observer - Called with each answer, before the script has it.
 * @returns A function that stops observing.
 * @public
 */
export function observeKernelAnswers(library: object, observer: (answer: KernelAnswer) => void): () => void {
  trustKernel(library);
  const previous = kernelObserver;
  kernelObserver = observer;
  return () => {
    kernelObserver = previous;
  };
}

/** Report an answer and give it. */
export const answered = <T>(event: Omit<KernelAnswer, 'answer'>, answer: T): T => {
  kernelObserver?.({ ...event, answer });
  return answer;
};
/** Call the kernel library and report what it answers. */
export const askKernel = (
  { kind = 'call', ...event }: Omit<KernelAnswer, 'answer' | 'kind'> & Partial<Pick<KernelAnswer, 'kind'>>,
  ask: () => unknown,
): unknown => {
  let answer: unknown;
  try {
    answer = ask();
  } catch (error) {
    kernelObserver?.({ ...event, kind, hasThrown: true });
    throw error;
  }
  return answered({ ...event, kind }, answer);
};
/** A value whose members are about to be taken unseen (a spread, a pattern, `in`): not one of the library's objects. */
export const open = <T>(value: T): T => {
  if (isKernelObject(value)) {
    leak('an object of the kernel library is taken apart');
  }
  return value;
};
/** Classes of the script, and their prototypes. */
const scriptClasses = new WeakSet();
/** Built-ins a script's class may extend: what they do with an instance reads nothing a script put in it. */
const openClasses = new Set<unknown>([Function.prototype, Object, Map, Set, WeakMap, Error, TypeError, RangeError]);

const prototypeOf = (value: unknown): object | null => Object.getPrototypeOf(value) as object | null;

/** A class the script defines. */
export const own = (target: AnyFunction): void => {
  const base = prototypeOf(target)!;
  if (!scriptClasses.has(base) && !openClasses.has(base)) {
    leak(`a class over ${(base as AnyFunction).name}`);
  }
  scriptClasses.add(target).add(target.prototype as object);
};
/** Whether `new target(...)` hands its arguments to a built-in the class extends. */
export const extendsBuiltIn = (target: object): boolean => {
  let base = target;
  while (scriptClasses.has(base)) {
    base = prototypeOf(base)!;
  }
  return base !== target && base !== Function.prototype;
};
/** A function used as a constructor: what it makes is the script's. */
export const asClass = (target: AnyFunction): void => {
  if (!kernelFunctions.has(target) && !scriptClasses.has(target)) {
    scriptClasses.add(target.prototype as object);
  }
};

const dataPrototypes = new Set<unknown>([
  null,
  Object.prototype,
  Array.prototype,
  RegExp.prototype,
  Date.prototype,
  ArrayBuffer.prototype,
]);

/** Whether a value is a built-in's own object (a `Map`, a `Date`): a script puts nothing in it that shows here. */
const isBuiltInInstance = (value: object): boolean => {
  const prototype = prototypeOf(value);
  return typeof value !== 'function' && prototype !== null && !dataPrototypes.has(prototype) && isBuiltIn(prototype);
};
/** Whether what a value holds cannot be read here: an instance of a class of the script, or a built-in's object. */
export const isOpaque = (value: object): boolean => scriptClasses.has(prototypeOf(value)!) || isBuiltInInstance(value);

/** A value as outside code may have it. `detail` names that code. */
export const cross = (value: unknown, category: ScalarEscapeCategory, detail: string): unknown => {
  const traced = nodeOf(value);
  if (traced) {
    traced.owner.escape(traced, category, detail);
    return traced.value;
  }
  if (!isObject(value)) {
    return value;
  }
  const pending = new Set([value]);
  for (const item of pending) {
    walked += 1;
    if (typeof item === 'function' ? isBuiltIn(item) : ArrayBuffer.isView(item)) {
      continue;
    }
    const isData = typeof item !== 'function' && dataPrototypes.has(prototypeOf(item));
    for (const key of isData && walked < walkLimit ? Reflect.ownKeys(item) : [undefined]) {
      walked += 1;
      const held = key === undefined ? undefined : Object.getOwnPropertyDescriptor(item, key);
      const node = nodeOf(held?.value);
      node?.owner.escape(node, category, detail);
      if (
        walked > walkLimit ||
        !held ||
        !('value' in held) ||
        // The script cannot tell a scalar from its number, so its own object may hold the number from here on.
        (node && !Reflect.defineProperty(item, key!, { value: node.value }))
      ) {
        leak(`${detail} is given more than plain data`);
        if (walked > walkLimit) {
          return value;
        }
      } else if (!node && isObject(held.value)) {
        pending.add(held.value);
      }
    }
  }
  return value;
};

/** The receiver of a built-in method: a built-in's own object holds nothing the method compares. */
export const crossReceiver = (value: unknown, detail: string): unknown =>
  isObject(value) && !nodeOf(value) && (isBuiltIn(value) || isBuiltInInstance(value))
    ? value
    : cross(value, 'built-in', detail);

const hooks = new Set<unknown>(
  Object.values(Object.getOwnPropertyDescriptors(Symbol)).map(({ value }) => value as unknown),
);

/** A computed key. A well-known symbol, or another prototype, changes what the engine does with an object, unseen. */
export const crossKey = (value: unknown): unknown => {
  if (value === '__proto__' || (typeof value === 'symbol' && hooks.has(value))) {
    leak(`${String(value)} is used`);
  }
  return cross(value, 'key', 'computed key');
};

/** An object of the script that only the script reads: not a built-in, its prototype, or the kernel's. */
export const isOrdinary = (target: object): boolean => {
  const prototype = prototypeOf(target);
  return (
    !isBuiltIn(target) &&
    (typeof target === 'function'
      ? !kernelFunctions.has(target)
      : prototype === null ||
        prototype === Object.prototype ||
        prototype === Array.prototype ||
        scriptClasses.has(prototype))
  );
};

const hasScriptSetter = (target: object, key: PropertyKey): boolean => {
  for (let holder: object | null = target; holder; holder = prototypeOf(holder)) {
    const held = Object.getOwnPropertyDescriptor(holder, key);
    if (held) {
      return held.set !== undefined && !isBuiltIn(held.set);
    }
  }
  return false;
};

/** `target[key] = value`. Anything but the script's own objects may read what it is given. */
export const write = (target: unknown, key: PropertyKey, value: unknown): unknown => {
  let given = value;
  let at = key;
  if (isObject(value) && isObject(target)) {
    // An object used as a key is converted once, and only here.
    [at] = isObject(key) ? (Reflect.ownKeys({ [key]: 0 }) as [PropertyKey]) : [key];
    if (((Array.isArray(target) && at in Array.prototype) || !isOrdinary(target)) && !hasScriptSetter(target, at)) {
      if (!nodeOf(value)) {
        leak(`an object is written to one the script did not make`);
      }
      given = cross(value, 'built-in', String(at));
    }
  }
  if (isKernelObject(target)) {
    // Whatever its setter does with the value, the object is another one after it.
    askKernel({ member: at, receiver: target, values: [value], kind: 'write' }, () => {
      (target as Record<PropertyKey, unknown>)[at] = given;
    });
  } else {
    (target as Record<PropertyKey, unknown>)[at] = given;
  }
  return value;
};
