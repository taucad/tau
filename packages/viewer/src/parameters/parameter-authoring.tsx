import { createContext, useContext, useMemo } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import { projectParameterFacts } from '@taucad/parameters';
import type { ParameterFactProjection, ParameterFieldProjection, ParameterManifest } from '@taucad/parameters';
import { isTerm, roomOf } from '@taucad/params/facts';
import type { Room, Settings, Term } from '@taucad/params/facts';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { cn } from '@taucad/ui/utils/cn';
import { toUcumLengthCode } from '#constants/length-units.js';
import { toDisplayValue } from '#parameters/parameters-number.jsx';
import type { Units } from '#parameters/rjsf-context.js';

/** The rules of a model with the settings on screen, which together say how far each slider goes. */
type ParameterRules = Readonly<{
  rules: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  settings: Settings;
}>;

/* A model without rules keeps one value, so an edit re-renders no other row. With rules, every numeric widget works its
 * ends out again and only a row whose ends moved re-renders. */
const noRules: ParameterRules = { rules: [], settings: () => undefined };

/** Provides {@link useParameterRoom} with the rules at the present settings. */
export const ParameterRulesContext = createContext<ParameterRules>(noRules);

const settingsOf =
  (values: unknown): Settings =>
  (name) => {
    let value = values;
    for (const key of name.split('.')) {
      value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
    }
    return value;
  };

/**
 * The rules of a model at the settings a form shows.
 *
 * @param manifest - The model's parameters.
 * @param values - The form's values, in their native units.
 * @returns The rules, the same object while the model has none.
 */
export const useParameterRules = (manifest: ParameterManifest, values: unknown): ParameterRules =>
  useMemo(() => {
    const rules = (manifest.authoring?.facts ?? []).flatMap(({ name, claim, value }) =>
      claim && isTerm(value) ? [{ name, value }] : [],
    );
    return rules.length === 0 ? noRules : { rules, settings: settingsOf(values) };
  }, [manifest, values]);

/**
 * How far a parameter goes while the others stay as they are.
 *
 * @param path - The parameter's path.
 * @param field - Its own range and step, in its native unit.
 * @returns Its range, less what breaks a rule, with the rules that end it.
 */
export const useParameterRoom = (
  path: readonly string[] | undefined,
  field: Readonly<{ min?: number; max?: number; step?: number }>,
): Room => {
  const { rules, settings } = useContext(ParameterRulesContext);
  return path === undefined || rules.length === 0 ? field : roomOf(rules, path.join('.'), settings, field);
};

/** A name the author wrote in words stays in those words, as a sentence. */
const sayName = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

const formatNumber = (value: number): string =>
  value.toLocaleString(globalThis.navigator.language, { maximumSignificantDigits: 5 });

/**
 * Why a slider ends before its range does.
 *
 * @param room - How far the parameter goes.
 * @param projection - The field that shows it.
 * @returns One line for each end that a rule sets.
 */
export const describeRoom = (room: Room, projection: ParameterFieldProjection): readonly string[] => {
  const say = (end: number): string =>
    [formatNumber(toDisplayValue(projection, end)), projection.adornment].filter(Boolean).join(' ');
  return [
    ...(room.minRule === undefined || room.min === undefined ? [] : [`From ${say(room.min)}: ${room.minRule}`]),
    ...(room.maxRule === undefined || room.max === undefined ? [] : [`Up to ${say(room.max)}: ${room.maxRule}`]),
  ];
};

/**
 * What a model works out from its parameters, at the settings a form shows.
 *
 * @param manifest - The model's parameters.
 * @param values - The form's values, in their native units.
 * @param units - The units the form shows.
 * @returns The values and rules, in the model's order.
 */
export const useParameterFacts = (
  manifest: ParameterManifest,
  values: unknown,
  units: Units,
): readonly ParameterFactProjection[] => {
  const { displaySymbol } = units.length;
  return useMemo(
    () => projectParameterFacts(manifest, settingsOf(values), { unit: toUcumLengthCode(displaySymbol) }),
    [manifest, values, displaySymbol],
  );
};

/**
 * One worked-out value or rule as a row that cannot be changed: its name, and the value with its unit or whether the
 * rule is kept.
 *
 * @param props - What the model works out, the filter and the row's box.
 * @returns The row.
 */
export function ParameterFactRow({
  fact,
  searchTerm,
  className,
}: {
  readonly fact: ParameterFactProjection;
  readonly searchTerm: string;
  readonly className?: string;
}): React.JSX.Element {
  const isBroken = fact.kind === 'rule' && !fact.holds;
  return (
    <div
      data-slot='parameter-fact'
      className={cn('flex min-h-6 items-center justify-between gap-2 px-2.5 py-1 text-sm', className)}
    >
      <span className={cn('min-w-0', isBroken ? 'text-foreground' : 'text-muted-foreground max-md:text-foreground')}>
        <HighlightText text={sayName(fact.name)} searchTerm={searchTerm} />
      </span>
      {fact.kind === 'value' ? (
        <span className='shrink-0 text-muted-foreground tabular-nums'>
          {[formatNumber(fact.value), fact.adornment].filter(Boolean).join(' ')}
        </span>
      ) : (
        <span
          className={cn('flex shrink-0 items-center gap-1', isBroken ? 'text-foreground' : 'text-muted-foreground')}
        >
          {fact.holds ? (
            <Check aria-hidden='true' className='size-3.5' />
          ) : (
            <TriangleAlert aria-hidden='true' className='size-3.5 text-warning' />
          )}
          {fact.holds ? 'Kept' : 'Broken'}
        </span>
      )}
    </div>
  );
}
