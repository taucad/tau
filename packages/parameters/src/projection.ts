import { isTerm, valueOf } from '@taucad/params/facts';
import type { Settings } from '@taucad/params/facts';
import { convert, createQuantity } from '@taucad/units/quantity';
import type { ParameterGroup } from '@taucad/types';
import type { UnitDiagnostic } from '@taucad/units/unit';
import type { ParameterBinding, ParameterManifest } from '#manifest.js';
import { resolveParameterBinding } from '#manifest.js';
import type { ParameterFieldAuthoring } from '#authoring.js';
import { resolveEffectiveParameterBinding, resolveEffectiveParameterProvenance } from '#values.js';

/** Presentation request for one admitted manifest field. @public */
export type ParameterFieldDisplay = Readonly<{
  unit?: string;
  locale?: string;
}>;

/** UI-neutral projection of one effective parameter binding. @public */
export type ParameterFieldProjection = Readonly<{
  status: 'unit-bearing' | 'dimensionless' | 'unknown' | 'unsupported';
  instancePointer: string;
  parameterId?: string;
  schema?: ParameterBinding['schema'];
  representation?: ParameterBinding['representation'];
  constraints?: ParameterBinding['constraints'];
  nativeUnit?: string;
  quantityKind?: string;
  space?: ParameterBinding['space'];
  reference?: string;
  displayUnit?: string;
  adornment?: string;
  /** What the model says about it: its step, group, and what it changes. */
  authoring?: ParameterFieldAuthoring;
  unitOrigin?: 'declared' | 'project' | 'inferred' | 'derived';
  inferredFields?: ReadonlyArray<'unit' | 'quantityKind' | 'space' | 'reference'>;
  guessed: boolean;
  diagnostic?: UnitDiagnostic;
}>;

const symbols = new Map<string, string>([
  ['deg', '°'],
  ['Cel', '°C'],
  ['[degF]', '°F'],
  ['[in_i]', 'in'],
  ['[ft_i]', 'ft'],
  ['[yd_i]', 'yd'],
  ['[mil_i]', 'mil'],
  ['mm2', 'mm²'],
  ['mm3', 'mm³'],
]);

const declaredSymbol = (binding: ParameterBinding, displayUnit: string, locale?: string): string | undefined => {
  if (displayUnit !== binding.unit) {
    return undefined;
  }
  if (locale !== undefined && binding.symbols !== undefined) {
    try {
      const requested = Intl.getCanonicalLocales(locale)[0];
      const localized = Object.entries(binding.symbols).find(([key]) => {
        if (!key.startsWith('lang:')) {
          return false;
        }
        try {
          return Intl.getCanonicalLocales(key.slice(5))[0] === requested;
        } catch {
          return false;
        }
      });
      if (localized !== undefined) {
        return localized[1];
      }
    } catch {
      // Invalid presentation locales fall through to the declared default.
    }
  }
  return binding.symbols?.['default'] ?? binding.symbol;
};

const unsupported = (
  instancePointer: string,
  binding: ParameterBinding,
  diagnostic: UnitDiagnostic,
): ParameterFieldProjection => ({
  status: 'unsupported',
  instancePointer,
  parameterId: binding.parameter.value,
  schema: binding.schema,
  representation: binding.representation,
  constraints: binding.constraints,
  nativeUnit: binding.unit,
  quantityKind: binding.quantityKind,
  space: binding.space,
  reference: binding.reference,
  guessed: false,
  diagnostic,
});

/**
 * Project one admitted manifest binding for UI, SDK, and agent consumers.
 * @param manifest - Effective admitted parameter manifest.
 * @param instancePointer - JSON instance pointer of the field.
 * @param display - Optional client-owned display unit and locale.
 * @param group - Optional stored group, whose authored units refine the admitted binding.
 * @returns A stable field projection without changing native values.
 * @public
 */
// oxlint-disable-next-line max-params -- Projection correlates one optional stored group.
export const projectParameterField = (
  manifest: ParameterManifest,
  instancePointer: string,
  display: ParameterFieldDisplay = {},
  group?: ParameterGroup,
): ParameterFieldProjection => {
  const nativeBinding = resolveParameterBinding(manifest, instancePointer);
  if (!nativeBinding) {
    return { status: 'unknown', instancePointer, guessed: false };
  }
  const binding = resolveEffectiveParameterBinding(manifest, instancePointer, nativeBinding, group);
  if (binding.representation === 'decimal') {
    return unsupported(instancePointer, binding, {
      code: 'REPRESENTATION_UNSUPPORTED',
      message: 'Decimal values are preserved but are not executable by this runtime profile.',
    });
  }
  const fields = ['unit', 'quantityKind', 'space', 'reference'] as const;
  const fieldProvenance = Object.fromEntries(
    fields.map((field) => [
      field,
      resolveEffectiveParameterProvenance(manifest, instancePointer, nativeBinding, field, group),
    ]),
  ) as Record<(typeof fields)[number], ReturnType<typeof resolveEffectiveParameterProvenance>>;
  const unitOrigin = fieldProvenance.unit?.origin ?? (binding.unit === undefined ? undefined : 'declared');
  const inferredFields = fields.filter((field) => fieldProvenance[field]?.origin === 'inferred');
  if (binding.unit === undefined) {
    return {
      status: 'unknown',
      instancePointer,
      parameterId: binding.parameter.value,
      schema: binding.schema,
      representation: binding.representation,
      constraints: binding.constraints,
      quantityKind: binding.quantityKind,
      space: binding.space,
      reference: binding.reference,
      unitOrigin,
      ...(inferredFields.length === 0 ? {} : { inferredFields }),
      guessed: inferredFields.length > 0,
    };
  }
  const authoring = manifest.authoring?.fields?.[instancePointer];
  // A person's choice first, then the unit the model was written in.
  const shown = binding.unit === nativeBinding.unit ? authoring?.displayUnit : undefined;
  const displayUnit = display.unit ?? shown ?? binding.unit;
  const quantity = createQuantity({
    value: 0,
    representation: 'binary64',
    unit: binding.unit,
    space: binding.space ?? 'linear',
    ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
    ...(binding.reference === undefined ? {} : { reference: binding.reference }),
  });
  const converted = quantity.status === 'success' ? convert({ quantity: quantity.value, to: displayUnit }) : quantity;
  if (converted.status !== 'success') {
    return unsupported(instancePointer, binding, converted.diagnostic);
  }
  return {
    status: binding.unit === '1' ? 'dimensionless' : 'unit-bearing',
    instancePointer,
    parameterId: binding.parameter.value,
    schema: binding.schema,
    representation: binding.representation,
    constraints: binding.constraints,
    nativeUnit: binding.unit,
    quantityKind: binding.quantityKind,
    space: binding.space,
    reference: binding.reference,
    displayUnit,
    adornment:
      declaredSymbol(binding, displayUnit, display.locale) ??
      (binding.unit === '1' ? undefined : (symbols.get(displayUnit) ?? displayUnit)),
    unitOrigin,
    ...(authoring && { authoring }),
    ...(inferredFields.length === 0 ? {} : { inferredFields }),
    guessed: inferredFields.length > 0,
  };
};

/** A value or a rule that a model works out from its parameters, at one setting of them. @public */
export type ParameterFactProjection =
  | Readonly<{ kind: 'value'; name: string; value: number; adornment?: string }>
  | Readonly<{ kind: 'rule'; name: string; holds: boolean }>;

/**
 * Work out what a model says follows from its parameters. What only the finished model or its own code can tell is
 * left out.
 * @param manifest - Effective admitted parameter manifest.
 * @param settings - The value of each parameter by name, in its native unit.
 * @param display - Client-owned display unit, used where the value can be shown in it.
 * @returns The values and rules in the model's order.
 * @public
 */
export const projectParameterFacts = (
  manifest: ParameterManifest,
  settings: Settings,
  display: ParameterFieldDisplay = {},
): readonly ParameterFactProjection[] =>
  (manifest.authoring?.facts ?? []).flatMap(({ name, claim, unit, value: term }): ParameterFactProjection[] => {
    const value = isTerm(term) ? valueOf(term, settings) : undefined;
    if (claim) {
      return typeof value === 'boolean' ? [{ kind: 'rule', name, holds: value }] : [];
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return [];
    }
    const own = { kind: 'value', name, value, ...(unit && { adornment: symbols.get(unit) ?? unit }) } as const;
    if (unit === undefined || display.unit === undefined || display.unit === unit) {
      return [own];
    }
    const quantity = createQuantity({ value, representation: 'binary64', unit, space: 'linear' });
    const shown = quantity.status === 'success' ? convert({ quantity: quantity.value, to: display.unit }) : quantity;
    return shown.status === 'success' && typeof shown.value.value === 'number'
      ? [{ ...own, value: shown.value.value, adornment: symbols.get(display.unit) ?? display.unit }]
      : [own];
  });
