import { describe, expect, it } from 'vitest';
import { forPerson, remedyForPerson } from '#routes/w.$workspace.$project/machine-remedy.js';

describe('remedyForPerson', () => {
  it('should give a person’s instruction as written', () => {
    expect(remedyForPerson('a person: Remove the last print.')).toEqual({
      instruction: 'To fix: Remove the last print.',
    });
  });

  it('should ask for a stop first, then say what stopping leaves', () => {
    expect(
      remedyForPerson(
        'Stop the machine (stop_machine): Leaves motion halts, heaters off, position kept; to recover: Home (machine_action motion motion.home).',
      ),
    ).toEqual({
      instruction: 'To fix: stop the machine first.',
      consequence: 'Leaves motion halts, heaters off, position kept; to recover: Home.',
    });
  });

  it('should ask for a stop first when the host names no consequence', () => {
    expect(remedyForPerson('Stop the machine (stop_machine)')).toEqual({
      instruction: 'To fix: stop the machine first.',
    });
  });

  it('should name an action by its label, without the tool reference', () => {
    expect(remedyForPerson('Home all axes (machine_action motion motion.home)')).toEqual({
      instruction: 'To fix: run “Home all axes” first.',
    });
  });

  it('should show a form it does not know as written, without the tool id in parentheses', () => {
    expect(remedyForPerson('Open the door, then press Resume (get_machine workshop-x1c)')).toEqual({
      instruction: 'To fix: Open the door, then press Resume',
    });
  });
});

describe('forPerson', () => {
  it('should drop every agent tool reference', () => {
    expect(forPerson('It clears with Home (machine_action motion motion.home), then Stop (stop_machine).')).toBe(
      'It clears with Home, then Stop.',
    );
  });
});
