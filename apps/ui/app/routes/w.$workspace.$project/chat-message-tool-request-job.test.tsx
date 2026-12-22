// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { RequestJobOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolRequestJob, jobReason } from '#routes/w.$workspace.$project/chat-message-tool-request-job.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';
import { machineJobIdSchema, machineIdSchema } from '@taucad/runtime/machine/ids';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action?: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));

type RequestJobInvocation = ToolInvocation<typeof toolName.requestJob>;

const settled = (job: Partial<RequestJobOutput['job']>, output: Partial<RequestJobOutput>): RequestJobInvocation => ({
  toolCallId: 'job-1',
  state: 'output-available',
  input: { machineId: machineIdSchema.parse('workshop-x1c'), targetFile: 'main.scad' },
  output: {
    job: {
      jobId: machineJobIdSchema.parse('job-1'),
      machineId: machineIdSchema.parse('workshop-x1c'),
      state: 'started',
      program: { name: 'pyramid.gcode.3mf', facts: { process: 'fff', layers: 150 } },
      ...job,
    },
    ...output,
  },
});

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

afterEach(cleanup);

describe('ChatMessageToolRequestJob', () => {
  it('should say a print started, on the machine the person named, with nothing to press', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(settled({ state: 'started' }, { machineName: 'Workshop X1C', approval: 'approved' }))}
      />,
    );

    expect(phraseOf('Started printing')).toBe('Started printing pyramid.gcode.3mf on Workshop X1C');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should say running for a started job on a machine that does not print', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(
          settled(
            { state: 'started', program: { name: 'sign.nc', facts: { process: 'milling' } } },
            { machineName: 'Garage LongMill' },
          ),
        )}
      />,
    );

    expect(phraseOf('Started running')).toBe('Started running sign.nc on Garage LongMill');
  });

  it('should lead with the word simulated, so a narrow pane cuts the program instead', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(settled({ state: 'started' }, { machineName: 'Workshop X1C', simulated: true }))}
      />,
    );

    expect(screen.getByText('Started simulated print of')).toBeVisible();
  });

  it('should leave a bare machine id out of a declined job', () => {
    render(<ChatMessageToolRequestJob part={admittedForTest(settled({ state: 'denied' }, { approval: 'denied' }))} />);

    expect(phraseOf('Declined print of')).toBe('Declined print of pyramid.gcode.3mf');
    expect(screen.queryByText(/workshop-x1c/u)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('should put where a job waits on a line of its own', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(settled({ state: 'awaiting-approval' }, { machineName: 'Workshop X1C' }))}
      />,
    );

    expect(phraseOf('Requested print of')).toBe('Requested print of pyramid.gcode.3mf on Workshop X1C');
    expect(screen.getByText('Waiting for approval in the Print pane.')).toBeVisible();
  });

  it('should keep an unconfirmed start open on what to do next', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(settled({ state: 'unknown' }, { machineName: 'Workshop X1C' }))}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Print start not confirmed · pyramid.gcode.3mf on Workshop X1C' }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByText(
        "The machine hasn't confirmed the start. Check the machine; Tau updates this when the machine reports the run.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/try again/iu)).not.toBeInTheDocument();
  });

  it('should say the machine rejected the start, in words and never by code', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(
          settled(
            { state: 'rejected', failure: { code: 'MACHINE_BUSY', message: 'MACHINE_BUSY' } },
            { machineName: 'Workshop X1C' },
          ),
        )}
      />,
    );

    expect(
      screen.getByRole('button', {
        name: 'Couldn’t start the print of pyramid.gcode.3mf on Workshop X1C · machine rejected it',
      }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('[data-tone="error"]')).not.toBeNull();
    expect(screen.getByText('The machine is busy with another job.')).toBeVisible();
    expect(screen.queryByText(/MACHINE_BUSY/u)).not.toBeInTheDocument();
  });

  it('should say a failed job could not start, with its reason after the program', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(
          settled(
            { state: 'failed', failure: { code: 'X', message: 'The upload stopped halfway. Try a shorter cable.' } },
            { machineName: 'Workshop X1C' },
          ),
        )}
      />,
    );

    expect(
      screen.getByRole('button', {
        name: 'Couldn’t start the print of pyramid.gcode.3mf on Workshop X1C · The upload stopped halfway',
      }),
    ).toBeInTheDocument();
  });

  it('should show the checks that did not pass', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest(
          settled(
            {
              state: 'awaiting-start',
              checks: [
                { id: 'bed', label: 'Bed clear', state: 'passed' },
                {
                  id: 'door',
                  label: 'Door closed',
                  state: 'attention',
                  detail: 'The door is open',
                  remedy: 'a person: Close the door.',
                },
              ],
            },
            { machineName: 'Workshop X1C' },
          ),
        )}
      />,
    );

    expect(screen.getByText('Door closed')).toBeVisible();
    expect(screen.queryByText('Bed clear')).not.toBeInTheDocument();
    expect(screen.getByText('To fix: Close the door.')).toBeVisible();
    expect(screen.getByText('Press start at the machine to begin.')).toBeVisible();
  });

  it('should show the file being requested, with one ellipsis', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest({
          toolCallId: 'job-1',
          state: 'input-available',
          input: { machineId: machineIdSchema.parse('workshop-x1c'), targetFile: 'main.scad' },
        })}
      />,
    );

    expect(phraseOf('Requesting')).toBe('Requesting a job for main.scad…');
  });

  it('should name a finished program the agent sends as is', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest({
          toolCallId: 'job-1',
          state: 'input-available',
          input: { artifact: 'out/bracket.gcode' },
        })}
      />,
    );

    expect(phraseOf('Requesting')).toBe('Requesting a job for out/bracket.gcode…');
  });

  it('should hand a failure to the shared tool error with what it tried', () => {
    render(
      <ChatMessageToolRequestJob
        part={admittedForTest({
          toolCallId: 'job-1',
          state: 'output-error',
          input: { machineId: machineIdSchema.parse('workshop-x1c'), targetFile: 'main.scad' },
          errorText: 'No machine is bound to this workspace.',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'start a job for main.scad: No machine is bound to this workspace.',
    );
  });
});

describe('jobReason', () => {
  it.each([
    {
      scenario: "keep the provider's own sentence as it gave it",
      failure: { code: 'PROVIDER_REJECTED', message: 'The printer refused the command. Turn on Developer Mode.' },
      reason: 'The printer refused the command. Turn on Developer Mode.',
    },
    {
      scenario: 'put a known code in words',
      failure: { code: 'MACHINE_UNAVAILABLE', message: 'MACHINE_UNAVAILABLE' },
      reason: 'The machine isn’t reachable.',
    },
    {
      scenario: 'never show an unknown bare token',
      failure: { code: 'PROVIDER_REJECTED', message: 'provider-rejected' },
      reason: 'The machine gave no reason.',
    },
  ])('should $scenario', ({ failure, reason }) => {
    expect(jobReason({ state: 'rejected', failure })).toBe(reason);
  });
});
