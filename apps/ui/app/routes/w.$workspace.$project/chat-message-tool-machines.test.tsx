// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ChatMessageToolGetMachine,
  ChatMessageToolListMachines,
  ChatMessageToolMachineAction,
  ChatMessageToolStopMachine,
} from '#routes/w.$workspace.$project/chat-message-tool-machines.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, noun }: { readonly errorText: string; readonly noun: string }) => (
    <div role='alert'>
      {noun}: {errorText}
    </div>
  ),
}));

/** The header reads as one phrase; its verb and detail are separate spans. */
const phraseOf = (verb: string): string | undefined => screen.getByText(verb).parentElement?.textContent ?? undefined;

/** The machine host's own lines (`@taucad/agent-tools` `listMachinesText`). */
const listed = [
  '- workshop-x1c: Workshop X1C (Bambu Lab X1C), connected, active, run running 42%',
  '- garage-mill: Garage LongMill (Sienci LongMill MK2), disconnected, unknown',
  '- bench-sim: Bench (left) (Bambu Lab A1 mini) (simulated, no machine attached), connected, ready',
].join('\n');

/** The machine host's own description (`@taucad/agent-tools` `describeMachineText`), trimmed. */
const described = [
  'Workshop X1C (workshop-x1c): Bambu Lab X1C, firmware 01.08.00.00. connected, active. Observed 2026-12-08T10:00:00.000Z.',
  'Run run-1: pyramid.gcode.3mf running, 42%, Layer 50/125, about 1 h 5 min left.',
  'Components:',
  '- chamber-light (light, Chamber light): off',
  '- nozzle (heater, Nozzle): Nozzle 220 °C → 220 °C',
  'Alerts:',
  '- serious 0300-8000: The nozzle may be clogged.; blocks run; clears with a person: Clean the nozzle.',
  'Actions (machine_action componentId action parameters):',
  '- chamber-light switch.set {on: boolean}: Chamber light. You may use it now.',
  'Stop (stop_machine, always open to you): Leaves motion halts, heaters off, position kept.',
].join('\n');

afterEach(cleanup);

describe('ChatMessageToolListMachines', () => {
  it('should count the machines and list each with its model and state', () => {
    render(
      <ChatMessageToolListMachines
        part={admittedForTest({ toolCallId: 'list-1', state: 'output-available', input: {}, output: listed })}
      />,
    );

    const header = screen.getByRole('button', { name: 'Found 3 machines' });
    fireEvent.click(header);

    expect(screen.getByText('Workshop X1C').parentElement).toHaveTextContent(
      'Workshop X1C · Bambu Lab X1C · Running 42%',
    );
    expect(screen.getByText('Garage LongMill').parentElement).toHaveTextContent(
      'Garage LongMill · Sienci LongMill MK2 · Disconnected',
    );
    expect(screen.getByText('Bench (left)').parentElement).toHaveTextContent(
      'Bench (left) (simulated) · Bambu Lab A1 mini · Idle',
    );
  });

  it('should say no machine is bound, and where one is added', () => {
    render(
      <ChatMessageToolListMachines
        part={admittedForTest({
          toolCallId: 'list-1',
          state: 'output-available',
          input: {},
          output: 'No machine is bound on this computer; the person adds one in Settings › Machines.',
        })}
      />,
    );

    expect(screen.getByText('Found no machines')).toBeVisible();
    expect(screen.getByText('Add a machine in Settings › Machines.')).toBeVisible();
  });

  it('should keep a line it cannot read as text', () => {
    render(
      <ChatMessageToolListMachines
        part={admittedForTest({
          toolCallId: 'list-1',
          state: 'output-available',
          input: {},
          output: '- a machine in a shape from a newer host',
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Found 1 machine' }));

    expect(screen.getByText('a machine in a shape from a newer host')).toBeVisible();
  });

  it('should say it is finding machines while the call runs', () => {
    render(
      <ChatMessageToolListMachines
        part={admittedForTest({ toolCallId: 'list-1', state: 'input-streaming', input: {} })}
      />,
    );

    expect(screen.getByText('Finding machines')).toBeVisible();
  });

  it('should hand a failure to the shared tool error', () => {
    render(
      <ChatMessageToolListMachines
        part={admittedForTest({ toolCallId: 'list-1', state: 'output-error', input: {}, errorText: 'Offline.' })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('machine list: Offline.');
  });
});

describe('ChatMessageToolGetMachine', () => {
  it('should name the machine and what it is doing, and list its run, alerts and components when opened', () => {
    render(
      <ChatMessageToolGetMachine
        part={admittedForTest({ toolCallId: 'get-1', state: 'output-available', input: {}, output: described })}
      />,
    );

    expect(phraseOf('Read')).toBe('Read Workshop X1C · Running 42%');
    fireEvent.click(screen.getByRole('button', { name: 'Read Workshop X1C · Running 42%' }));

    expect(screen.getByText('pyramid.gcode.3mf running, 42%, Layer 50/125, about 1 h 5 min left')).toBeVisible();
    expect(screen.getByText('The nozzle may be clogged')).toBeVisible();
    expect(screen.getByText('Chamber light').parentElement).toHaveTextContent('Chamber light · off');
    /* The agent's action signatures and tool names are not the person's. */
    expect(screen.queryByText(/switch\.set|stop_machine/u)).not.toBeInTheDocument();
  });

  it('should say a simulator is simulated, and an idle machine idle', () => {
    render(
      <ChatMessageToolGetMachine
        part={admittedForTest({
          toolCallId: 'get-1',
          state: 'output-available',
          input: { machineId: 'bench-sim' },
          output:
            'Bench (bench-sim): Bambu Lab A1 mini (simulated, no machine attached), firmware 1.0. connected, ready. Observed now.',
        })}
      />,
    );

    expect(phraseOf('Read')).toBe('Read Bench (simulated) · Idle');
  });

  it('should fall back to the machine id for a description in another shape', () => {
    render(
      <ChatMessageToolGetMachine
        part={admittedForTest({
          toolCallId: 'get-1',
          state: 'output-available',
          input: { machineId: 'workshop-x1c' },
          output: 'Something new',
        })}
      />,
    );

    expect(phraseOf('Read')).toBe('Read workshop-x1c');
    /* A line the card cannot place is still the host's word to the person: it stays, as written. */
    fireEvent.click(screen.getByRole('button', { name: 'Read workshop-x1c' }));
    expect(screen.getByText('Something new')).toBeVisible();
  });

  it('should keep a check that has not passed, and read the run state after a program name that holds one', () => {
    render(
      <ChatMessageToolGetMachine
        part={admittedForTest({
          toolCallId: 'get-1',
          state: 'output-available',
          input: {},
          output: [
            'Workshop X1C (workshop-x1c): Bambu Lab X1C, firmware 01.08.00.00. connected, active. Observed 2026-12-08T10:00:00.000Z.',
            'Run run-1: part failed.gcode running, 42%, Layer 50/125.',
            'Checks:',
            '- Build plate clear: blocked; clears with a person: Remove the last print.',
            'Actions (machine_action componentId action parameters):',
            '- chamber-light switch.set {on: boolean}: Chamber light. You may use it now.',
            'Stop (stop_machine, always open to you): Leaves motion halts, heaters off, position kept.',
          ].join('\n'),
        })}
      />,
    );

    expect(phraseOf('Read')).toBe('Read Workshop X1C · Running 42%');
    fireEvent.click(screen.getByRole('button', { name: 'Read Workshop X1C · Running 42%' }));
    expect(screen.getByText('Build plate clear: blocked; clears with a person: Remove the last print.')).toBeVisible();
    expect(screen.queryByText(/switch\.set|stop_machine|Leaves motion/u)).not.toBeInTheDocument();
  });

  it('should say which machine it is reading while the call runs', () => {
    render(
      <ChatMessageToolGetMachine
        part={admittedForTest({ toolCallId: 'get-1', state: 'input-streaming', input: undefined })}
      />,
    );

    expect(phraseOf('Reading')).toBe('Reading the machine');
  });
});

describe('ChatMessageToolMachineAction', () => {
  it.each<Readonly<{ scenario: string; input: Record<string, unknown>; phrase: string; verb: string }>>([
    {
      scenario: 'a light turned on',
      input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
      verb: 'Turned on',
      phrase: 'Turned on Chamber light',
    },
    {
      scenario: 'a light turned off',
      input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: false } },
      verb: 'Turned off',
      phrase: 'Turned off Chamber light',
    },
    {
      scenario: 'a level set',
      input: { componentId: 'part-fan', action: 'level.set', parameters: { ratio: 0.5 } },
      verb: 'Set',
      phrase: 'Set Part fan to 50%',
    },
    {
      scenario: 'a paused run',
      input: { componentId: 'controller', action: 'run.pause' },
      verb: 'Paused',
      phrase: 'Paused the run',
    },
    {
      scenario: 'an action without words',
      input: { componentId: 'air-assist', action: 'vendor.purge-line', parameters: {} },
      verb: 'Ran',
      phrase: 'Ran vendor purge line on Air assist',
    },
  ])('should say $scenario in words', ({ input, verb, phrase }) => {
    render(
      <ChatMessageToolMachineAction
        part={admittedForTest({
          toolCallId: 'action-1',
          state: 'output-available',
          input: { componentId: '', action: '', ...input },
          output: { status: 'done', message: 'Workshop X1C shows it done.' },
        })}
      />,
    );

    expect(phraseOf(verb)).toBe(phrase);
    /* Done is done: the host's receipt sentence is not repeated. */
    expect(screen.queryByText('Workshop X1C shows it done.')).not.toBeInTheDocument();
  });

  it.each([
    {
      scenario: 'a machine that reports nothing',
      message: 'Sent Chamber light; this machine does not report whether it happened.',
    },
    { scenario: 'a machine that only took the request', message: 'Workshop X1C took Chamber light.' },
  ])('should not claim the action happened for $scenario', ({ message }) => {
    render(
      <ChatMessageToolMachineAction
        part={admittedForTest({
          toolCallId: 'action-1',
          state: 'output-available',
          input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
          output: { status: 'done', message },
        })}
      />,
    );

    expect(screen.queryByText('Turned on')).not.toBeInTheDocument();
    expect(phraseOf('Sent')).toMatch(/^Sent · /u);
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('should keep the machine refusal open without the agent tool references', () => {
    render(
      <ChatMessageToolMachineAction
        part={admittedForTest({
          toolCallId: 'action-1',
          state: 'output-available',
          input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
          output: {
            status: 'refused',
            code: 'MACHINE_ACTION_UNAVAILABLE',
            message: 'Nothing was sent: the door is open. It clears with Home (machine_action motion motion.home).',
          },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Not sent · Turn on Chamber light' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('Nothing was sent: the door is open. It clears with Home.')).toBeVisible();
  });

  it('should show the action being taken from partial input while it streams', () => {
    render(
      <ChatMessageToolMachineAction
        part={admittedForTest({
          toolCallId: 'action-1',
          state: 'input-streaming',
          input: { componentId: 'chamber-light' },
        })}
      />,
    );

    expect(phraseOf('Running')).toBe('Running an action on Chamber light');
  });

  it('should hand a failure to the shared tool error', () => {
    render(
      <ChatMessageToolMachineAction
        part={admittedForTest({
          toolCallId: 'action-1',
          state: 'output-error',
          input: { componentId: 'chamber-light', action: 'switch.set' },
          errorText: 'No machine is bound.',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('machine action: No machine is bound.');
  });
});

describe('ChatMessageToolStopMachine', () => {
  it('should say the machine stopped and keep what it leaves behind one click away', () => {
    render(
      <ChatMessageToolStopMachine
        part={admittedForTest({
          toolCallId: 'stop-1',
          state: 'output-available',
          input: {},
          output: {
            status: 'done',
            operationId: 'stop-1',
            message:
              'Workshop X1C took the stop. Leaves motion halts, heaters off, position kept; to recover: Home (machine_action motion motion.home).',
          },
        })}
      />,
    );

    const header = screen.getByRole('button', { name: 'Stopped Workshop X1C' });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(header);
    expect(screen.getByText('Leaves motion halts, heaters off, position kept; to recover: Home.')).toBeVisible();
  });

  it('should open a refused stop on what to do now', () => {
    render(
      <ChatMessageToolStopMachine
        part={admittedForTest({
          toolCallId: 'stop-1',
          state: 'output-available',
          input: { machineId: 'workshop-x1c' },
          output: {
            status: 'rejected',
            code: 'MACHINE_OFFLINE',
            message: 'Workshop X1C refused the stop: offline. Tell the person to stop it at the machine now.',
          },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Stop refused · Workshop X1C' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('should say it is stopping while the call runs', () => {
    render(
      <ChatMessageToolStopMachine
        part={admittedForTest({ toolCallId: 'stop-1', state: 'input-available', input: { machineId: 'workshop-x1c' } })}
      />,
    );

    expect(phraseOf('Stopping')).toBe('Stopping workshop-x1c');
  });
});
