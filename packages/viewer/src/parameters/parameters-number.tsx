import * as React from 'react';
import type { ParameterFieldProjection } from '@taucad/parameters';
import { convert, createQuantity } from '@taucad/units/quantity';
import { formatQuantity, parseInput } from '@taucad/units/input';
import { createRafCoalescer } from '#graphics/three/utils/raf-coalescer.js';
import { useFieldEdits } from '#parameters/use-field-edits.js';
import { ParametersNumberField } from '#parameters/parameters-number-field.jsx';
import { validateParameterInputValue } from '#parameters/parameter-field.js';
import type { ParameterFieldBinding } from '#parameters/parameter-field.js';
import type { ParameterCommit } from '#parameters/rjsf-context.js';
import type { FieldBase, ParameterDraft } from '#parameters/parameter-edit.js';

const defaultRangeForZero = 100;

const automaticStep = (value: number): number =>
  value === 0 ? 0.01 : Math.min(1, Math.max(10 ** Math.floor(Math.log10(Math.abs(value))), 1e-6));

const automaticExtent = (value: number): number => {
  if (value === 0) {
    return defaultRangeForZero;
  }
  const magnitude = Math.abs(value);
  return magnitude > Number.MAX_VALUE / 2 ? Number.MAX_VALUE : magnitude * 2;
};

const displayValue = (value: number, binding: ParameterFieldBinding, displayUnit?: string): number => {
  if (!binding.nativeUnit || !displayUnit || binding.nativeUnit === displayUnit) {
    return value;
  }
  const quantity = createQuantity({
    value,
    representation: 'binary64',
    unit: binding.nativeUnit,
    space: binding.space ?? 'linear',
    ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
    ...(binding.space !== 'point' || binding.reference === undefined ? {} : { reference: binding.reference }),
  });
  const converted = quantity.status === 'success' ? convert({ quantity: quantity.value, to: displayUnit }) : quantity;
  return converted.status === 'success' && typeof converted.value.value === 'number' ? converted.value.value : value;
};

const displayStep = (value: number, binding: ParameterFieldBinding, displayUnit?: string): number =>
  displayValue(
    value,
    binding.space === 'point'
      ? { ...binding, quantityKind: undefined, reference: undefined, space: 'difference' }
      : binding,
    displayUnit,
  );

const formatDisplayValue = (value: number, binding: ParameterFieldBinding, displayUnit?: string): string => {
  const quantity = createQuantity({
    value,
    representation: 'binary64',
    unit: displayUnit ?? binding.nativeUnit ?? '1',
    space: binding.space ?? 'linear',
    ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
    ...(binding.space !== 'point' || binding.reference === undefined ? {} : { reference: binding.reference }),
  });
  const formatted =
    quantity.status === 'success'
      ? formatQuantity({ quantity: quantity.value, locale: globalThis.navigator.language })
      : quantity;
  return formatted.status === 'success' ? formatted.value.parts.map(({ value: part }) => part).join('') : String(value);
};

/**
 * The number a submitted text stands for, in the display unit. A control that mounts while another control's
 * edit is still being written (a field's phone page) shows this instead of the value the edit replaces.
 */
const displayedInput = (
  { text, unit }: ParameterDraft,
  binding: ParameterFieldBinding,
  displayUnit?: string,
): number | undefined => {
  const parsed = parseInput({
    text,
    locale: globalThis.navigator.language,
    inputUnit: unit ?? displayUnit ?? '1',
    expectedUnit: binding.nativeUnit ?? '1',
    ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
    space: binding.space ?? 'linear',
    ...(binding.reference === undefined ? {} : { reference: binding.reference }),
  });
  const native =
    parsed.status === 'success'
      ? convert({ quantity: parsed.value.quantity, to: binding.nativeUnit ?? '1' })
      : undefined;
  return native?.status === 'success' && typeof native.value.value === 'number'
    ? displayValue(native.value.value, binding, displayUnit)
    : undefined;
};

type ParametersNumberProps = {
  readonly value: number;
  readonly defaultValue: number;
  readonly fieldProjection: ParameterFieldProjection;
  readonly sourceUnit?: string;
  readonly edit: Readonly<{ kind: 'transient' }> | Readonly<{ kind: 'authoritative'; commit: ParameterCommit }>;
  readonly onChange: (value: number) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** Lines the unit chip shows, such as the rule that ends the range. */
  readonly details?: readonly string[];
  readonly id?: string;
  // oxlint-disable-next-line react-js/boolean-prop-naming -- Mirrors the native input prop.
  readonly autoFocus?: boolean;
  // oxlint-disable-next-line react-js/boolean-prop-naming -- Mirrors the native input prop.
  readonly readOnly?: boolean;
  // oxlint-disable-next-line react-js/boolean-prop-naming -- Mirrors the native input prop.
  readonly disabled?: boolean;
  readonly enableContinualOnChange?: boolean;
  readonly className?: string;
  /** The field's shown name, which the viewer prints beside a dragged value. */
  readonly name?: string;
  readonly 'aria-label'?: string;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
};

const fieldBinding = (fieldProjection: ParameterFieldProjection): ParameterFieldBinding => ({
  ...(fieldProjection.nativeUnit === undefined ? {} : { nativeUnit: fieldProjection.nativeUnit }),
  representation: fieldProjection.representation ?? 'binary64',
  constraints: fieldProjection.constraints ?? {},
  ...(fieldProjection.quantityKind === undefined ? {} : { quantityKind: fieldProjection.quantityKind }),
  ...(fieldProjection.space === undefined ? {} : { space: fieldProjection.space }),
  ...(fieldProjection.reference === undefined ? {} : { reference: fieldProjection.reference }),
});

/**
 * A number entered in a field's display unit, in its native unit.
 *
 * @param fieldProjection - The field the number was entered into.
 * @param value - The number as entered.
 * @returns The number in the field's native unit.
 * @public
 */
export const toNativeValue = (fieldProjection: ParameterFieldProjection, value: number): number => {
  const binding = fieldBinding(fieldProjection);
  if (binding.representation === 'safe-integer') {
    return Math.round(value);
  }
  const { displayUnit } = fieldProjection;
  if (displayUnit === undefined || binding.nativeUnit === undefined || displayUnit === binding.nativeUnit) {
    return value;
  }
  return displayValue(value, { ...binding, nativeUnit: displayUnit }, binding.nativeUnit);
};

/**
 * A native value in a field's display unit.
 *
 * @param fieldProjection - The field that shows the value.
 * @param value - The value in the field's native unit.
 * @returns The value in the field's display unit.
 * @public
 */
export const toDisplayValue = (fieldProjection: ParameterFieldProjection, value: number): number => {
  const binding = fieldBinding(fieldProjection);
  return binding.representation === 'safe-integer' ? value : displayValue(value, binding, fieldProjection.displayUnit);
};

/**
 * A native step in a field's display unit. A step is a difference, so a temperature's offset stays out of it.
 *
 * @param fieldProjection - The field that shows the step.
 * @param value - The step in the field's native unit.
 * @returns The step in the field's display unit.
 * @public
 */
export const toDisplayStep = (fieldProjection: ParameterFieldProjection, value: number): number => {
  const binding = fieldBinding(fieldProjection);
  return binding.representation === 'safe-integer' ? value : displayStep(value, binding, fieldProjection.displayUnit);
};

/** The value an edit starts from, which a commit proves the field still holds. */
type EditBase = FieldBase<number>;

/** The effective binding a base carries, so a commit also proves the field's unit did not change. */
const requestBinding = (binding: ParameterFieldBinding): NonNullable<EditBase['binding']> => ({
  representation: binding.representation,
  ...(binding.nativeUnit === undefined ? {} : { unit: binding.nativeUnit }),
  ...(binding.quantityKind === undefined ? {} : { quantityKind: binding.quantityKind }),
  ...(binding.space === undefined ? {} : { space: binding.space }),
  ...(binding.reference === undefined ? {} : { reference: binding.reference }),
});

/* Memoised: the section panel re-renders on every step of the field being dragged, and its other
 * rows pass stable props, so only the dragged row re-renders. */
/**
 * Numeric parameter input that shows a value in its field's display unit and commits it in the native unit.
 *
 * @param props - The value, its field projection, the edit binding and input attributes.
 * @returns The number input element.
 * @public
 */
export const ParametersNumber = React.memo(function ParametersNumber({
  value,
  defaultValue,
  fieldProjection,
  sourceUnit,
  edit,
  onChange,
  min,
  max,
  step,
  details,
  id,
  autoFocus,
  readOnly,
  disabled,
  enableContinualOnChange = false,
  className,
  name,
  'aria-label': ariaLabel,
  onFocus,
  onBlur,
}: ParametersNumberProps): React.JSX.Element {
  const binding = React.useMemo(() => fieldBinding(fieldProjection), [fieldProjection]);
  const { instancePointer } = fieldProjection;
  const displayUnit = binding.representation === 'safe-integer' ? binding.nativeUnit : fieldProjection.displayUnit;
  const authorityValue = typeof value === 'number' ? value : defaultValue;
  const commit = edit.kind === 'authoritative' ? edit.commit : undefined;

  /* `text` is exactly what was typed and `base` is the value the typed draft started from. A retained
   * draft is seeded back on mount so collapsing a group never discards an in-progress edit. */
  const [retainedDraft, setRetainedDraft] = React.useState(() => commit?.draft(instancePointer));
  const [draftText, setDraftText] = React.useState(() =>
    retainedDraft?.final === undefined ? (retainedDraft?.text ?? '') : '',
  );
  const [localValue, setLocalValue] = React.useState<Readonly<{ value: number; authorityValue: number }>>();
  const [inputDiagnostic, setInputDiagnostic] = React.useState<string>();
  /* The rendered authority trails this row's own commits, so whether it shows the row's own echo or
   * another writer's value is the edit machine's call, never a guess from the value alone. */
  const baseBinding = React.useMemo(() => requestBinding(binding), [binding]);
  const {
    edits,
    ownValue,
    base: currentBase,
  } = useFieldEdits({ pointer: instancePointer, authority: authorityValue, binding: baseBinding });
  const isLeading = ownValue !== undefined;
  const [base, setBase] = React.useState<EditBase>(currentBase);
  /* A local value answers the authority it was entered against; once the authority moves, a later
   * return to that same value (a reset after a transient edit) must not bring the old entry back. */
  const [enteredAgainst, setEnteredAgainst] = React.useState(authorityValue);
  if (!Object.is(enteredAgainst, authorityValue) && !isLeading) {
    setEnteredAgainst(authorityValue);
    setLocalValue(undefined);
  }

  const isDirty = draftText !== '';
  const editBase = isDirty ? base : currentBase;
  const draftValue =
    localValue !== undefined && (isLeading || Object.is(localValue.authorityValue, authorityValue))
      ? localValue.value
      : ((isLeading || retainedDraft?.final?.status !== 'pending'
          ? undefined
          : displayedInput(retainedDraft, binding, displayUnit)) ??
        displayValue(currentBase.value, binding, displayUnit));
  /* Another writer's value that arrived while this row was being edited: the draft is kept, and the
   * row says the field moved underneath it rather than silently overwriting either side. */
  const hasConflict = isDirty && !isLeading && !Object.is(authorityValue, base.value);
  const authorityRef = React.useRef(currentBase);
  React.useEffect(() => {
    authorityRef.current = currentBase;
  }, [currentBase]);

  /* The blur handler runs inside the same event as Enter, whose state update has not landed yet, so
   * every writer of `draftText` mirrors it here; the ref is what keeps a committed draft from being
   * committed a second time. */
  const draftRef = React.useRef(draftText);
  const currentSubmission = React.useRef<Record<string, unknown> | undefined>(undefined);
  React.useEffect(
    () => () => {
      currentSubmission.current = undefined;
    },
    [],
  );
  const retainDraft = (text: string, valid: boolean): void => {
    currentSubmission.current = undefined;
    draftRef.current = text;
    setDraftText(text);
    const draft = text === '' ? undefined : { text, valid };
    setRetainedDraft(draft);
    setInputDiagnostic(undefined);
    commit?.setDraft(instancePointer, draft);
  };

  // Final settlement and external discard belong to the service, including while this row unmounts.
  React.useEffect(
    () =>
      commit?.subscribeDrafts(() => {
        const draft = commit.draft(instancePointer);
        setRetainedDraft(draft);
        if (draft === undefined || draft.final?.status === 'refused') {
          draftRef.current = '';
          setDraftText('');
        }
        if (draft?.final?.status === 'refused') {
          setLocalValue(undefined);
          setBase(authorityRef.current);
        }
      }),
    [commit, instancePointer],
  );

  /* A continual row previews a drag through `onChange`, which can arrive faster than frames: at most one
   * value per animation frame is sent, the latest. The row shows each value at once. Release sends a value
   * still waiting before its own, which it skips when the drag ends where it started; cancel and unmount
   * drop a waiting value, so nothing lands after the final one. */
  const [continualChange] = React.useState(() =>
    createRafCoalescer<() => void>((send) => {
      send();
    }),
  );
  /* A row can leave mid-drag (the pane turns to another model): no release or cancel will come, so the row ends
   * its own gesture, taking its value off the viewer and its preview off the model. */
  const gesture = React.useRef<ParameterCommit | undefined>(undefined);
  React.useEffect(
    () => () => {
      continualChange.cancel();
      const interrupted = gesture.current;
      gesture.current = undefined;
      if (interrupted !== undefined) {
        interrupted.announce?.(undefined, instancePointer);
        void interrupted.endScrub?.();
      }
    },
    [continualChange, instancePointer],
  );

  const toNative = (next: number): number => toNativeValue(fieldProjection, next);

  const send = (
    native: number,
    pressure: 'transient' | 'final',
    options: Readonly<{ base: EditBase; retainedText?: string; inputUnit?: string }>,
  ): Promise<boolean> | undefined => {
    const { base: submittedBase, retainedText, inputUnit = displayUnit } = options;
    if (commit === undefined) {
      // The parent applies the value at once; it leads until the parent renders it back.
      edits.send({ type: 'submitted', from: submittedBase.value, value: native });
      onChange(native);
      edits.send({ type: 'settled', isKept: true });
      return undefined;
    }
    // The sidecar write is what re-renders the model, so an authoritative row reports no value here.
    // It does report a refusal: a transient value is superseded by design, and so is a final one a
    // newer edit displaced before it was applied, but anything else the authority refused must not
    // look entered.
    const submission = {};
    currentSubmission.current = submission;
    const isFinal = pressure === 'final';
    const submittedText =
      retainedText ?? formatDisplayValue(displayValue(native, binding, displayUnit), binding, displayUnit);
    if (isFinal) {
      edits.send({ type: 'submitted', from: submittedBase.value, value: native });
      globalThis.performance.mark('tau:parameter-edit', { detail: { pointer: instancePointer } });
    }
    let isKept = false;
    const settle = async (): Promise<boolean> => {
      try {
        const outcome = await commit.commit({
          pointer: instancePointer,
          value: native,
          ...(isFinal
            ? {
                pressure: 'final',
                draft: {
                  text: submittedText,
                  ...(inputUnit === undefined ? {} : { unit: inputUnit }),
                  valid: true,
                },
              }
            : { pressure: 'transient' }),
          base: submittedBase,
        });
        // A displaced edit was never written, but the edit that displaced it carries its base.
        const isWritten = outcome?.status === 'committed' || outcome?.status === 'cancelled-before-apply';
        isKept = outcome === undefined || isWritten;
        if (isFinal && isWritten) {
          return true;
        }
      } catch (error) {
        // Admission may fail before the service can create a pending draft. Only the current mounted
        // gesture may show that local refusal; admitted settlement remains owned by the service.
        if (currentSubmission.current === submission && commit.draft(instancePointer)?.final === undefined) {
          if (isFinal) {
            draftRef.current = submittedText;
            setDraftText(submittedText);
          }
          setInputDiagnostic(
            error instanceof Error || error instanceof DOMException
              ? error.message
              : 'The parameter could not be saved.',
          );
        }
      } finally {
        if (isFinal) {
          edits.send({ type: 'settled', isKept });
        }
      }
      return false;
    };
    return settle();
  };

  /** Enter a value from the slider or the stepper; text entry goes through {@link commitText}. */
  const commitValue = (next: number): Promise<boolean> | undefined => {
    const native = toNative(next);
    const diagnostic = validateParameterInputValue(binding, native);
    if (diagnostic !== undefined) {
      setLocalValue(undefined);
      setInputDiagnostic(diagnostic.message);
      return undefined;
    }
    setInputDiagnostic(undefined);
    retainDraft('', true);
    setLocalValue({ value: displayValue(native, binding, displayUnit), authorityValue });
    if (!Object.is(native, editBase.value)) {
      return send(native, 'final', { base: editBase });
    }
    return undefined;
  };

  const commitText = (): void => {
    const recovery = commit?.draft(instancePointer);
    const retry = draftRef.current === '' && recovery?.final?.status === 'refused';
    const text = retry ? recovery.text : draftRef.current;
    const inputUnit = (retry ? recovery.unit : undefined) ?? displayUnit;
    const parsed = parseInput({
      text,
      locale: globalThis.navigator.language,
      inputUnit: inputUnit ?? '1',
      expectedUnit: binding.nativeUnit ?? '1',
      ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
      space: binding.space ?? 'linear',
      ...(binding.reference === undefined ? {} : { reference: binding.reference }),
    });
    if (parsed.status !== 'success') {
      setInputDiagnostic(parsed.diagnostic.message);
      return;
    }
    const native = convert({ quantity: parsed.value.quantity, to: binding.nativeUnit ?? '1' });
    if (native.status !== 'success' || typeof native.value.value !== 'number') {
      return;
    }
    const diagnostic = validateParameterInputValue(binding, native.value.value);
    if (diagnostic !== undefined) {
      setInputDiagnostic(diagnostic.message);
      return;
    }
    const retainedText = text;
    const submittedBase = retry || hasConflict ? currentBase : editBase;
    setInputDiagnostic(undefined);
    retainDraft('', true);
    setLocalValue({ value: displayValue(native.value.value, binding, displayUnit), authorityValue });
    if (
      !Object.is(native.value.value, submittedBase.value) &&
      Math.abs(native.value.value - submittedBase.value) >
        Number.EPSILON * Math.max(1, Math.abs(native.value.value), Math.abs(submittedBase.value)) * 8
    ) {
      void send(native.value.value, 'final', { base: submittedBase, retainedText, inputUnit });
    }
  };

  const revert = (): void => {
    setLocalValue(undefined);
    setBase(currentBase);
    retainDraft('', true);
    setInputDiagnostic(undefined);
  };

  const displayDefault = displayValue(defaultValue, binding, displayUnit);
  const rangeMin =
    min === undefined
      ? displayDefault > 0
        ? 0
        : -automaticExtent(displayDefault)
      : displayValue(min, binding, displayUnit);
  const rangeMax =
    max === undefined
      ? displayDefault < 0
        ? 0
        : automaticExtent(displayDefault)
      : displayValue(max, binding, displayUnit);
  const projectedStep =
    step === undefined ? automaticStep(displayDefault) : Math.abs(displayStep(step, binding, displayUnit));
  const currentStep =
    binding.representation === 'safe-integer' ? Math.max(1, Math.round(projectedStep)) : projectedStep;

  const committedDisplayValue = displayValue(authorityValue, binding, displayUnit);
  // Rounding follows what the row shows, so a drag reports its own value rather than the last commit.
  const isConverted =
    binding.nativeUnit !== undefined && displayUnit !== undefined && binding.nativeUnit !== displayUnit;
  /** A shown number as the row writes it: four significant digits for an inexact conversion, twelve otherwise. */
  const shownNumber = (value: number): Readonly<{ text: string; isApproximation: boolean }> => {
    if (Number.isInteger(value)) {
      return { text: formatDisplayValue(value, binding, displayUnit), isApproximation: false };
    }
    const rounded = Number(value.toPrecision(4));
    const isInexact = isConverted && Math.abs(rounded - value) > Number.EPSILON * Math.max(1, Math.abs(value)) * 8;
    return {
      text: formatDisplayValue(isInexact ? rounded : Number(value.toPrecision(12)), binding, displayUnit),
      isApproximation: isInexact,
    };
  };
  const { text: formattedValue, isApproximation } = shownNumber(draftValue);

  return (
    <ParametersNumberField
      value={draftValue}
      formattedValue={formattedValue}
      editingValue={draftText || undefined}
      unit={fieldProjection.adornment}
      isApproximation={isApproximation}
      diagnostic={
        fieldProjection.diagnostic?.message ??
        inputDiagnostic ??
        (retainedDraft?.final?.status === 'refused' ? retainedDraft.final.message : undefined) ??
        (hasConflict
          ? `This field changed to ${formatDisplayValue(committedDisplayValue, binding, displayUnit)} elsewhere. Enter to overwrite it, Escape to keep it.`
          : undefined)
      }
      rangeMin={rangeMin}
      rangeMax={rangeMax}
      // Without a declared bound, that end of the range is only a scrub window.
      hasMinimum={min !== undefined}
      hasMaximum={max !== undefined}
      step={currentStep}
      marker={displayDefault}
      details={details}
      id={id}
      shouldAutoFocus={autoFocus}
      isReadOnly={readOnly}
      disabled={disabled === true || fieldProjection.status === 'unsupported'}
      className={className}
      aria-label={ariaLabel}
      onSliderChange={(next) => {
        const native = toNative(next);
        const shownValue = displayValue(native, binding, displayUnit);
        setLocalValue({ value: shownValue, authorityValue });
        if (validateParameterInputValue(binding, native) !== undefined) {
          // The row shows a value that cannot be entered, and the viewer must not go on showing the one before it.
          commit?.announce?.(undefined, instancePointer);
          return;
        }
        /* The scrub lane owns coalescing. A source-unit claim travels as the row's unit-bearing
         * display text; every other drag value remains a native number. */
        const sample = {
          pointer: instancePointer,
          value: sourceUnit === undefined ? native : `${String(Number(next.toPrecision(12)))} ${sourceUnit}`,
        };
        if (commit !== undefined) {
          gesture.current = commit;
          /* The viewer shows the dragged value over the model, in the row's own words. */
          const shownText = shownNumber(shownValue).text;
          commit.announce?.(
            {
              pointer: instancePointer,
              label: name ?? ariaLabel ?? instancePointer,
              valueText:
                fieldProjection.adornment === undefined ? shownText : `${shownText} ${fieldProjection.adornment}`,
              isLive: commit.scrub !== undefined && commit.followsScrub?.(sample) !== false,
            },
            instancePointer,
          );
        }
        if (commit?.scrub !== undefined) {
          commit.scrub(sample);
        } else if (commit === undefined && enableContinualOnChange) {
          continualChange.schedule(() => {
            onChange(native);
          });
        }
      }}
      onSliderRelease={(next) => {
        gesture.current = undefined;
        commit?.announce?.(undefined, instancePointer);
        continualChange.flush();
        const final = commitValue(next);
        if (final === undefined) {
          void commit?.endScrub?.();
        } else {
          void commit?.endScrub?.(final);
        }
      }}
      onSliderCancel={() => {
        gesture.current = undefined;
        commit?.announce?.(undefined, instancePointer);
        continualChange.cancel();
        void commit?.endScrub?.();
        revert();
      }}
      onValueChange={(next) => {
        void commitValue(next);
      }}
      onTextChange={(text) => {
        if (draftRef.current === '' && text !== '') {
          setBase(editBase);
        }
        retainDraft(
          text,
          text === '' ||
            parseInput({
              text,
              locale: globalThis.navigator.language,
              inputUnit: displayUnit ?? '1',
              expectedUnit: binding.nativeUnit ?? '1',
              ...(binding.quantityKind === undefined ? {} : { kind: binding.quantityKind }),
              space: binding.space ?? 'linear',
              ...(binding.reference === undefined ? {} : { reference: binding.reference }),
            }).status === 'success',
        );
      }}
      onEnter={commitText}
      onEscape={revert}
      onFocusChange={(isFocused) => {
        if (isFocused) {
          onFocus?.();
        } else {
          onBlur?.();
          if (draftRef.current !== '') {
            commitText();
          }
        }
      }}
    />
  );
});
