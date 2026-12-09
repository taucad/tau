// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { GetParametersOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import {
  ChatMessageToolGetParameters,
  formatParameterValue,
  parameterLabel,
} from '#routes/w.$workspace.$project/chat-message-tool-get-parameters.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));

vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink({ children, path }: { readonly children: React.ReactNode; readonly path: string }): React.JSX.Element {
    return <a href={`#${path}`}>{children}</a>;
  },
}));

type Invocation = ToolInvocation<typeof toolName.getParameters>;

const current: GetParametersOutput['current'] = {
  entry: { activeGroup: 'Default', groups: { Default: { values: { wallThickness: 3 } } } },
  identity: { manifestRevision: 'rev-1' },
};

const settled = (output: GetParametersOutput): Invocation => ({
  toolCallId: 'params-1',
  state: 'output-available',
  input: { targetFile: 'main.scad' },
  output,
});

const resolved: GetParametersOutput = {
  status: 'resolved',
  detail: 'values',
  parameters: {
    '/wallThickness': { value: 3, default: 2, unit: 'mm' },
    '/material': { value: 'PLA', default: 'PLA', enum: ['PLA', 'PETG', 'ABS'] },
    '/hasLid': { value: true, default: true },
  },
  current,
};

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

afterEach(cleanup);

describe('parameterLabel', () => {
  it('should read a pointer as the Parameters pane names it', () => {
    expect(parameterLabel('/voxelSize')).toBe('Voxel Size');
    expect(parameterLabel('/body/wall_thickness')).toBe('Body › Wall Thickness');
  });
});

describe('formatParameterValue', () => {
  it('should show scalars plainly, with their unit', () => {
    expect(formatParameterValue(3, 'mm')).toBe('3 mm');
    expect(formatParameterValue(0.1 + 0.2)).toBe('0.3');
    expect(formatParameterValue('PETG')).toBe('PETG');
    expect(formatParameterValue(false, 'mm')).toBe('false');
    expect(formatParameterValue([10, 20], 'mm')).toBe('10, 20 mm');
  });

  it('should cut a long structured value', () => {
    const text = formatParameterValue({
      points: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [5, 5],
      ],
    });
    expect(text.length).toBeLessThanOrEqual(40);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('ChatMessageToolGetParameters', () => {
  it('should name the file it is reading while the call runs', () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest({ toolCallId: 'params-1', state: 'input-streaming', input: { targetFile: 'main.scad' } })}
      />,
    );

    expect(phraseOf('Reading')).toBe('Reading parameters of main.scad…');
    expect(screen.getByRole('link', { name: 'main.scad' })).toBeInTheDocument();
  });

  it('should not crash on a call whose input has not arrived', () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest({ toolCallId: 'params-1', state: 'input-streaming', input: undefined })}
      />,
    );

    expect(phraseOf('Reading')).toBe('Reading parameters of a file…');
  });

  it('should count the parameters and list each value, with its default when it differs', async () => {
    render(<ChatMessageToolGetParameters part={admittedForTest(settled(resolved))} />);

    const header = screen.getByRole('button', { name: 'Read 3 parameters of main.scad' });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(header);

    expect(screen.getByText('Wall Thickness')).toBeVisible();
    expect(screen.getByText('3 mm')).toBeVisible();
    expect(screen.getByText('default 2 mm')).toBeVisible();
    expect(screen.getByText('PLA')).toBeVisible();
    expect(screen.getByText('true')).toBeVisible();
    /* A value at its default carries no default beside it. */
    expect(screen.queryByText('default PLA')).not.toBeInTheDocument();
    expect(screen.queryByText(/\{|"/u)).not.toBeInTheDocument();
  });

  it('should name the active group when there is more than one', () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest(
          settled({
            ...resolved,
            current: {
              ...current,
              entry: { activeGroup: 'Tall', groups: { Default: { values: {} }, Tall: { values: {} } } },
            },
          }),
        )}
      />,
    );

    expect(phraseOf('Read')).toBe('Read 3 parameters of main.scad · Tall group');
  });

  it('should say a file has no parameters, with nothing to open', () => {
    render(<ChatMessageToolGetParameters part={admittedForTest(settled({ ...resolved, parameters: {} }))} />);

    expect(phraseOf('Found')).toBe('Found no parameters in main.scad');
    expect(screen.queryByRole('button', { name: /Found/u })).not.toBeInTheDocument();
  });

  it('should read the full manifest without showing it', () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest(
          settled({ status: 'resolved', detail: 'full', manifest: { schema: { type: 'object' } }, current }),
        )}
      />,
    );

    expect(phraseOf('Read')).toBe('Read parameter manifest of main.scad');
    expect(screen.queryByText(/object/u)).not.toBeInTheDocument();
  });

  it('should say it could not read the parameters and show why', async () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest(
          settled({
            status: 'unresolved',
            diagnostics: [
              {
                code: 'INVALID_RECORD',
                message: 'The saved parameter values could not be read.',
                severity: 'error',
                resource: 'main.scad.params.json',
                schemaPointer: '',
              },
              {
                code: 'INVALID_SCHEMA',
                message: 'Expected a number.',
                severity: 'warning',
                resource: 'main.scad',
                schemaPointer: '/properties/height',
                instancePointer: '/height',
              },
            ],
          }),
        )}
      />,
    );

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Couldn’t read parameters of main.scad · The saved parameter values could not be read',
      }),
    );

    expect(screen.getByText('The saved parameter values could not be read.')).toBeVisible();
    expect(screen.getByText('Height:')).toBeVisible();
    expect(screen.queryByText('INVALID_RECORD')).not.toBeInTheDocument();
  });

  it('should hand a failed call to the shared error card', () => {
    render(
      <ChatMessageToolGetParameters
        part={admittedForTest({
          toolCallId: 'params-1',
          state: 'output-error',
          input: { targetFile: 'main.scad' },
          errorText: 'boom',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('read parameters of main.scad: boom');
  });

  it('should say an approval is awaited or was refused', () => {
    const approval = { id: 'approval-1' };
    const { rerender } = render(
      <ChatMessageToolGetParameters
        part={admittedForTest({
          toolCallId: 'params-1',
          state: 'approval-requested',
          input: { targetFile: 'main.scad' },
          approval,
        })}
      />,
    );
    expect(phraseOf('Awaiting approval')).toBe('Awaiting approval to read parameters of main.scad');

    rerender(
      <ChatMessageToolGetParameters
        part={admittedForTest({
          toolCallId: 'params-1',
          state: 'output-denied',
          input: { targetFile: 'main.scad' },
          approval: { ...approval, approved: false },
        })}
      />,
    );
    expect(phraseOf('Not approved')).toBe('Not approved · read parameters of main.scad');
  });
});
