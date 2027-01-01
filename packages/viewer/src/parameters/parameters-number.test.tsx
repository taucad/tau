import { vi, describe, it, expect } from 'vitest';
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LengthSymbol } from '#constants/length-units.js';
import { toUcumLengthCode } from '#constants/length-units.js';
import { ParametersNumber as ParametersNumberImplementation } from '#parameters/parameters-number.jsx';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ParameterCommit } from '#parameters/rjsf-context.js';
import type { ParameterFieldProjection } from '@taucad/parameters';
import type { ParameterDraft } from '#parameters/parameter-edit.js';
import { parameterRequestIdSchema } from '@taucad/project-core/parameter-request-id';

type TestUnits = Readonly<{ sourceSymbol: LengthSymbol; displaySymbol: LengthSymbol }>;

function createUnits(sourceSymbol: LengthSymbol, displaySymbol: LengthSymbol): TestUnits {
  return { sourceSymbol, displaySymbol };
}

// Default units (mm)
const defaultUnits = createUnits('mm', 'mm');

type TestParametersNumberProps = Omit<
  React.ComponentProps<typeof ParametersNumberImplementation>,
  'fieldProjection' | 'edit'
> & {
  readonly descriptor?: 'length' | 'angle' | 'count' | 'quantity' | 'unitless';
  readonly units?: TestUnits;
  readonly fieldProjection?: ParameterFieldProjection;
  readonly parameterCommit?: ParameterCommit;
};

const testProjection = (
  descriptor: TestParametersNumberProps['descriptor'],
  units: TestUnits,
): ParameterFieldProjection => {
  const base: Pick<
    ParameterFieldProjection,
    'instancePointer' | 'parameterId' | 'schema' | 'representation' | 'constraints' | 'guessed'
  > = {
    instancePointer: '/value',
    parameterId: 'value',
    schema: { resource: 'urn:taucad:test:parameter-number', pointer: '/properties/value' },
    representation: 'binary64',
    constraints: {},
    guessed: false,
  };
  if (descriptor === 'length') {
    return {
      ...base,
      status: 'unit-bearing',
      nativeUnit: toUcumLengthCode(units.sourceSymbol),
      displayUnit: toUcumLengthCode(units.displaySymbol),
      adornment: units.displaySymbol,
      quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
      space: 'linear',
    };
  }
  if (descriptor === 'angle') {
    return {
      ...base,
      status: 'unit-bearing',
      nativeUnit: 'deg',
      displayUnit: 'deg',
      adornment: '°',
      quantityKind: 'http://qudt.org/vocab/quantitykind/PlaneAngle',
      space: 'linear',
    };
  }
  if (descriptor === 'count') {
    return { ...base, status: 'dimensionless', nativeUnit: '1', displayUnit: '1', adornment: '×' };
  }
  if (descriptor === 'unitless') {
    return { ...base, status: 'dimensionless', nativeUnit: '1', displayUnit: '1' };
  }
  return { ...base, status: 'unknown' };
};

function ParametersNumber({
  descriptor,
  units = defaultUnits,
  fieldProjection,
  parameterCommit,
  ...properties
}: TestParametersNumberProps): React.JSX.Element {
  const projection = React.useMemo(
    () => fieldProjection ?? testProjection(descriptor, units),
    [descriptor, fieldProjection, units],
  );
  return (
    <ParametersNumberImplementation
      {...properties}
      fieldProjection={projection}
      edit={parameterCommit ? { kind: 'authoritative', commit: parameterCommit } : { kind: 'transient' }}
    />
  );
}

type CommitCall = Parameters<ParameterCommit['commit']>[0];

/** The service owns retained drafts and the checked write; this stands in for both. */
const createParameterCommit = (
  refuse?: () => Awaited<ReturnType<ParameterCommit['commit']>>,
): ParameterCommit & Readonly<{ calls: CommitCall[] }> => {
  const drafts = new Map<string, ParameterDraft>();
  const listeners = new Set<() => void>();
  const calls: CommitCall[] = [];
  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    target: { authority: 'test', root: '/', entry: 'main.ts' },
    group: 'default',
    calls,
    draft: (pointer) => drafts.get(pointer),
    setDraft: (pointer, draft) => {
      if (draft === undefined) {
        drafts.delete(pointer);
      } else {
        drafts.set(pointer, draft);
      }
      notify();
    },
    subscribeDrafts: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    commit: async (field) => {
      calls.push(field);
      const requestId = parameterRequestIdSchema.parse(`test:${calls.length}`);
      const pending =
        field.draft === undefined
          ? undefined
          : ({
              ...field.draft,
              final: { status: 'pending', requestId, base: field.base },
            } as const);
      if (pending !== undefined) {
        drafts.set(field.pointer, pending);
        notify();
      }
      const outcome = refuse?.();
      if (pending !== undefined && drafts.get(field.pointer) === pending) {
        if (outcome !== undefined && outcome.status !== 'committed' && outcome.status !== 'cancelled-before-apply') {
          drafts.set(field.pointer, {
            ...pending,
            final: {
              status: 'refused',
              requestId,
              base: pending.final.base,
              message: 'message' in outcome ? outcome.message : 'The parameter could not be saved.',
            },
          });
        } else {
          drafts.delete(field.pointer);
        }
        notify();
      }
      return outcome;
    },
    setValue: vi.fn(async () => undefined),
  };
};

const fireSliderPointerEvent = (
  element: HTMLElement,
  type: 'pointercancel' | 'pointerdown' | 'pointermove' | 'pointerup',
  { clientX, pointerId = 1 }: { readonly clientX: number; readonly pointerId?: number },
): void => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
  });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(element, event);
};

// Test wrapper component that provides TooltipProvider
function TestWrapper({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return <TooltipProvider>{children}</TooltipProvider>;
}

describe('ParametersNumber', () => {
  describe('Basic Rendering', () => {
    it('should render with default mm unit for length', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      // Should show the value
      expect(screen.getByDisplayValue('10')).toBeTruthy();
      // Should show mm unit
      expect(screen.getByText('mm')).toBeTruthy();
    });

    it('should render with angle descriptor', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={45}
            defaultValue={45}
            descriptor='angle'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      expect(screen.getByDisplayValue('45')).toBeTruthy();
    });

    it('should render with count descriptor', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={5}
            defaultValue={5}
            descriptor='count'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      expect(screen.getByDisplayValue('5')).toBeTruthy();
      expect(screen.getByText('×')).toBeTruthy();
    });

    it('should render with unitless descriptor', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={1.5}
            defaultValue={1.5}
            descriptor='unitless'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      expect(screen.getByDisplayValue('1.5')).toBeTruthy();
    });
  });

  describe('Unit Conversion', () => {
    it('commits one displayed millimetre keyboard step as 0.001 source metres', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={0.016}
            defaultValue={0}
            descriptor='length'
            units={createUnits('m', 'mm')}
            step={0.001}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('16');
      await user.click(input);
      await user.keyboard('{ArrowUp}');

      await waitFor(() => {
        expect(mockOnChange).toHaveBeenCalledWith(0.017);
        expect(input).toHaveValue('17');
      });
    });

    it('should convert from mm to inches and back', () => {
      const mockOnChange = vi.fn();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={25.4}
            defaultValue={25.4}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      // Value should be converted to 1 inch (25.4mm / 25.4 = 1in)
      expect(screen.getByDisplayValue('1')).toBeTruthy();

      // Should show 'in' unit
      expect(screen.getByText('in')).toBeTruthy();
    });

    it('shows the dragged value, not the authority value, while an approximated field is scrubbed', () => {
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={createUnits('mm', 'in')}
            onChange={vi.fn()}
            aria-label='Approximated width'
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });
      const field = screen.getByRole('spinbutton', { name: 'Approximated width' });
      const before = field.getAttribute('value');

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 40 });

      expect(field.getAttribute('value')).not.toBe(before);
    });

    it('should show approximation indicator when conversion results in rounding', () => {
      const mockOnChange = vi.fn();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      // Should show approximation indicator
      expect(screen.getByText('≈')).toBeTruthy();

      // Tooltip content testing is complex in unit tests (requires hover/focus simulation)
      // The important part is that the approximation indicator is shown
    });

    it('should not show approximation indicator for exact conversions', () => {
      const mockOnChange = vi.fn();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={25.4}
            defaultValue={25.4}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      expect(screen.getByDisplayValue('1')).toBeTruthy();

      // Should NOT show approximation indicator
      expect(screen.queryByText('≈')).toBeNull();
    });

    it('should always call onChange with mm values regardless of display unit', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={25.4}
            defaultValue={25.4}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      expect(screen.getByDisplayValue('1')).toBeTruthy();

      // Clear and type new value in inches
      const input = screen.getByDisplayValue('1');
      await user.clear(input);
      await user.type(input, '2');
      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');

      // The confirmed draft is committed in the native unit.
      expect(mockOnChange.mock.calls[0]?.[0]).toBeCloseTo(50.8, 12);
    });

    it('should format values with 4 significant figures during conversion', () => {
      const mockOnChange = vi.fn();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={123.456}
            defaultValue={123.456}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByRole<HTMLInputElement>('spinbutton');
      // 123.456mm / 25.4 ≈ 4.860 inches (4 sig figs)
      expect(input.value).toMatch(/^4\.86/);
    });
  });

  describe('Unified Number Field', () => {
    it('should render a fill bar proportional to the value', () => {
      const mockOnChange = vi.fn();

      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={50}
            defaultValue={50}
            descriptor='length'
            min={0}
            max={100}
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const fillBar = container.querySelector('[class*="bg-primary"]');
      expect(fillBar).toBeTruthy();
      expect((fillBar as HTMLElement).style.width).toBe('50%');
    });

    it('should draw no fill for an unbounded value: its automatic range is a scrub window, not a limit', () => {
      const { container } = render(
        <TestWrapper>
          <ParametersNumber value={14} defaultValue={14} descriptor='length' units={defaultUnits} onChange={vi.fn()} />
        </TestWrapper>,
      );

      expect(container.querySelector('[data-slot="slider-input-fill"]')).not.toBeInTheDocument();
      expect(container.querySelector('[data-slot="slider-input-marker"]')).not.toBeInTheDocument();
    });

    it('should mark the default on the track of a field with both limits', () => {
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={75}
            defaultValue={25}
            descriptor='count'
            min={0}
            max={100}
            units={defaultUnits}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );

      expect(container.querySelector<HTMLElement>('[data-slot="slider-input-fill"]')?.style.width).toBe('75%');
      expect(container.querySelector<HTMLElement>('[data-slot="slider-input-marker"]')?.style.left).toBe('25%');
    });

    it('should clamp fill bar to 0-100%', () => {
      const mockOnChange = vi.fn();

      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={0}
            defaultValue={0}
            descriptor='length'
            min={0}
            max={100}
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const fillBar = container.querySelector('[class*="bg-primary"]');
      expect(fillBar).toBeTruthy();
      expect((fillBar as HTMLElement).style.width).toBe('0%');
    });

    it('should accept the next external value after pointer cancellation', () => {
      const mockOnChange = vi.fn();
      const properties = {
        defaultValue: 50,
        descriptor: 'length',
        min: 0,
        max: 100,
        units: defaultUnits,
        onChange: mockOnChange,
      } satisfies Omit<React.ComponentProps<typeof ParametersNumber>, 'value'>;
      const { container, rerender } = render(
        <TestWrapper>
          <ParametersNumber {...properties} value={50} />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', {
        configurable: true,
        value: 100,
      });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 25 });
      fireSliderPointerEvent(sliderInput, 'pointercancel', { clientX: 25 });
      expect(mockOnChange).not.toHaveBeenCalled();

      rerender(
        <TestWrapper>
          <ParametersNumber {...properties} value={20} />
        </TestWrapper>,
      );
      expect(screen.getByRole('spinbutton')).toHaveValue('20');
    });

    it('should enter edit mode on focus and show the input', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByRole('spinbutton');
      expect(input.className).toContain('opacity-0');

      act(() => {
        input.focus();
      });
      expect(input.className).toContain('opacity-100');
    });

    it('should exit edit mode on blur', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByRole('spinbutton');
      act(() => {
        input.focus();
      });
      expect(input.className).toContain('opacity-100');

      act(() => {
        input.blur();
      });
      expect(input.className).toContain('opacity-0');
    });

    it('should revert text on Escape', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      act(() => {
        input.focus();
      });
      await user.clear(input);
      await user.type(input, '999');
      await user.keyboard('{Escape}');

      expect(input).toHaveValue('10');
    });
  });

  describe('Input Field Interactions', () => {
    it('keeps sibling rows on their own retained drafts', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{
              ...testProjection('length', defaultUnits),
              parameterId: 'width',
              instancePointer: '/width',
            }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Width'
          />
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{
              ...testProjection('length', defaultUnits),
              parameterId: 'height',
              instancePointer: '/height',
            }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Height'
          />
        </TestWrapper>,
      );

      const width = screen.getByRole('spinbutton', { name: 'Width' });
      await user.click(width);
      await user.clear(width);
      await user.type(width, '12');

      expect(parameterCommit.draft('/width')).toEqual({ text: '12', valid: true });
      expect(parameterCommit.draft('/height')).toBeUndefined();
      expect(screen.getByRole('spinbutton', { name: 'Height' })).toHaveValue('10');
    });

    it('shows an edit still being written when the control mounts, and the authority once it settles', () => {
      let pending: ParameterDraft | undefined = {
        text: '1 in',
        valid: true,
        final: {
          status: 'pending',
          requestId: parameterRequestIdSchema.parse('test:pending'),
          base: { pointer: '/value', value: 10 },
        },
      };
      const parameterCommit = { ...createParameterCommit(), draft: () => pending };
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Pending width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Pending width' });
      expect(field).toHaveValue('25.4');

      // The shown edit is not a draft of this control: entering and leaving the field sends nothing.
      fireEvent.focus(field);
      fireEvent.blur(field);
      expect(parameterCommit.calls).toEqual([]);

      act(() => {
        pending = undefined;
        parameterCommit.setDraft('/value', undefined);
      });
      expect(field).toHaveValue('10');
    });

    it('converts an edit still being written when the display unit has changed since', () => {
      const pending: ParameterDraft = {
        text: '20',
        unit: 'mm',
        valid: true,
        final: {
          status: 'pending',
          requestId: parameterRequestIdSchema.parse('test:pending'),
          base: { pointer: '/value', value: 10 },
        },
      };
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            fieldProjection={{ ...testProjection('length', defaultUnits), displayUnit: '[in_i]', adornment: 'in' }}
            parameterCommit={{ ...createParameterCommit(), draft: () => pending }}
            onChange={vi.fn()}
            aria-label='Pending width'
          />
        </TestWrapper>,
      );
      expect(screen.getByRole('spinbutton', { name: 'Pending width' })).toHaveValue('0.7874');
    });

    it('keeps a dirty draft when an equal authority value is echoed back', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      const row = (value: number): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={value}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Echo width'
          />
        </TestWrapper>
      );
      const view = render(row(10));
      const field = screen.getByRole('spinbutton', { name: 'Echo width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');

      view.rerender(row(10));

      expect(field).toHaveValue('12');
      expect(parameterCommit.draft('/width')).toEqual({ text: '12', valid: true });
      expect(screen.queryByText(/changed to/)).not.toBeInTheDocument();
    });

    it('bases each rapid step on its own previous step while an earlier step settles', async () => {
      const user = userEvent.setup();
      /* The authority applies finals in order and, like the planner, refuses a base that no longer
       * matches its record. Each commit settles only when the test says so. */
      let record = 10;
      const settles: Array<() => void> = [];
      const outcomes: string[] = [];
      const parameterCommit: ParameterCommit & Readonly<{ calls: CommitCall[] }> = {
        ...createParameterCommit(),
        calls: [],
        commit: async (field) => {
          parameterCommit.calls.push(field);
          await new Promise<void>((resolve) => {
            settles.push(resolve);
          });
          if (field.base?.value !== record) {
            outcomes.push('rejected');
            return {
              status: 'rejected',
              requestId: parameterRequestIdSchema.parse('burst'),
              code: 'STALE_MANIFEST',
              message: 'The field changed since this edit began.',
            };
          }
          record = field.value as number;
          outcomes.push('committed');
          const committed: Awaited<ReturnType<ParameterCommit['commit']>> = {
            status: 'committed',
            requestId: parameterRequestIdSchema.parse('burst'),
            revision: { manifestRevision: 'burst' },
            write: 'applied',
          };
          return committed;
        },
      };
      const row = (): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={record}
            defaultValue={10}
            step={1}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Stepped width'
          />
        </TestWrapper>
      );
      const view = render(row());
      const field = screen.getByRole('spinbutton', { name: 'Stepped width' });
      await user.click(field);

      await user.keyboard('{ArrowUp}');
      await user.keyboard('{ArrowUp}');
      await act(async () => {
        settles[0]?.();
      });
      view.rerender(row());
      expect(field).toHaveValue('12');
      await user.keyboard('{ArrowUp}');
      await act(async () => {
        settles[1]?.();
      });
      view.rerender(row());
      await act(async () => {
        settles[2]?.();
      });
      view.rerender(row());

      expect(parameterCommit.calls.map(({ base, value }) => [base?.value, value])).toEqual([
        [10, 11],
        [11, 12],
        [12, 13],
      ]);
      expect(outcomes).toEqual(['committed', 'committed', 'committed']);
      expect(field).toHaveValue('13');
    });

    /* The form defers the record it renders, so a row's `value` can trail its own settled commits by
     * more than one step. A step taken in that window must build on the row's own last write, never
     * on the stale echo of an earlier one, or the authority refuses it as stale. */
    it('builds on its own settled step while the rendered authority still trails it', async () => {
      const user = userEvent.setup();
      let record = 10;
      const settles: Array<() => void> = [];
      const outcomes: string[] = [];
      const parameterCommit: ParameterCommit & Readonly<{ calls: CommitCall[] }> = {
        ...createParameterCommit(),
        calls: [],
        commit: async (field) => {
          parameterCommit.calls.push(field);
          await new Promise<void>((resolve) => {
            settles.push(resolve);
          });
          if (field.base?.value !== record) {
            outcomes.push('rejected');
            return {
              status: 'rejected',
              requestId: parameterRequestIdSchema.parse('lagging'),
              code: 'STALE_MANIFEST',
              message: 'The field changed since this edit began.',
            };
          }
          record = field.value as number;
          outcomes.push('committed');
          const committed: Awaited<ReturnType<ParameterCommit['commit']>> = {
            status: 'committed',
            requestId: parameterRequestIdSchema.parse('lagging'),
            revision: { manifestRevision: 'lagging' },
            write: 'applied',
          };
          return committed;
        },
      };
      const row = (value: number): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={value}
            defaultValue={10}
            step={1}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Lagging width'
          />
        </TestWrapper>
      );
      const view = render(row(10));
      const field = screen.getByRole('spinbutton', { name: 'Lagging width' });
      await user.click(field);

      await user.keyboard('{ArrowUp}');
      await act(async () => {
        settles[0]?.();
      });
      // The first step settled; the deferred form has not rendered it yet.
      await user.keyboard('{ArrowUp}');
      view.rerender(row(11));
      await act(async () => {
        settles[1]?.();
      });
      // The second step settled; the form now renders the first one, a step behind.
      expect(field).toHaveValue('12');
      await user.keyboard('{ArrowUp}');
      await act(async () => {
        settles[2]?.();
      });
      view.rerender(row(13));

      expect(parameterCommit.calls.map(({ base, value }) => [base?.value, value])).toEqual([
        [10, 11],
        [11, 12],
        [12, 13],
      ]);
      expect(outcomes).toEqual(['committed', 'committed', 'committed']);
      expect(screen.queryByText(/changed since this edit began|changed to/)).not.toBeInTheDocument();
      expect(field).toHaveValue('13');
    });

    it('does not report its own trailing echo as a change made elsewhere', async () => {
      const user = userEvent.setup();
      const settles: Array<() => void> = [];
      const parameterCommit: ParameterCommit & Readonly<{ calls: CommitCall[] }> = {
        ...createParameterCommit(),
        calls: [],
        commit: async (field) => {
          parameterCommit.calls.push(field);
          await new Promise<void>((resolve) => {
            settles.push(resolve);
          });
          const committed: Awaited<ReturnType<ParameterCommit['commit']>> = {
            status: 'committed',
            requestId: parameterRequestIdSchema.parse('echo'),
            revision: { manifestRevision: 'echo' },
            write: 'applied',
          };
          return committed;
        },
      };
      const row = (value: number): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={value}
            defaultValue={10}
            step={1}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Echoed width'
          />
        </TestWrapper>
      );
      const view = render(row(10));
      const field = screen.getByRole('spinbutton', { name: 'Echoed width' });
      await user.click(field);
      await user.keyboard('{ArrowUp}');
      await user.keyboard('{ArrowUp}');
      await act(async () => {
        settles[0]?.();
        settles[1]?.();
      });
      await user.clear(field);
      await user.type(field, '20');
      // The form catches up through the first step only.
      view.rerender(row(11));

      expect(screen.queryByText(/changed to/)).not.toBeInTheDocument();
      await user.keyboard('{Enter}');
      expect(parameterCommit.calls.at(-1)).toMatchObject({ value: 20, base: { value: 12 } });
    });

    it('should overwrite the changed value on Enter after a conflict', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      const row = (value: number): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={value}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Conflicted width'
          />
        </TestWrapper>
      );
      const view = render(row(10));
      const field = screen.getByRole('spinbutton', { name: 'Conflicted width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');

      view.rerender(row(30));

      expect(field).toHaveValue('12');
      expect(screen.getByText(/changed to 30 elsewhere/)).toBeVisible();

      await user.keyboard('{Enter}');
      expect(parameterCommit.calls[0]?.base).toMatchObject({ pointer: '/width', value: 30 });

      await user.keyboard('{Escape}');
      expect(screen.queryByText(/changed to/)).not.toBeInTheDocument();
      expect(parameterCommit.draft('/width')).toBeUndefined();
    });

    it('starts a new draft after a commit instead of reusing the entered text', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Sequential width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Sequential width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');
      await user.keyboard('{Enter}');

      expect(parameterCommit.draft('/width')).toBeUndefined();
      expect(parameterCommit.calls).toHaveLength(1);

      await user.type(field, '7');
      expect(parameterCommit.draft('/width')).toEqual({ text: '7', valid: true });
    });

    it('drops a retained draft the service discarded elsewhere', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Discarded width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Discarded width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');

      act(() => {
        parameterCommit.setDraft('/width', undefined);
      });
      await user.tab();

      expect(field).toHaveValue('10');
    });

    it('should show the saved value and keep the typed text after a refused commit', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit(() => ({
        status: 'rejected',
        requestId: parameterRequestIdSchema.parse('refused'),
        code: 'STALE_MANIFEST',
        message: 'The field changed since this edit began.',
      }));
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Refused width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Refused width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');
      await user.keyboard('{Enter}');

      expect(await screen.findByText('The field changed since this edit began.')).toBeVisible();
      expect(field).toHaveValue('10');
      expect(parameterCommit.draft('/width')).toMatchObject({
        text: '12',
        valid: true,
        final: { status: 'refused', message: 'The field changed since this edit began.' },
      });
    });

    it('stays silent when a newer edit displaced this one before it was applied', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit(() => ({
        status: 'cancelled-before-apply',
        requestId: parameterRequestIdSchema.parse('displaced'),
      }));
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Displaced width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Displaced width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '12');
      await user.keyboard('{Enter}');
      await waitFor(() => {
        expect(parameterCommit.calls).toHaveLength(1);
      });

      expect(screen.queryByText('The parameter could not be saved.')).not.toBeInTheDocument();
    });

    it('restores retained invalid text into the visible input after remount', async () => {
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();
      const view = (
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Retained width'
          />
        </TestWrapper>
      );
      const first = render(view);
      const field = screen.getByRole('spinbutton', { name: 'Retained width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, 'invalid draft');
      expect(parameterCommit.draft('/value')).toEqual({ text: 'invalid draft', valid: false });
      first.unmount();

      render(view);
      const restored = screen.getByRole('spinbutton', { name: 'Retained width' });
      expect(restored).toHaveValue('invalid draft');
    });

    it('rejects transient text outside the admitted constraints', async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{
              ...testProjection('length', defaultUnits),
              constraints: { minimum: 0, maximum: 20 },
            }}
            onChange={onChange}
            aria-label='Constrained width'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Constrained width' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, '999');
      await user.keyboard('{Enter}');

      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByText('Value must be at most 20.')).toBeVisible();
    });

    it.each<{
      name: string;
      projection: Pick<ParameterFieldProjection, 'constraints' | 'representation'>;
      text: string;
      diagnostic: string;
    }>([
      {
        name: 'exclusive bound',
        projection: { constraints: { exclusiveMaximum: 20 }, representation: 'binary64' },
        text: '20',
        diagnostic: 'Value must be less than 20.',
      },
      {
        name: 'multiple-of lattice',
        projection: { constraints: { multipleOf: 0.5 }, representation: 'binary64' },
        text: '10.25',
        diagnostic: 'Value must be a multiple of 0.5.',
      },
      {
        name: 'safe-integer representation',
        projection: { constraints: {}, representation: 'safe-integer' },
        text: String(Number.MAX_SAFE_INTEGER + 1),
        diagnostic: 'Enter a whole number.',
      },
    ])('rejects transient $name without a geometry update', async ({ projection, text, diagnostic }) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            fieldProjection={{ ...testProjection('length', defaultUnits), ...projection }}
            onChange={onChange}
            aria-label='Admitted transient value'
          />
        </TestWrapper>,
      );
      const field = screen.getByRole('spinbutton', { name: 'Admitted transient value' });
      await user.click(field);
      await user.clear(field);
      await user.type(field, text);
      await user.keyboard('{Enter}');

      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByText(diagnostic)).toBeVisible();
      expect(field).toHaveValue(text);
    });

    it('converts an explicit display unit and commits the native value against its own field', async () => {
      const onChange = vi.fn();
      const user = userEvent.setup();
      const parameterCommit = createParameterCommit();

      const row = (value: number): React.JSX.Element => (
        <TestWrapper>
          <ParametersNumber
            value={value}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            fieldProjection={{
              status: 'unit-bearing',
              schema: { resource: 'urn:taucad:test:provider-configuration', pointer: '/properties/width' },
              instancePointer: '/width',
              parameterId: 'width',
              representation: 'binary64',
              constraints: {},
              nativeUnit: 'mm',
              displayUnit: 'mm',
              adornment: 'mm',
              guessed: false,
            }}
            parameterCommit={parameterCommit}
            onChange={onChange}
          />
        </TestWrapper>
      );
      const view = render(row(10));

      const input = screen.getByDisplayValue('10');
      await user.clear(input);
      await user.type(input, '2.1 cm');
      await user.keyboard('{Enter}');

      expect(parameterCommit.calls).toEqual([
        {
          pointer: '/width',
          value: 21,
          pressure: 'final',
          draft: { text: '2.1 cm', unit: 'mm', valid: true },
          base: {
            pointer: '/width',
            value: 10,
            binding: { representation: 'binary64', unit: 'mm' },
          },
        },
      ]);
      // An authoritative row never reports through the form: the sidecar write is the render trigger.
      expect(onChange).not.toHaveBeenCalled();

      view.rerender(row(21));
      expect(input).toHaveValue('21');
    });

    it('forwards the newest drag sample directly to the scrub lane', () => {
      const scrub = vi.fn();
      const parameterCommit = { ...createParameterCommit(), scrub };
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
            aria-label='Dragged width'
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 10 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 20 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 30 });

      expect(scrub).toHaveBeenCalledTimes(3);
      expect(scrub).toHaveBeenLastCalledWith({ pointer: '/width', value: 16 });
    });

    it('should announce the dragged value in the row’s own words and end it on release', () => {
      const announce = vi.fn();
      const parameterCommit = { ...createParameterCommit(), scrub: vi.fn(), announce };
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            name='Width'
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 30 });
      expect(announce).toHaveBeenLastCalledWith(
        {
          pointer: '/width',
          label: 'Width',
          valueText: '16 mm',
          isLive: true,
        },
        '/width',
      );

      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 30 });
      expect(announce).toHaveBeenLastCalledWith(undefined, '/width');
    });

    it('should take the value off the viewer when the drag reaches one that cannot be entered', () => {
      const announce = vi.fn();
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            min={0}
            max={12}
            fieldProjection={{ ...testProjection('length', defaultUnits), constraints: { exclusiveMaximum: 12 } }}
            parameterCommit={{ ...createParameterCommit(), scrub: vi.fn(), announce }}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 10 });
      expect(announce).toHaveBeenLastCalledWith(expect.objectContaining({ pointer: '/value' }), '/value');
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 100 });
      expect(announce).toHaveBeenLastCalledWith(undefined, '/value');
    });

    it('should say the model is not following a sample its lane drops, or a drag with no lane', () => {
      const announce = vi.fn();
      const dropped = { ...createParameterCommit(), scrub: vi.fn(), followsScrub: () => false, announce };
      const { container, rerender } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={dropped}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 30 });
      expect(announce).toHaveBeenLastCalledWith(expect.objectContaining({ isLive: false }), '/value');
      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 30 });

      rerender(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={{ ...createParameterCommit(), announce }}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 30 });
      expect(announce).toHaveBeenLastCalledWith(expect.objectContaining({ isLive: false }), '/value');
    });

    it('should end its own drag when the row leaves mid-gesture, and do nothing when it leaves at rest', () => {
      const announce = vi.fn();
      const endScrub = vi.fn(async () => undefined);
      const parameterCommit = { ...createParameterCommit(), scrub: vi.fn(), endScrub, announce };
      const row = (
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>
      );

      render(row).unmount();
      expect(endScrub).not.toHaveBeenCalled();
      expect(announce).not.toHaveBeenCalled();

      const { container, unmount } = render(row);
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });
      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 30 });
      unmount();

      expect(announce).toHaveBeenLastCalledWith(undefined, '/value');
      expect(endScrub).toHaveBeenCalledExactlyOnceWith();
    });

    it('sends source-unit scrub text for only the dragged field', () => {
      const scrub = vi.fn();
      const parameterCommit = { ...createParameterCommit(), scrub };
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={20}
            defaultValue={20}
            descriptor='length'
            units={createUnits('in', 'in')}
            sourceUnit='in'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 25 });

      expect(scrub).toHaveBeenLastCalledWith({ pointer: '/value', value: '30 in' });
    });

    it('restores the committed record when a scrub releases at its base', () => {
      const endScrub = vi.fn();
      const parameterCommit = { ...createParameterCommit(), scrub: vi.fn(), endScrub };
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            fieldProjection={{ ...testProjection('length', defaultUnits), instancePointer: '/width' }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 10 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 0 });

      expect(parameterCommit.calls).toHaveLength(0);
      expect(endScrub).toHaveBeenCalledWith();
    });

    it('should send one final after a scrub and nothing after it', () => {
      const scrub = vi.fn();
      const endScrub = vi.fn();
      const parameterCommit = { ...createParameterCommit(), scrub, endScrub };
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 25 });
      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 25 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 50 });

      expect(scrub).toHaveBeenCalledOnce();
      expect(parameterCommit.calls).toHaveLength(1);
      expect(parameterCommit.calls[0]).toMatchObject({ pressure: 'final', value: 15 });
      expect(endScrub).toHaveBeenCalledOnce();
      expect(endScrub.mock.calls[0]![0]).toBeInstanceOf(Promise);
    });

    it('should commit a fractional drag on a field whose default is 0', () => {
      const parameterCommit = createParameterCommit();
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={0}
            defaultValue={0}
            min={-1}
            max={1}
            descriptor='length'
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 10 });
      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 10 });

      expect(parameterCommit.calls[0]).toMatchObject({ value: 0.2, pressure: 'final' });
    });

    it('should step a declared integer field by whole numbers from a default of 0', () => {
      const parameterCommit = createParameterCommit();
      const { container } = render(
        <TestWrapper>
          <ParametersNumber
            value={0}
            defaultValue={0}
            min={0}
            max={10}
            step={0.25}
            fieldProjection={{
              ...testProjection('length', defaultUnits),
              representation: 'safe-integer',
            }}
            parameterCommit={parameterCommit}
            onChange={vi.fn()}
          />
        </TestWrapper>,
      );
      const sliderInput = container.querySelector<HTMLElement>('[data-slot="slider-input"]')!;
      Object.defineProperty(sliderInput, 'offsetWidth', { configurable: true, value: 100 });

      fireSliderPointerEvent(sliderInput, 'pointerdown', { clientX: 0 });
      fireSliderPointerEvent(sliderInput, 'pointermove', { clientX: 63 });
      fireSliderPointerEvent(sliderInput, 'pointerup', { clientX: 63 });

      expect(parameterCommit.calls[0]).toMatchObject({ value: 6, pressure: 'final' });
    });

    it('should update value when typing in input', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      await user.clear(input);
      await user.type(input, '25');
      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');

      // Complete text drafts commit on Enter.
      expect(mockOnChange).toHaveBeenCalledWith(25);
    });

    it('should not commit value on blur if user did not edit', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');

      // Focus and blur without editing
      await user.click(input);
      await user.tab();

      // OnChange should NOT be called on blur without edit
      // (it might have been called during render/initialization, but not from blur)
      const callCount = mockOnChange.mock.calls.length;

      // Click again and blur again
      await user.click(input);
      await user.tab();

      // Call count should not increase
      expect(mockOnChange.mock.calls.length).toBe(callCount);
    });

    it('should not commit approximated value on blur without edit', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();
      const inchUnits = createUnits('mm', 'in');

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={inchUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      // Should show approximation indicator
      expect(screen.getByText('≈')).toBeTruthy();

      mockOnChange.mockClear();

      const input = screen.getByRole('spinbutton');

      // Focus and blur without editing
      await user.click(input);
      await user.tab();

      // OnChange should NOT be called
      expect(mockOnChange).not.toHaveBeenCalled();
    });

    it('should parse length input with units', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={25.4}
            defaultValue={25.4}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('25.4');
      await user.clear(input);
      await user.type(input, '1 in');

      // Equivalent input is a semantic no-op before and after confirmation.
      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      expect(mockOnChange).not.toHaveBeenCalled();
    });

    it('should convert display value on Enter without emitting onChange', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={25.4}
            defaultValue={25.4}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('25.4');
      await user.clear(input);
      await user.type(input, '1in');

      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      expect(mockOnChange).not.toHaveBeenCalled();

      // Display value should be updated to the converted value (25.4mm displayed as "25.4")
      // After blur, the input should show the formatted value
      const updatedInput = screen.getByDisplayValue('25.4');
      expect(updatedInput).toBeInTheDocument();
    });

    it('should parse fractional input', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      await user.clear(input);
      await user.type(input, '1/2 in');

      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      expect(mockOnChange.mock.calls[0]?.[0]).toBeCloseTo(12.7, 12);
    });

    it('should parse feet and inches notation', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      await user.clear(input);
      await user.type(input, "1'");

      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      expect(mockOnChange).toHaveBeenCalledWith(304.8);
    });

    it('should handle empty input gracefully', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      await user.clear(input);

      // Empty input should not call onChange
      // The input should be empty but not propagate
      expect(input).toHaveValue('');
    });

    it('should restore original value when blurring empty input', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');
      await user.clear(input);
      await user.tab();

      // Should restore to original value
      expect(input).toHaveValue('10');
    });

    it('should update input value in real-time when arrow keys are pressed while focused', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');

      // Focus the input
      await user.click(input);
      expect(input).toHaveFocus();

      // Press arrow up (should increment by step)
      await user.keyboard('{ArrowUp}');

      // Input should show updated value immediately (10 + 1 = 11)
      expect(input).toHaveValue('11');

      // OnChange should have been called with the new value in mm
      expect(mockOnChange).toHaveBeenCalledWith(11);

      // Press arrow down (should decrement by step)
      mockOnChange.mockClear();
      await user.keyboard('{ArrowDown}');

      // Input should show updated value immediately (11 - 1 = 10)
      expect(input).toHaveValue('10');

      // OnChange should have been called with the new value in mm
      expect(mockOnChange).toHaveBeenCalledWith(10);
    });

    it('should not overwrite user typing after arrow key press', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('10');

      // Focus the input
      await user.click(input);

      // Press arrow up
      await user.keyboard('{ArrowUp}');
      expect(input).toHaveValue('11');

      // Start typing - this should preserve user input
      await user.keyboard('5');

      // Input should show user's typing, not be overwritten
      expect(input).toHaveValue('115');
    });
  });

  describe('Disabled State', () => {
    it('should disable input when disabled prop is true', () => {
      const mockOnChange = vi.fn();

      render(
        <TestWrapper>
          <ParametersNumber
            disabled
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByRole('spinbutton');
      expect(input).toBeDisabled();
    });

    it('should not call onChange when disabled', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            disabled
            value={10}
            defaultValue={10}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByRole('spinbutton');

      // Try to type in disabled input
      await user.type(input, '5');

      // OnChange should not be called
      expect(mockOnChange).not.toHaveBeenCalled();
    });
  });

  describe('Edge Cases', () => {
    it('should group a committed standalone value without changing its edit value', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={123_456_789}
            defaultValue={1}
            descriptor='unitless'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('123,456,789');
      await user.click(input);
      expect(input).toHaveValue('123,456,789');
    });

    it('should handle decimal precision correctly', async () => {
      const mockOnChange = vi.fn();
      const user = userEvent.setup();

      render(
        <TestWrapper>
          <ParametersNumber
            value={0.1}
            defaultValue={0.1}
            descriptor='length'
            units={defaultUnits}
            onChange={mockOnChange}
          />
        </TestWrapper>,
      );

      const input = screen.getByDisplayValue('0.1');
      await user.clear(input);
      await user.type(input, '0.123456789');
      expect(mockOnChange).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');

      // Committed native precision is not reduced to display precision.
      expect(mockOnChange).toHaveBeenCalledWith(Number('0.123456789'));
    });
  });
});
