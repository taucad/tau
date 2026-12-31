/**
 * The one builder for every language: takes what a reader found, says what is wrong with it, and writes the one
 * document, a JSON Schema 2020-12 with units. Whatever is wrong is said and left out, so the document is always usable.
 */
import {
  alike,
  isMeasured,
  isOpaque,
  isPlain,
  measuredIn,
  orderOf,
  parametersIn,
  sameDimension,
  valueOf,
} from '#facts.js';
import type { Dimension, Measured, Reading as Units, Term } from '#facts.js';
import { nearest, saying, show, unitFor, units } from '#units.js';
import type { UnitName } from '#units.js';

/** What a number in a model says about itself, in the unit it is written in. @public */
export type Amount = {
  readonly value?: unknown;
  /** The value in the model's own unit, as the running model has it. Without it, it is worked out from `value`. */
  readonly native?: unknown;
  readonly unit?: UnitName;
  readonly range?: readonly [lowest: number, highest: number];
  readonly step?: number;
  readonly choices?: ReadonlyArray<{ readonly value: unknown; readonly label?: string }>;
  readonly changes?: string;
  readonly maxLength?: number;
  readonly isWhole?: boolean;
};

/** One parameter as a reader found it. @public */
export type ParameterReading = Amount & {
  /** Where it is in the model's settings: `['base', 'width']` for `base.width`. */
  readonly path: readonly string[];
  readonly line: number;
  readonly description?: string;
  readonly group?: string;
  /** The schema of a value that says nothing about itself. It is used as it is. */
  readonly schema?: Readonly<Record<string, unknown>>;
};

/** A worked-out value or a rule. @public */
export type FactReading = {
  readonly name: string;
  readonly line: number;
  readonly term: Term;
  readonly isRule: boolean;
  /** The unit the author wrote beside it. */
  readonly unit?: UnitName;
};

/** Something wanted, and the parameter that may change to reach it. @public */
export type TargetReading = {
  readonly name: string;
  readonly line: number;
  readonly description?: string;
  readonly free?: string;
  readonly measured: Term;
  readonly wanted: Amount;
  /** Whether the model has a parameter of this name already, as in OpenSCAD. */
  readonly isParameter?: boolean;
};

/** Something wrong with a model, in words that say what to write instead. @public */
export type Problem = { readonly code: string; readonly line: number; readonly message: string };

/** What a reader found in one model. @public */
export type Reading = {
  readonly language: 'typescript' | 'openscad' | 'python' | 'kcl';
  /** Whether the language turns every value into the model's own unit when it runs. */
  readonly converts: boolean;
  readonly trigonometry: Units['trigonometry'];
  readonly parameters: readonly ParameterReading[];
  readonly facts: readonly FactReading[];
  readonly targets: readonly TargetReading[];
  readonly problems: readonly Problem[];
  readonly notes: readonly Problem[];
};

/** A field or an object of the document. @public */
export type DocumentSchema = Readonly<Record<string, unknown>>;

/** The one document with what is wrong in the model. @public */
export type ParameterDocument = {
  /** JSON Schema 2020-12 with the unit and the `x-tau-` words. */
  readonly schema: DocumentSchema;
  readonly defaults: Readonly<Record<string, unknown>>;
  /** The names of the properties that are targets. */
  readonly targets: readonly string[];
  readonly problems: readonly Problem[];
  /** What is not wrong but worth a look. */
  readonly notes: readonly Problem[];
};

type Field = Record<string, unknown>;

const quantityKinds = 'http://qudt.org/vocab/quantitykind/';
const lengthKinds = ['Width', 'Height', 'Depth', 'Diameter', 'Radius', 'Distance'];

const tokensOf = (name: string): string[] =>
  name
    .replaceAll(/([a-z\d])([A-Z])/gu, '$1 $2')
    .split(/[^A-Za-z\d]+/u)
    .filter(Boolean)
    .map((token) => token.toLowerCase());

/** A name in the model as a person reads it: `wallThickness` is `Wall thickness`. @public */
export const titleOf = (name: string): string => {
  const words = tokensOf(name).join(' ');
  return words === '' ? name : words.charAt(0).toUpperCase() + words.slice(1);
};

const kindOf = (unit: UnitName, name: string): string | undefined =>
  (units[unit].kind === 'Length'
    ? lengthKinds.find((kind) => tokensOf(name).includes(kind.toLowerCase()))
    : undefined) ?? units[unit].kind;

const listed = (names: readonly string[]): string =>
  (names.length > 8 ? [...names.slice(0, 8), '…'] : names).join(', ');

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// `Number of teeth` says what is counted.
const countedIn = (description: string | undefined): string | undefined =>
  /^(?:the )?(?:number|count) of (?:the )?([\p{L} ]+?)(?: (?:on|in|of|around|per|along)\b.*)?$/iu.exec(
    description ?? '',
  )?.[1];

const typeOf = (value: unknown, isWhole: boolean): Field => {
  if (typeof value === 'number') {
    return isWhole ? { type: 'integer', format: 'int32' } : { type: 'number', format: 'double' };
  }
  if (Array.isArray(value)) {
    return {
      type: 'array',
      items: { type: 'number', format: 'double' },
      minItems: value.length,
      maxItems: value.length,
    };
  }
  return { type: typeof value === 'boolean' ? 'boolean' : 'string' };
};

/** Ends that belong to a slider, from a limit that may be open. */
const endsOf = (range: Amount['range'], native: (value: number) => number): Field => ({
  ...(isFiniteNumber(range?.[0]) && { minimum: native(range[0]) }),
  ...(isFiniteNumber(range?.[1]) && { maximum: native(range[1]) }),
});

/**
 * Writes the one document and says what is wrong.
 * @param reading - What a reader found.
 * @returns The document, its defaults and the problems.
 * @public
 */
export const createParameterDocument = (reading: Reading): ParameterDocument => {
  const { converts, trigonometry } = reading;
  const problems: Problem[] = [...reading.problems];
  const notes: Problem[] = [...reading.notes];
  const wrong = (code: string, line: number, message: string): undefined => {
    problems.push({ code, line, message });
    return undefined;
  };
  type Known = {
    readonly path: readonly string[];
    readonly field: Field;
    readonly unit?: UnitName;
    readonly noun?: string;
    readonly canChange: boolean;
  };
  const known = new Map<string, Known>();
  const nativeOf =
    (unit: UnitName | undefined) =>
    (value: number): number =>
      unit && converts ? value * units[unit].size : value;

  /** The words that say in what a number is measured and shown. */
  const unitWords = (unit: UnitName, name: string): Field => {
    const facts = units[unit];
    const model = converts && facts.size !== 1 ? unitFor(facts.dimension)! : unit;
    const kind = kindOf(unit, name);
    const shown = facts.shown ?? (model === unit ? undefined : facts.ucum);
    return {
      'x-ogc-unit': units[model].ucum,
      ...(kind && { 'x-ogc-definition': quantityKinds + kind }),
      ...(facts.isPoint && {
        'x-tau-space': 'point',
        'x-tau-reference': 'urn:taucad:reference:thermodynamic-absolute-zero',
      }),
      ...(shown && { 'x-tau-display-unit': shown }),
    };
  };

  const rangeOf = (amount: Amount & { readonly line: number }, name: string, noun?: string): Amount['range'] => {
    const { range, unit, value, line } = amount;
    if (!range) {
      return undefined;
    }
    const [low, high] = range;
    if (low > high) {
      wrong('RANGE_BACKWARDS', line, `The range of ${name} is backwards: [${low}, ${high}]. Write [${high}, ${low}]`);
      return;
    }
    if (typeof value === 'number' && (value < low || value > high)) {
      const say = (one: number): string => show(one, unit, noun);
      wrong(
        'DEFAULT_OUT_OF_RANGE',
        line,
        `${name} starts at ${say(value)}, outside its range of ${say(low)} to ${say(high)}. Change the first number or the range`,
      );
      return;
    }
    return range;
  };

  const choicesOf = (parameter: ParameterReading, name: string, native: (value: unknown) => unknown): Field => {
    const { choices, line } = parameter;
    if (!choices || choices.length === 0) {
      return {};
    }
    if (!choices.some((choice) => choice.value === parameter.value)) {
      wrong(
        'NOT_A_CHOICE',
        line,
        `${name} starts as ${JSON.stringify(parameter.value)}, which is not one of its choices: ${listed(choices.map((choice) => String(choice.value)))}`,
      );
      return {};
    }
    const hasNames = choices.some(
      ({ value, label }) => label !== undefined && label !== String(value) && label !== titleOf(String(value)),
    );
    return hasNames
      ? { oneOf: choices.map(({ value, label }) => ({ const: native(value), title: label ?? String(value) })) }
      : { enum: choices.map(({ value }) => native(value)) };
  };

  const addParameter = (parameter: ParameterReading): void => {
    const { path, line, value, description, group, schema } = parameter;
    const name = path.join('.');
    if (known.has(name)) {
      wrong('TWICE', line, `There are two parameters called ${name}`);
      return;
    }
    if (schema) {
      known.set(name, {
        path,
        field: {
          ...schema,
          ...(description && { description }),
          default: value,
          ...(group && { 'x-tau-group': group }),
        },
        canChange: typeof value === 'number',
      });
      return;
    }
    const noun = countedIn(description);
    const isInteger = Number.isInteger(value);
    const wantsWhole =
      parameter.isWhole === true ||
      (parameter.unit !== undefined && units[parameter.unit].isWhole === true) ||
      (parameter.unit === undefined && noun !== undefined && isInteger);
    if (wantsWhole && !isInteger) {
      wrong('NOT_WHOLE', line, `${name} counts things, so it cannot start at ${String(value)}`);
    }
    const isWhole = wantsWhole && isInteger;
    const unit = typeof value === 'number' ? (parameter.unit ?? (isWhole ? 'count' : undefined)) : undefined;
    const toModel = nativeOf(unit);
    const native = (one: unknown): unknown => (typeof one === 'number' ? toModel(one) : one);
    const range = typeof value === 'number' ? rangeOf({ ...parameter, unit }, name, noun) : undefined;
    const { step, changes, maxLength } = parameter;
    const field: Field = {
      ...typeOf(value, isWhole),
      title: titleOf(path.at(-1) ?? name),
      ...(description && { description }),
      default: parameter.native ?? native(value),
      ...endsOf(range, toModel),
      ...choicesOf(parameter, name, native),
      ...(typeof value === 'string' && maxLength !== undefined && value.length <= maxLength && { maxLength }),
      ...(unit && unitWords(unit, path.at(-1) ?? name)),
      ...(unit && noun && { 'x-tau-symbol': noun }),
      ...(typeof value === 'number' && isFiniteNumber(step) && step > 0 && { 'x-tau-step': toModel(step) }),
      ...(group && { 'x-tau-group': group }),
      ...(changes && { 'x-tau-changes': changes }),
    };
    known.set(name, { path, field, unit, noun, canChange: typeof value === 'number' && !parameter.choices });
  };
  for (const parameter of reading.parameters) {
    addParameter(parameter);
  }

  const names = [...known.keys()];
  const noSuchParameter = (word: string): string => {
    const near = nearest(word, names);
    return `there is no such parameter.${near ? ` Did you mean ${near}?` : ` There are: ${listed(names)}`}`;
  };
  const dimensionOf = (name: string): Dimension | undefined => {
    const unit = known.get(name)?.unit;
    return unit && units[unit].dimension;
  };
  const said = (term: Term): string => textOf(term);
  /** The formula as the document has it: `sin` of radians, whatever the language takes. */
  const written = (term: Term): Term => {
    if (trigonometry === 'radians') {
      return term;
    }
    const isTurned = term[0] === 'call' && ['sin', 'cos', 'tan'].includes(term[1]);
    return term.map((part): unknown => {
      const inner = Array.isArray(part) ? written(part as unknown as Term) : part;
      return isTurned && Array.isArray(part) ? ['*', inner, ['/', ['pi'], ['n', 180]]] : inner;
    }) as unknown as Term;
  };

  const sayFailure = (name: string, line: number, measured: Exclude<Measured, { status: 'is' | 'unknown' }>): void => {
    const { why, left, right } = measured;
    if (why.kind === 'degrees') {
      wrong(
        'UNITS_DO_NOT_FIT',
        line,
        `“${name}” gives ${why.name} the degrees of ${said(left)}, and it takes radians. Write ${why.name}(${said(left)} * PI / 180)`,
      );
      return;
    }
    const message = `“${name}” ${why.word} ${saying(why.left)} (${said(left)}) and ${saying(why.right)} (${said(right)})`;
    if (measured.status === 'clash') {
      wrong('UNITS_DO_NOT_FIT', line, message);
      return;
    }
    // A plain number in it may be a size, so this is a question and not a fault.
    notes.push({
      code: 'MAY_NOT_FIT',
      line,
      message: `${message}. If a plain number in it is a size, give it its unit, as in ${converts ? 'mm(20)' : 'a value of its own with a unit'}`,
    });
  };

  /** What a formula is measured in, or nothing when it names a parameter that is not there or does not fit. */
  const checked = (term: Term, name: string, line: number): Measured | undefined => {
    const used = parametersIn(term);
    const missing = used.find((parameter) => !known.has(parameter));
    if (missing !== undefined) {
      wrong('NO_SUCH_PARAMETER', line, `“${name}” uses ${missing}, and ${noSuchParameter(missing)}`);
      return;
    }
    if (!converts && reading.language !== 'kcl') {
      // Nothing turns inches into millimetres here, so they may not meet.
      const scaled = used.find((parameter) => {
        const unit = known.get(parameter)?.unit;
        return unit !== undefined && units[unit].size !== 1;
      });
      const other = used.find((parameter) => {
        const [one, two] = [known.get(parameter)?.unit, scaled === undefined ? undefined : known.get(scaled)?.unit];
        return one && two && units[one].size !== units[two].size && units[one].kind === units[two].kind;
      });
      if (scaled !== undefined && other !== undefined && !said(term).includes('25.4')) {
        wrong(
          'MIXED_UNITS',
          line,
          `“${name}” mixes ${known.get(scaled)!.unit} (${scaled}) and ${known.get(other)!.unit} (${other}). Convert one of them first`,
        );
      }
    }
    const measured = measuredIn(term, { dimensionOf, trigonometry });
    if (measured.status === 'clash' || measured.status === 'ask') {
      sayFailure(name, line, measured);
    }
    return measured.status === 'clash' ? undefined : measured;
  };

  const settings = (name: string): unknown => known.get(name)?.field['default'];
  const facts: Array<Readonly<Record<string, unknown>>> = [];
  const addFact = (fact: FactReading): void => {
    const { name, line } = fact;
    const term: Term = isSmall(fact.term) ? fact.term : ['opaque', name];
    const measured = checked(term, name, line);
    if (!measured) {
      return;
    }
    const isRun = term[0] === 'opaque';
    let unit: UnitName | undefined;
    if (!fact.isRule) {
      // The unit written beside it wins, when the formula can be that at all.
      if (fact.unit) {
        const fits = alike(
          { term, is: measured },
          { term, is: { status: 'is', dimension: units[fact.unit].dimension, loose: false } },
        );
        if (fits.status === 'clash' && measured.status === 'is') {
          wrong(
            'UNITS_DO_NOT_FIT',
            line,
            `“${name}” is said to be in ${units[fact.unit].sign.trim() || 'plain numbers'}, but ${said(term)} is in ${saying(measured.dimension)}`,
          );
          return;
        }
        unit = fact.unit;
      } else if (measured.status === 'is' && !(measured.loose && unitFor(measured.dimension) === 'count')) {
        // Without a conversion a result is in the unit of the parameters it is made of.
        const own = converts || reading.language === 'kcl' ? [] : parametersIn(term).map((one) => known.get(one)?.unit);
        unit =
          !isPlain(measured.dimension) && own.some((one) => one && units[one].size !== 1)
            ? own.find((one) => one && sameDimension(units[one].dimension, measured.dimension))
            : unitFor(measured.dimension);
      }
      if (!unit && !isRun) {
        notes.push({
          code: 'NO_UNIT',
          line,
          message: `“${name}” (${said(term)}) is shown without a unit, because ${measured.status === 'is' ? (measured.loose ? 'a plain number in it may be a size' : 'nothing here has its unit') : 'something in it has no unit'}`,
        });
      }
    }
    facts.push({
      name,
      ...(fact.isRule && { claim: true }),
      ...(unit && unit !== 'count' && { unit: units[unit].ucum }),
      ...(isRun ? { runs: true } : { value: written(term) }),
    });
    if (fact.isRule && valueOf(written(term), settings) === false) {
      const now = parametersIn(term).map((parameter) => {
        const { unit: own, noun } = known.get(parameter)!;
        const value = settings(parameter);
        const shown = own && converts && units[own].size !== 1 ? unitFor(units[own].dimension) : own;
        return `${parameter} ${typeof value === 'number' ? show(value, shown, noun) : String(value)}`;
      });
      wrong(
        'DEFAULT_BREAKS_A_RULE',
        line,
        `The model starts by breaking its own rule “${name}”: ${said(term)}${now.length > 0 ? `, with ${now.join(' and ')}` : ''}`,
      );
    }
  };
  for (const fact of reading.facts) {
    addFact(fact);
  }

  // Targets.
  const byFree = new Map<string, TargetReading>();
  const isReachable = (target: TargetReading): target is TargetReading & { readonly free: string } => {
    const { name, line, free } = target;
    if (free === undefined) {
      wrong(
        'NOTHING_FREE',
        line,
        `“${name}” is a target, but nothing may change to reach it. Name one parameter, as in ${{ openscad: '“by changing wall”', kcl: 'solve = "wall"', python: 'solve(p.wall, …)', typescript: 'solve(p.wall, …)' }[reading.language]}. There are: ${listed(names)}`,
      );
      return false;
    }
    const parameter = known.get(free);
    if (!parameter) {
      wrong('NO_SUCH_PARAMETER', line, `“${name}” is reached by changing ${free}, and ${noSuchParameter(free)}`);
      return false;
    }
    if (!parameter.canChange) {
      const value = settings(free);
      const what =
        typeof value === 'number' ? 'one of a few choices' : typeof value === 'boolean' ? 'a switch' : 'a text';
      wrong(
        'CANNOT_BE_SOLVED',
        line,
        `“${name}” cannot be reached by changing ${free}, because it is ${what}. Name a parameter that is a number`,
      );
      return false;
    }
    const other = byFree.get(free);
    if (other) {
      wrong(
        'TWO_TARGETS_ONE_PARAMETER',
        line,
        `“${other.name}” and “${name}” both change ${free}, so only one can be reached. Give one of them another parameter`,
      );
      return false;
    }
    return true;
  };
  const addTarget = (target: TargetReading): void => {
    const { name, line, measured: term, wanted } = target;
    if (!isReachable(target)) {
      return;
    }
    if (!isSmall(term)) {
      wrong('CANNOT_BE_SOLVED', line, `“${name}” is measured by too long a formula. Split it up`);
      return;
    }
    const { free } = target;
    const measured = checked(term, name, line);
    if (!measured) {
      return;
    }
    if (wanted.unit && measured.status === 'is') {
      const wish = { status: 'is', dimension: units[wanted.unit].dimension, loose: false } as const;
      if (alike({ term, is: measured }, { term, is: wish }).status === 'clash') {
        wrong(
          'UNITS_DO_NOT_FIT',
          line,
          `“${name}” wants ${typeof wanted.value === 'number' ? show(wanted.value, wanted.unit) : wanted.unit}, but ${said(term)} is in ${saying(measured.dimension)}`,
        );
        return;
      }
    }
    if (!isMeasured(term) && !isOpaque(term) && !parametersIn(term).includes(free)) {
      wrong(
        'CANNOT_BE_SOLVED',
        line,
        `Changing ${free} does not change “${name}” (${said(term)}). Name one of: ${listed(parametersIn(term))}`,
      );
      return;
    }
    if (known.has(name) && !target.isParameter) {
      wrong('TWICE', line, `${name} is a parameter and a target. Give the target another name`);
      return;
    }
    byFree.set(free, target);
    if (!target.isParameter) {
      const unit =
        wanted.unit ?? (measured.status === 'is' && !measured.loose ? unitFor(measured.dimension) : undefined);
      const native = nativeOf(unit);
      known.set(name, {
        path: [name],
        field: {
          type: 'number',
          format: 'double',
          title: titleOf(name),
          ...(target.description && { description: target.description }),
          default: isFiniteNumber(wanted.value) ? native(wanted.value) : 0,
          ...endsOf(rangeOf({ ...wanted, unit, line }, name), native),
          ...(unit && unitWords(unit, name)),
        },
        unit,
        canChange: false,
      });
    }
    known.get(name)!.field['x-tau-target'] = {
      solve: `/${known
        .get(free)!
        .path.map((key) => key.replaceAll('~', '~0').replaceAll('/', '~1'))
        .join('/')}`,
      value: written(term),
    };
  };
  for (const target of reading.targets) {
    addTarget(target);
  }

  // A target waits for another one when what it measures uses the parameter that the other one works out. What is
  // measured on the model uses all of them.
  const targets = [...byFree.values()];
  const waits = new Map(
    targets.map((target) => [
      target.name,
      targets
        .filter(
          (other) =>
            other !== target && (isMeasured(target.measured) || parametersIn(target.measured).includes(other.free!)),
        )
        .map((other) => other.name),
    ]),
  );
  const order = orderOf(waits);
  if (order.status === 'stuck') {
    const ring = ringOf(waits, order.stuck);
    const { line } = targets.find((target) => target.name === ring[0])!;
    wrong(
      'GO_ROUND_IN_A_CIRCLE',
      line,
      `These targets need each other's answers: ${[...ring, ring[0]].join(' → ')}. Change another parameter for one of them, or make one of them a rule`,
    );
  }

  const { schema, defaults } = nested(known);
  return {
    schema: { ...schema, ...(facts.length > 0 && { 'x-tau-facts': facts }) },
    defaults,
    targets: targets.map(({ name }) => name),
    problems: problems.toSorted((a, b) => a.line - b.line),
    notes: notes.toSorted((a, b) => a.line - b.line),
  };
};

/**
 * The document without its targets, for whatever cannot work them out.
 * @param document - A document.
 * @returns Its schema and defaults, with the parameters a person can set.
 * @public
 */
export const withoutTargets = ({
  schema,
  defaults,
  targets,
}: ParameterDocument): Pick<ParameterDocument, 'defaults' | 'schema'> => {
  const kept = (record: unknown): Record<string, unknown> =>
    Object.fromEntries(Object.entries(record as Record<string, unknown>).filter(([name]) => !targets.includes(name)));
  return {
    schema: {
      ...schema,
      properties: kept(schema['properties']),
      required: (schema['required'] as readonly string[]).filter((name) => !targets.includes(name)),
    },
    defaults: kept(defaults),
  };
};

/** One circle among targets that all wait for another one of them. */
const ringOf = (waits: ReadonlyMap<string, readonly string[]>, stuck: readonly string[]): string[] => {
  const path: string[] = [];
  let at = stuck[0]!;
  while (!path.includes(at)) {
    path.push(at);
    at = waits.get(at)!.find((other) => stuck.includes(other))!;
  }
  return path.slice(path.indexOf(at));
};

// A document has a depth and a size it may not pass, so a longer formula is run instead of read.
const isSmall = (term: Term): boolean => {
  let parts = 0;
  const visit = (one: Term, depth: number): boolean => {
    parts++;
    return (
      depth <= 14 &&
      parts <= 300 &&
      one.slice(1).every((part) => !Array.isArray(part) || visit(part as Term, depth + 1))
    );
  };
  return visit(term, 0);
};

type Nest = { readonly properties: Record<string, unknown>; readonly required: string[] };

/** `base.width` goes inside `base`, as the model has it. */
const nested = (
  known: ReadonlyMap<string, { readonly path: readonly string[]; readonly field: Field }>,
): { readonly schema: Field; readonly defaults: Record<string, unknown> } => {
  const inside = (): Nest & Field => ({ type: 'object', additionalProperties: false, properties: {}, required: [] });
  const root = inside();
  const defaults: Record<string, unknown> = {};
  for (const { path, field } of known.values()) {
    let schema: Nest = root;
    let values = defaults;
    for (const [index, key] of path.entries()) {
      if (!schema.required.includes(key)) {
        schema.required.push(key);
      }
      if (index === path.length - 1) {
        schema.properties[key] = field;
        values[key] = field['default'];
      } else {
        schema.properties[key] ??= { ...inside(), title: titleOf(key) };
        values[key] ??= {};
        schema = schema.properties[key] as Nest;
        values = values[key] as Record<string, unknown>;
      }
    }
  }
  return { schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', ...root }, defaults };
};

const isSum = (term: Term): boolean => (term[0] === '+' || term[0] === '-') && term[2] !== undefined;
const tight = new Set<string>(['*', '/', '^', '-', '%']);

/** A formula as a person reads it. @public */
export const textOf = (term: Term): string => {
  switch (term[0]) {
    case 'n': {
      return term[2] ? show(term[1], term[2]) : String(term[1]);
    }
    case 'pi': {
      return 'PI';
    }
    case 'p':
    case 'opaque': {
      return term[1];
    }
    case 'made': {
      return term[2] ? `${term[1]} of ${term[2]}` : term[1];
    }
    case '?': {
      return `${textOf(term[1])} ? ${textOf(term[2])} : ${textOf(term[3])}`;
    }
    case 'call': {
      const [, name, ...args] = term;
      return `${name}(${args.map((child) => textOf(child)).join(', ')})`;
    }
    default: {
      const [op, left, right] = term;
      const inner = (child: Term): string => (isSum(child) && tight.has(op) ? `(${textOf(child)})` : textOf(child));
      if (right === undefined) {
        return op === '!' ? `not ${textOf(left)}` : `${op}${inner(left)}`;
      }
      return `${op === '-' ? textOf(left) : inner(left)} ${op} ${inner(right)}`;
    }
  }
};
