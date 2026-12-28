// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CheckJobOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolCheckJob } from '#routes/w.$workspace.$project/chat-message-tool-check-job.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';
import { machineIdSchema } from '@taucad/runtime/machine/ids';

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

const program = {
  name: 'pyramid.gcode.3mf',
  estimatedDuration: 3_900_000,
  facts: { process: 'fff', layers: 125 },
} as const;

const checked = (output: CheckJobOutput) =>
  admittedForTest<ToolInvocation<typeof toolName.checkJob>>({
    toolCallId: 'check-1',
    state: 'output-available',
    input: { machineId: machineIdSchema.parse('workshop-x1c'), targetFile: 'main.scad' },
    output,
  });

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

afterEach(cleanup);

describe('ChatMessageToolCheckJob', () => {
  it('should say a program is ready, with its layers and time one click away, and never the machine id', () => {
    render(<ChatMessageToolCheckJob part={checked({ status: 'ready', simulated: false, program })} />);

    expect(phraseOf('Ready to print')).toBe('Ready to print pyramid.gcode.3mf');
    fireEvent.click(screen.getByRole('button', { name: 'Ready to print pyramid.gcode.3mf' }));
    expect(screen.getByText('125 layers · about 1 h 5 min')).toBeVisible();
    expect(screen.queryByText(/workshop-x1c/u)).not.toBeInTheDocument();
  });

  it('should name the machine by the name the answer gives it', () => {
    render(
      <ChatMessageToolCheckJob
        part={checked({ status: 'ready', simulated: false, program, machineName: 'Workshop X1C' } as CheckJobOutput)}
      />,
    );

    expect(phraseOf('Ready to print')).toBe('Ready to print pyramid.gcode.3mf on Workshop X1C');
  });

  it('should say Ready to simulate for a simulator, and Ready to run for a machine that does not print', () => {
    const { rerender } = render(
      <ChatMessageToolCheckJob part={checked({ status: 'ready', simulated: true, program })} />,
    );
    expect(phraseOf('Ready to simulate')).toBe('Ready to simulate pyramid.gcode.3mf');

    rerender(
      <ChatMessageToolCheckJob
        part={checked({
          status: 'ready',
          simulated: false,
          program: { name: 'sign.nc', facts: { process: 'milling' } },
        })}
      />,
    );
    expect(phraseOf('Ready to run')).toBe('Ready to run sign.nc');
  });

  it('should open a blocked check on what blocks the start, without agent tool references', () => {
    render(
      <ChatMessageToolCheckJob
        part={checked({
          status: 'blocked',
          program,
          checks: [
            {
              id: 'plate-clear',
              label: 'Build plate clear',
              state: 'blocked',
              detail: 'A print is still on the plate',
              remedy: 'a person: Remove the last print.',
            },
            {
              id: 'homed',
              label: 'Homed',
              state: 'attention',
              remedy: 'Home (machine_action motion motion.home)',
            },
          ],
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Not ready · pyramid.gcode.3mf' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    /* The remedy reads on its own line, as an instruction (M8). */
    expect(screen.getByText('Build plate clear').parentElement).toHaveTextContent(
      'Build plate clear · A print is still on the plate',
    );
    expect(screen.getByText('To fix: Remove the last print.')).toHaveAttribute('data-slot', 'machine-remedy');
    expect(screen.getByText('To fix: run “Home” first.')).toBeVisible();
    expect(screen.queryByText(/machine_action|clears with/u)).not.toBeInTheDocument();
  });

  it('should open a refused program on the reason, naming the file the call checked', () => {
    render(
      <ChatMessageToolCheckJob
        part={checked({
          status: 'refused',
          message:
            'Workshop X1C refused the program, so nothing was recorded or sent: The model is too tall. (TOO_TALL)',
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Program refused · main.scad' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(document.querySelector('[data-tone="error"]')).not.toBeNull();
    /* The machine's words stay; the code it appends for the agent does not. */
    expect(
      screen.getByText('Workshop X1C refused the program, so nothing was recorded or sent: The model is too tall.'),
    ).toBeVisible();
    expect(screen.queryByText(/TOO_TALL/u)).not.toBeInTheDocument();
  });

  it('should show the file being checked from partial input while it streams', () => {
    render(
      <ChatMessageToolCheckJob
        part={admittedForTest({ toolCallId: 'check-1', state: 'input-streaming', input: { targetFile: 'main.scad' } })}
      />,
    );

    expect(phraseOf('Checking')).toBe('Checking a job for main.scad…');
    expect(screen.getByRole('link', { name: 'main.scad' })).toBeInTheDocument();
  });

  it('should hand a failure to the shared tool error', () => {
    render(
      <ChatMessageToolCheckJob
        part={admittedForTest({
          toolCallId: 'check-1',
          state: 'output-error',
          input: { targetFile: 'main.scad' },
          errorText: 'This host cannot prepare jobs.',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('check a job for main.scad: This host cannot prepare jobs.');
  });
});
