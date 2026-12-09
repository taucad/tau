/**
 * The machine host's remedies, said to a person. The host writes what clears a check or an alert for the agent
 * (`@taucad/agent-tools` `remedyText`): "a person: Remove the last print.", "Stop the machine (stop_machine): Leaves …"
 * or "Home all axes (machine_action motion motion.home)". The machine cards read those three forms back into one line
 * a person acts on, and keep any other form as written, without the agent's tool references.
 *
 * @module
 */

/** Parenthesized tool references, such as "(machine_action motion motion.home)", are for the agent. */
const toolReference = /\s*\((?:machine_action|stop_machine|get_machine|request_job|check_job)\b[^)]*\)/gu;

/**
 * Host text without the agent's tool references: "It clears with Home (machine_action motion motion.home)." reads
 * "It clears with Home.".
 *
 * @param text - Text the machine host wrote for the agent.
 * @returns The text a person reads.
 */
export const forPerson = (text: string): string => text.replaceAll(toolReference, '').trim();

/** What clears a check, for a person: the line to act on and, for a stop, what stopping leaves the machine doing. */
export type MachineRemedy = Readonly<{
  /** "To fix: Remove the last print." */
  instruction: string;
  /** What the remedy costs, said after it: "Leaves motion halts, heaters off, position kept." */
  consequence?: string;
}>;

const personRemedy = /^a person: (?<instruction>.+)$/su;
const stopRemedy = /^Stop the machine \(stop_machine\)(?:: (?<consequence>.+))?$/su;
const actionRemedy = /^(?<label>.+?) \(machine_action [^)]*\)$/su;

/**
 * A host remedy as the line a person reads under a check.
 *
 * @param remedy - The host's remedy text, in one of the three forms `remedyText` writes, or any other.
 * @returns "To fix: Remove the last print." (person), "To fix: stop the machine first." with what stopping leaves
 *   (stop), "To fix: run “Home all axes” first." (action); any other text as written, without tool references.
 *
 * @example <caption>A check a person clears</caption>
 * ```ts
 * remedyForPerson('a person: Remove the last print.'); // { instruction: 'To fix: Remove the last print.' }
 * ```
 */
export const remedyForPerson = (remedy: string): MachineRemedy => {
  const text = remedy.trim();
  const person = personRemedy.exec(text)?.groups?.['instruction'];
  if (person !== undefined) {
    return { instruction: `To fix: ${forPerson(person)}` };
  }
  const stop = stopRemedy.exec(text);
  if (stop !== null) {
    const consequence = stop.groups?.['consequence'];
    return {
      instruction: 'To fix: stop the machine first.',
      ...(consequence === undefined || forPerson(consequence) === '' ? {} : { consequence: forPerson(consequence) }),
    };
  }
  const action = actionRemedy.exec(text)?.groups?.['label'];
  if (action !== undefined) {
    return { instruction: `To fix: run “${action}” first.` };
  }
  return { instruction: `To fix: ${forPerson(text)}` };
};
