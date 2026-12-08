// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CheckJobOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolCheckJob } from '#routes/w.$workspace.$project/chat-message-tool-check-job.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, noun }: { readonly errorText: string; readonly noun: string }) => (
    <div role='alert'>
      {noun}: {errorText}
    </div>
  ),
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
    input: { machineId: 'workshop-x1c', targetFile: 'main.scad' },
    output,
  });

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

afterEach(cleanup);

describe('ChatMessageToolCheckJob', () => {
  it('should say a program is ready on its machine, with its layers and time one click away', () => {
    render(<ChatMessageToolCheckJob part={checked({ status: 'ready', simulated: false, program })} />);

    expect(phraseOf('Ready to print')).toBe('Ready to print pyramid.gcode.3mf on workshop-x1c');
    fireEvent.click(screen.getByRole('button', { name: 'Ready to print pyramid.gcode.3mf on workshop-x1c' }));
    expect(screen.getByText('125 layers · about 1 h 5 min')).toBeVisible();
  });

  it('should say a simulator is simulated, and Ready to run for a machine that does not print', () => {
    render(
      <ChatMessageToolCheckJob
        part={checked({
          status: 'ready',
          simulated: true,
          program: { name: 'sign.nc', facts: { process: 'milling' } },
        })}
      />,
    );

    expect(phraseOf('Ready to run')).toBe('Ready to run sign.nc on workshop-x1c (simulated)');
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

    expect(screen.getByRole('button', { name: 'Not ready · pyramid.gcode.3mf on workshop-x1c' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Build plate clear').parentElement).toHaveTextContent(
      'Build plate clear · A print is still on the plate · clears with a person: Remove the last print.',
    );
    expect(screen.getByText('Homed').parentElement).toHaveTextContent('Homed · clears with Home');
    expect(screen.queryByText(/machine_action/u)).not.toBeInTheDocument();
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

    expect(screen.getByRole('button', { name: 'Program refused · main.scad on workshop-x1c' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      screen.getByText(
        'Workshop X1C refused the program, so nothing was recorded or sent: The model is too tall. (TOO_TALL)',
      ),
    ).toBeVisible();
  });

  it('should show the file being checked from partial input while it streams', () => {
    render(
      <ChatMessageToolCheckJob
        part={admittedForTest({ toolCallId: 'check-1', state: 'input-streaming', input: { targetFile: 'main.scad' } })}
      />,
    );

    expect(phraseOf('Checking')).toBe('Checking a job for main.scad');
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

    expect(screen.getByRole('alert')).toHaveTextContent('job check: This host cannot prepare jobs.');
  });
});
