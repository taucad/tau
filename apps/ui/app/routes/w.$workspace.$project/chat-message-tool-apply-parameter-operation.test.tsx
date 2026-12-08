// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ApplyParameterOperationInput, ApplyParameterOperationOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolApplyParameterOperation } from '#routes/w.$workspace.$project/chat-message-tool-apply-parameter-operation.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, noun }: { readonly errorText: string; readonly noun: string }) => (
    <div role='alert'>
      {noun}: {errorText}
    </div>
  ),
}));

type Invocation = ToolInvocation<typeof toolName.applyParameterOperation>;
type Operation = NonNullable<Extract<ApplyParameterOperationInput, { action: 'propose' }>['operation']>;

const propose = (operation: Operation): ApplyParameterOperationInput => ({
  action: 'propose',
  targetFile: 'main.scad',
  requestId: 'req-1',
  expected: { manifestRevision: 'rev-1' },
  pressure: 'final',
  operation,
});

const committed: ApplyParameterOperationOutput = {
  outcome: { status: 'committed', requestId: 'req-1', revision: { manifestRevision: 'rev-2' }, write: 'applied' },
};

const settled = (input: ApplyParameterOperationInput, output: ApplyParameterOperationOutput): Invocation => ({
  toolCallId: 'apply-1',
  state: 'output-available',
  input,
  output,
});

const batch: Operation = {
  kind: 'batch',
  group: 'Default',
  edits: [
    { pointer: '/wallThickness', value: 3, inputUnit: 'mm' },
    { pointer: '/height', value: 120 },
    { pointer: '/material', value: 'PETG' },
  ],
};

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

const renderSettled = (input: ApplyParameterOperationInput, output: ApplyParameterOperationOutput): void => {
  render(<ChatMessageToolApplyParameterOperation part={admittedForTest(settled(input, output))} />);
};

afterEach(cleanup);

describe('ChatMessageToolApplyParameterOperation', () => {
  it('should say which value a single edit set, with nothing to open', () => {
    renderSettled(propose({ kind: 'native-value', group: 'Default', pointer: '/voxelSize', value: 0.5 }), committed);

    expect(phraseOf('Set')).toBe('Set Voxel Size to 0.5');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should carry the unit of a unit-value edit', () => {
    renderSettled(
      propose({ kind: 'unit-value', group: 'Default', pointer: '/wallThickness', inputUnit: 'in', value: '0.125' }),
      committed,
    );

    expect(phraseOf('Set')).toBe('Set Wall Thickness to 0.125 in');
  });

  it('should count a batch and list each new value on opening', async () => {
    renderSettled(propose(batch), committed);

    await userEvent.click(screen.getByRole('button', { name: 'Set 3 parameters' }));

    expect(screen.getByText('Wall Thickness')).toBeVisible();
    expect(screen.getByText('3 mm')).toBeVisible();
    expect(screen.getByText('120')).toBeVisible();
    expect(screen.getByText('PETG')).toBeVisible();
    expect(screen.queryByText(/\{|"/u)).not.toBeInTheDocument();
  });

  it('should give a parameter written twice in one batch one row, holding its final value', async () => {
    renderSettled(
      propose({
        kind: 'batch',
        group: 'Default',
        edits: [
          { pointer: '/height', value: 120 },
          { pointer: '/width', value: 80 },
          { pointer: '/height', value: 140 },
        ],
      }),
      committed,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Set 2 parameters' }));
    expect(screen.getAllByText('Height')).toHaveLength(1);
    expect(screen.getByText('140')).toBeVisible();
    expect(screen.queryByText('120')).not.toBeInTheDocument();
  });

  it('should say when a write changed nothing', () => {
    renderSettled(propose({ kind: 'native-value', group: 'Default', pointer: '/height', value: 120 }), {
      outcome: {
        status: 'committed',
        requestId: 'req-1',
        revision: { manifestRevision: 'rev-1' },
        write: 'durable-no-op',
      },
    });

    expect(phraseOf('Set')).toBe('Set Height to 120 · no change');
  });

  it.each([
    [{ kind: 'reset-group', group: 'Default' }, 'Reset', 'Reset group Default'],
    [{ kind: 'create-group', group: 'Tall' }, 'Created', 'Created group Tall'],
    [{ kind: 'delete-group', group: 'Tall' }, 'Deleted', 'Deleted group Tall'],
    [{ kind: 'select-group', group: 'Tall' }, 'Switched to', 'Switched to group Tall'],
    [{ kind: 'rename-group', group: 'Tall', nextGroup: 'Taller' }, 'Renamed', 'Renamed group Tall to Taller'],
    [
      { kind: 'replace-group-values', group: 'Tall', values: { height: 200, lid: { depth: 4 } } },
      'Replaced values of',
      'Replaced values of group Tall · 2 parameters',
    ],
  ] satisfies ReadonlyArray<readonly [Operation, string, string]>)(
    'should name a group operation (%o)',
    (operation, verb, phrase) => {
      renderSettled(propose(operation), committed);

      expect(phraseOf(verb)).toBe(phrase);
    },
  );

  it('should wait for confirmation of a unit change', () => {
    renderSettled(
      propose({
        kind: 'source-unit',
        mode: 'preserve-size',
        group: 'Default',
        pointer: '/wallThickness',
        unit: 'in',
        producerCapability: { producer: 'openscad', sourceRevision: 'src-1', capability: 'units' },
      }),
      {
        outcome: {
          status: 'confirmation-required',
          requestId: 'req-1',
          proposed: {
            entry: { activeGroup: 'Default', groups: { Default: { values: {} } } },
            identity: { manifestRevision: 'rev-2' },
          },
          planFingerprint: 'plan-1',
          producerCapability: { producer: 'openscad', sourceRevision: 'src-1', capability: 'units' },
        },
      },
    );

    expect(phraseOf('Awaiting confirmation')).toBe('Awaiting confirmation to change unit of Wall Thickness to in');
  });

  it('should open on the reason a rejected change was not applied', async () => {
    renderSettled(propose({ kind: 'native-value', group: 'Default', pointer: '/height', value: 900 }), {
      outcome: {
        status: 'rejected',
        requestId: 'req-1',
        code: 'OUT_OF_RANGE',
        message: 'Height must be at most 300.',
      },
    });

    await userEvent.click(screen.getByRole('button', { name: 'Couldn’t set Height to 900' }));
    expect(screen.getByText('Height must be at most 300. (OUT_OF_RANGE)')).toBeVisible();
  });

  it('should keep an unconfirmed outcome open', () => {
    renderSettled(propose(batch), {
      outcome: { status: 'indeterminate', requestId: 'req-1', code: 'WRITE_TIMEOUT', message: 'WRITE_TIMEOUT' },
    });

    expect(phraseOf('Not confirmed')).toBe('Not confirmed · set 3 parameters');
    expect(screen.getByText('WRITE_TIMEOUT')).toBeVisible();
    expect(screen.getByText('Wall Thickness')).toBeVisible();
  });

  it('should read confirm and cancel calls by their action', () => {
    const { rerender } = render(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest(
          settled(
            { action: 'confirm', targetFile: 'main.scad', requestId: 'req-1', planFingerprint: 'plan-1' },
            committed,
          ),
        )}
      />,
    );
    expect(phraseOf('Confirmed')).toBe('Confirmed parameter change');

    rerender(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest(
          settled(
            { action: 'cancel', targetFile: 'main.scad', requestId: 'req-1' },
            { outcome: { status: 'cancelled-before-apply', requestId: 'req-1' } },
          ),
        )}
      />,
    );
    expect(phraseOf('Cancelled')).toBe('Cancelled parameter change');
  });

  it('should read a partial streaming input without crashing', () => {
    const { rerender } = render(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest({
          toolCallId: 'apply-1',
          state: 'input-streaming',
          input: { action: 'propose', operation: { kind: 'batch', edits: [{ pointer: '/hei' }] } },
        } as Invocation)}
      />,
    );
    expect(phraseOf('Changing')).toBe('Changing parameters…');

    rerender(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest({ toolCallId: 'apply-1', state: 'input-streaming', input: undefined })}
      />,
    );
    expect(phraseOf('Changing')).toBe('Changing parameters…');

    rerender(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest({
          toolCallId: 'apply-1',
          state: 'input-available',
          input: propose({ kind: 'native-value', group: 'Default', pointer: '/height', value: 120 }),
        })}
      />,
    );
    expect(phraseOf('Setting')).toBe('Setting Height to 120…');
  });

  it('should hand a failed call to the shared error card', () => {
    render(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest({
          toolCallId: 'apply-1',
          state: 'output-error',
          input: propose(batch),
          errorText: 'boom',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('parameter change: boom');
  });

  it('should say an approval is awaited', () => {
    render(
      <ChatMessageToolApplyParameterOperation
        part={admittedForTest({
          toolCallId: 'apply-1',
          state: 'approval-requested',
          input: propose({ kind: 'reset-group', group: 'Default' }),
          approval: { id: 'approval-1' },
        })}
      />,
    );

    expect(phraseOf('Awaiting approval')).toBe('Awaiting approval to reset group Default');
  });
});
