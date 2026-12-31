import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { RJSFSchema, WidgetProps } from '@rjsf/utils';
import { getSchemaType } from '@rjsf/utils';
import { projectParameterField, resolveParameterBinding } from '@taucad/parameters';
import type { ParameterFieldProjection } from '@taucad/parameters';
import { admitUnit } from '@taucad/units/unit';
import { ParametersBoolean } from '#parameters/parameters-boolean.jsx';
import { ParametersNumber, toDisplayValue, toNativeValue } from '#parameters/parameters-number.jsx';
import { ParametersNumberOrString, ParametersString } from '#parameters/parameters-string.jsx';
import { formatDisplayLabel } from '@taucad/ui/utils/label';
import { toUcumLengthCode } from '#constants/length-units.js';
import type { RJSFContext } from '#parameters/rjsf-context.js';
import { toInstancePointer, useRenderedFieldPath } from '#parameters/rjsf-field-path.jsx';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@taucad/ui/components/input-group';
import { phoneFieldOutlineClass } from '@taucad/ui/components/input';
import { validateParameterInputValue } from '#parameters/parameter-field.js';
import { toast } from '@taucad/ui/components/sonner';
import { describeRoom, useParameterRoom } from '#parameters/parameter-authoring.jsx';
import { useFieldEdits } from '#parameters/use-field-edits.js';

const numericConstraint = (
  constraints: Readonly<Record<string, unknown>> | undefined,
  key: 'default' | 'maximum' | 'minimum' | 'multipleOf',
): number | undefined => {
  const value = constraints?.[key];
  return typeof value === 'number' ? value : undefined;
};

const isLengthUnit = (unit: string | undefined): boolean => {
  if (unit === undefined) {
    return false;
  }
  const admitted = admitUnit(unit);
  return (
    admitted.status === 'success' &&
    Object.entries(admitted.value.dimension).every(
      ([dimension, exponent]) => exponent === (dimension === 'length' ? 1 : 0),
    )
  );
};

/** The label a field's row shows, provided by the field template around its widget. */
export const FieldLabelContext = createContext<string | undefined>(undefined);

/**
 * The label a widget names itself by: the one its row shows, so the accessible name contains the
 * visible label (WCAG 2.5.3), else its formatted property name outside a field row.
 *
 * @param name - The widget's property name.
 * @returns The label.
 */
export const useFieldLabel = (name: string): string => useContext(FieldLabelContext) ?? formatDisplayLabel(name);

/**
 * One field's projection as its row shows it: a length in the viewer's display unit, in the browser's locale.
 *
 * @param input - The manifest, the field's pointer, the viewer's length symbol and the stored group.
 * @returns The projection the row's control and its Details line share.
 * @public
 */
export const projectRowField = ({
  parameterManifest,
  instancePointer,
  lengthSymbol,
  parameterGroup,
}: Readonly<{
  parameterManifest: RJSFContext['parameterManifest'];
  instancePointer: string;
  lengthSymbol: RJSFContext['units']['length']['displaySymbol'];
  parameterGroup: RJSFContext['parameterGroup'];
}>): ParameterFieldProjection => {
  const nativeBinding = resolveParameterBinding(parameterManifest, instancePointer);
  const requestedUnit =
    nativeBinding?.representation !== 'safe-integer' && isLengthUnit(nativeBinding?.unit)
      ? toUcumLengthCode(lengthSymbol)
      : undefined;
  return projectParameterField(
    parameterManifest,
    instancePointer,
    { unit: requestedUnit, locale: globalThis.navigator.language },
    parameterGroup,
  );
};

export function ParametersWidget(
  props: WidgetProps<Record<string, unknown>, RJSFSchema, RJSFContext>,
): React.JSX.Element {
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-assignment -- RJSF is untyped
  const { id, onChange, onBlur, onFocus, name, schema, registry, disabled, readonly, autofocus } = props;
  const value: unknown = props.value;

  const { formContext } = registry;
  const fieldPath = useRenderedFieldPath()?.path;

  const prettyLabel = useFieldLabel(name);
  const defaultValue = schema.default as string | number | boolean | undefined;
  const type =
    Array.isArray(schema.type) && !(schema.type.length === 2 && schema.type.includes('null'))
      ? undefined
      : getSchemaType(schema);
  const isDisabled = disabled === true || readonly === true;
  /* RJSF hands every widget fresh `onChange` closures whenever its parent object field renders (any
   * form data or filter change), so the handlers passed down read the latest ones and keep one
   * identity; otherwise the memoised number row re-renders with every field. */
  const latest = useRef({ id, value, isDisabled, onChange, onFocus, onBlur });
  useEffect(() => {
    latest.current = { id, value, isDisabled, onChange, onFocus, onBlur };
  });
  const handleChange = useCallback((newValue: unknown) => {
    if (!latest.current.isDisabled) {
      latest.current.onChange(newValue);
    }
  }, []);
  const handleFocus = useCallback(() => {
    latest.current.onFocus(latest.current.id, latest.current.value);
  }, []);
  const handleBlur = useCallback(() => {
    latest.current.onBlur(latest.current.id, latest.current.value);
  }, []);
  const instancePointer = fieldPath === undefined ? undefined : toInstancePointer(fieldPath);
  const isNumeric = type === 'number' || type === 'integer';
  const { parameterManifest, parameterGroup } = formContext;
  const lengthSymbol = formContext.units.length.displaySymbol;
  const fieldProjection = useMemo(
    () =>
      !isNumeric || instancePointer === undefined
        ? undefined
        : projectRowField({
            parameterManifest,
            instancePointer,
            lengthSymbol,
            parameterGroup,
          }),
    [instancePointer, isNumeric, lengthSymbol, parameterGroup, parameterManifest],
  );
  const constraints = fieldProjection?.schema === undefined ? schema : fieldProjection.constraints;
  const multipleOf = numericConstraint(constraints, 'multipleOf');
  const step = multipleOf ?? fieldProjection?.authoring?.step;
  const room = useParameterRoom(isNumeric ? fieldPath : undefined, {
    min: numericConstraint(constraints, 'minimum'),
    max: numericConstraint(constraints, 'maximum'),
    step: step ?? (type === 'integer' ? 1 : undefined),
  });
  const roomLines = fieldProjection === undefined ? '' : describeRoom(room, fieldProjection).join('\n');
  /* One text, so the memoised number row re-renders only when what it says changes. */
  const roomDetails = useMemo(() => (roomLines === '' ? undefined : roomLines.split('\n')), [roomLines]);
  /* A boolean or string row stands on its own edits while the rendered value, which the form's deferred
   * projection shows late, still echoes them: it shows and builds on its last sent value. */
  const scalar: boolean | string | number =
    type === 'boolean' ? Boolean(value) : typeof value === 'string' || typeof value === 'number' ? value : '';
  const { edits, ownValue, base } = useFieldEdits({ pointer: instancePointer ?? '', authority: scalar });
  const shown = ownValue ?? scalar;
  /* An authoritative form commits a non-numeric field on its own: RJSF's whole-group `formData` can
   * still hold a pre-commit value of another field, which a group replacement would write back. */
  const commitField = async (newValue: boolean | string | number | undefined): Promise<void> => {
    const { parameterEdit } = formContext;
    if (isDisabled) {
      return;
    }
    if (parameterEdit.kind !== 'authoritative' || instancePointer === undefined || newValue === undefined) {
      onChange(newValue);
      return;
    }
    edits.send({ type: 'submitted', from: base.value, value: newValue });
    let isKept = false;
    try {
      await parameterEdit.commit.setValue({ pointer: instancePointer, value: newValue, base });
      isKept = true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The parameter could not be saved.');
    } finally {
      edits.send({ type: 'settled', isKept });
    }
  };

  const types = Array.isArray(schema.type) ? schema.type.filter((candidate) => candidate !== 'null') : [];
  if (types.includes('string') && (types.includes('number') || types.includes('integer'))) {
    return (
      <ParametersNumberOrString
        id={id}
        value={formContext.parameterEdit.kind === 'authoritative' ? shown : value}
        pattern={schema.pattern}
        minimum={schema.minimum}
        maximum={schema.maximum}
        isNullable={Array.isArray(schema.type) && schema.type.includes('null')}
        disabled={disabled}
        readOnly={readonly}
        autoFocus={autofocus}
        aria-label={`Input for ${prettyLabel}`}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onChange={(next) => {
          // A cleared nullable field is written through the group path, like any field it removes.
          if (typeof next === 'object') {
            handleChange(next);
            return;
          }
          void commitField(next);
        }}
      />
    );
  }

  switch (type) {
    case 'boolean': {
      return (
        <ParametersBoolean
          isRowControl
          id={id}
          value={Boolean(shown)}
          disabled={isDisabled}
          autoFocus={autofocus}
          aria-label={`Toggle for ${prettyLabel}`}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onChange={commitField}
        />
      );
    }

    case 'number':
    case 'integer': {
      const numericValue = value === null ? Number.NaN : typeof value === 'number' ? value : Number(value);
      const defaultNumericValue = typeof defaultValue === 'number' ? defaultValue : Number.NaN;
      if (instancePointer === undefined || fieldProjection === undefined) {
        throw new Error(`Numeric parameter '${name}' has no rendered instance path.`);
      }
      const effectiveDefault = numericConstraint(constraints, 'default') ?? defaultNumericValue;
      const min = numericConstraint(constraints, 'minimum');
      const max = numericConstraint(constraints, 'maximum');

      if (!Number.isFinite(numericValue)) {
        // An unset field still shows its unit and takes what is typed in that unit.
        return (
          /* A Parameters field keeps its own look (no fill, the phone capsule) until the Parameters redesign. */
          <InputGroup className={`h-8 bg-transparent ${phoneFieldOutlineClass}`}>
            <InputGroupInput
              id={id}
              type='number'
              value=''
              disabled={disabled}
              readOnly={readonly}
              autoFocus={autofocus}
              placeholder={
                Number.isFinite(defaultNumericValue)
                  ? String(toDisplayValue(fieldProjection, defaultNumericValue))
                  : undefined
              }
              aria-label={`Input for ${prettyLabel}`}
              onFocus={handleFocus}
              onBlur={handleBlur}
              onChange={(event) => {
                const next = event.target.valueAsNumber;
                if (!Number.isFinite(next)) {
                  handleChange(undefined);
                  return;
                }
                // An integer field is checked as typed, so a fraction is refused rather than rounded.
                const native =
                  fieldProjection.representation === 'safe-integer' ? next : toNativeValue(fieldProjection, next);
                // The raw fallback input admits values through the same rules as the numeric editor.
                const diagnostic = validateParameterInputValue(
                  {
                    representation: fieldProjection.representation ?? 'binary64',
                    constraints: {
                      ...(min === undefined ? {} : { minimum: min }),
                      ...(max === undefined ? {} : { maximum: max }),
                      ...(multipleOf === undefined ? {} : { multipleOf }),
                    },
                  },
                  native,
                );
                if (diagnostic === undefined) {
                  handleChange(native);
                }
              }}
            />
            {fieldProjection.adornment ? (
              <InputGroupAddon align='inline-end'>{fieldProjection.adornment}</InputGroupAddon>
            ) : null}
          </InputGroup>
        );
      }

      return (
        <ParametersNumber
          value={numericValue}
          defaultValue={Number.isFinite(effectiveDefault) ? effectiveDefault : numericValue}
          fieldProjection={fieldProjection}
          sourceUnit={parameterGroup?.sourceUnits?.[instancePointer]}
          edit={formContext.parameterEdit}
          min={room.min}
          max={room.max}
          step={step}
          details={roomDetails}
          id={id}
          disabled={disabled}
          readOnly={readonly}
          autoFocus={autofocus}
          name={prettyLabel}
          aria-label={`Input for ${prettyLabel}`}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onChange={handleChange}
        />
      );
    }

    case 'string': {
      const stringValue = typeof shown === 'string' ? shown : '';
      const defaultStringValue = typeof defaultValue === 'string' ? defaultValue : '';

      return (
        <ParametersString
          value={stringValue}
          defaultValue={defaultStringValue}
          id={id}
          disabled={disabled}
          readOnly={readonly}
          autoFocus={autofocus}
          aria-label={`Input for ${prettyLabel}`}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onChange={(nextValue) => {
            void commitField(nextValue === '' && props.required !== true ? undefined : nextValue);
          }}
        />
      );
    }

    default: {
      throw new Error(`Unsupported type: ${String(schema.type)}`);
    }
  }
}
