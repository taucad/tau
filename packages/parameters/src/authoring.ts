import { isTerm } from '@taucad/params/facts';
import { admitUnit } from '@taucad/units/unit';

/**
 * A formula: a `Term` of `@taucad/params/facts`, which `isTerm` there tells it to be. Not typed as one here, because a
 * type that holds itself is more than a manifest's consumers can take apart.
 * @public
 */
export type ParameterFormula = readonly unknown[];

/** What a model says about one parameter besides its type, range and unit. @public */
export type ParameterFieldAuthoring = Readonly<{
  /** How far one step of the slider goes, in the parameter's own unit. */
  step?: number;
  /** The UCUM code of the unit a person sees it in. */
  displayUnit?: string;
  /** The heading it stands under. */
  group?: string;
  /** What the author says it changes. Nothing has checked it. */
  changes?: 'count' | 'shape' | 'position' | 'look';
  /** It is a target: the parameter that may change to reach it, and what is measured. */
  target?: Readonly<{ solve: string; value: ParameterFormula }>;
}>;

/** A worked-out value, or a rule when `claim` is there. `runs` marks one that only the model's own code can work out. @public */
export type ParameterFact = Readonly<{
  name: string;
  claim?: true;
  /** UCUM code of a worked-out value. */
  unit?: string;
  value?: ParameterFormula;
  runs?: true;
}>;

/** What a model says about its parameters in words of Tau's own. @public */
export type ParameterAuthoring = Readonly<{
  /** By JSON instance pointer. */
  fields?: Readonly<Record<string, ParameterFieldAuthoring>>;
  facts?: readonly ParameterFact[];
}>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
const isUnit = (value: unknown): boolean => typeof value === 'string' && admitUnit(value).status === 'success';

const changes = new Set<unknown>(['count', 'shape', 'position', 'look']);
const fieldChecks: Readonly<Record<string, (value: unknown) => boolean>> = {
  step: (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
  displayUnit: isUnit,
  group: isText,
  changes: (value) => changes.has(value),
  target: (value) =>
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    typeof value['solve'] === 'string' &&
    value['solve'].startsWith('/') &&
    isTerm(value['value']),
};
const factChecks: Readonly<Record<string, (value: unknown) => boolean>> = {
  name: isText,
  claim: (value) => value === true,
  unit: isUnit,
  value: isTerm,
  runs: (value) => value === true,
};

const faultIn = (
  value: unknown,
  checks: Readonly<Record<string, (value: unknown) => boolean>>,
  pointer: string,
): string | undefined => {
  if (!isRecord(value)) {
    return pointer;
  }
  const fault = Object.entries(value).find(([key, one]) => !Object.hasOwn(checks, key) || !checks[key]!(one));
  return fault && `${pointer}/${fault[0]}`;
};

/** The words of a JSON Schema document and the names they have in a declaration. @internal */
export const fieldWords = {
  'x-tau-step': 'step',
  'x-tau-display-unit': 'displayUnit',
  'x-tau-group': 'group',
  'x-tau-changes': 'changes',
  'x-tau-target': 'target',
} as const;

/** What is wrong with one of the words, or nothing. @internal */
export const wordFault = (word: string, value: unknown): string | undefined => {
  if (word === 'x-tau-facts') {
    return Array.isArray(value) && value.length > 0 && value.every((fact) => factFault(fact, '') === undefined)
      ? undefined
      : 'facts must be a list of named values and rules';
  }
  const name = fieldWords[word as keyof typeof fieldWords];
  return fieldChecks[name]!(value) ? undefined : `${name} is outside the supported profile`;
};

const factFault = (fact: unknown, pointer: string): string | undefined =>
  faultIn(fact, factChecks, pointer) ??
  (isRecord(fact) && isText(fact['name']) && (fact['value'] === undefined) === (fact['runs'] === true)
    ? undefined
    : pointer);

/**
 * Where the authoring of a declaration is not what it should be.
 * @param value - Untrusted authoring.
 * @returns A pointer to the fault, or nothing.
 * @internal
 */
export const authoringFault = (value: unknown): string | undefined => {
  if (!isRecord(value)) {
    return '/authoring';
  }
  const other = Object.keys(value).find((key) => key !== 'fields' && key !== 'facts');
  if (other !== undefined) {
    return `/authoring/${other}`;
  }
  const { fields, facts } = value;
  if (fields !== undefined) {
    if (!isRecord(fields)) {
      return '/authoring/fields';
    }
    for (const [pointer, field] of Object.entries(fields)) {
      const at = `/authoring/fields/${pointer.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      const fault = pointer.startsWith('/') ? faultIn(field, fieldChecks, at) : at;
      if (fault !== undefined) {
        return fault;
      }
    }
  }
  if (facts !== undefined) {
    if (!Array.isArray(facts)) {
      return '/authoring/facts';
    }
    for (const [index, fact] of facts.entries()) {
      const fault = factFault(fact, `/authoring/facts/${index}`);
      if (fault !== undefined) {
        return fault;
      }
    }
  }
  return undefined;
};
