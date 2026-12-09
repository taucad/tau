/**
 * Tau's Windows sandbox as the isolated renderer sees it (Windows sandbox target state, W3; D3, I2, Q4): the one
 * main-process action that may raise a Windows elevation prompt, "Set up Tau's sandbox", and the words a surface that
 * needs the sandbox shows in place while it cannot run.
 *
 * The installer provisions the sandbox. The app never starts setup on its own: the action runs only on the person's
 * click, one at a time, and a cancelled or failed prompt leaves the surface on the same message with nothing raised
 * again until the next click.
 *
 * @module
 */

/**
 * The sandbox states (charter D9) the elevated setup repairs, so the only states a surface offers Set up in. Every other
 * state but `ready` needs an app update (`app-outdated`) or cannot be helped (`unsupported`).
 *
 * @public
 */
export const windowsSandboxSetupStates = [
  'not-provisioned',
  'component-outdated',
  'volume-not-granted',
  'needs-repair',
] as const;

/** @public */
export type WindowsSandboxSetupState = (typeof windowsSandboxSetupStates)[number];

/** The action's name, as an accessible label and in diagnostics. @public */
export const windowsSandboxActionName = "Set up Tau's sandbox";

/**
 * What a surface that needs the sandbox says while it is `not-provisioned` (charter, No administrator available). The
 * text is fixed by the charter: it names who can act and what they do, for a person who may not be an administrator.
 *
 * @public
 */
export const windowsSandboxAdministratorMessage =
  "This needs Tau's sandbox, which an administrator must install on this PC. Ask an administrator to choose Set up and approve the Windows prompt.";

/** What a surface says in the other states setup repairs: the sandbox is there, but must be set up again. */
const repairMessages: Readonly<Record<Exclude<WindowsSandboxSetupState, 'not-provisioned'>, string>> = {
  'component-outdated':
    "Tau's sandbox on this PC is older than this version of Tau needs. Choose Set up and approve the Windows prompt; it needs an administrator's approval.",
  'volume-not-granted':
    "Tau's sandbox must be set up again for a drive on this PC. Choose Set up and approve the Windows prompt; it needs an administrator's approval.",
  'needs-repair':
    "Tau's sandbox on this PC needs repair. Choose Set up and approve the Windows prompt; it needs an administrator's approval.",
};

/**
 * The in-place message for a state setup repairs.
 *
 * @public
 * @param state - The sandbox state.
 * @returns The administrator message for `not-provisioned`, else the state's repair message.
 */
export const windowsSandboxMessage = (state: WindowsSandboxSetupState): string =>
  state === 'not-provisioned' ? windowsSandboxAdministratorMessage : repairMessages[state];

const statePattern = /\((not-provisioned|component-outdated|volume-not-granted|needs-repair): /u;

/**
 * The setup-repairable state a native refusal names. A native launch refused by the sandbox carries its typed state
 * as `(<state>: <reason>)` (`libs/sandbox/src/native-sandbox-windows.ts`), and that text is all that reaches a model's
 * issues.
 *
 * @public
 * @param text - A refusal or issue message.
 * @returns The state, or `undefined` when the text names none setup repairs.
 */
export const windowsSandboxSetupStateOf = (text: string): WindowsSandboxSetupState | undefined => {
  const state = statePattern.exec(text)?.[1];
  return windowsSandboxSetupStates.find((candidate) => candidate === state);
};

/**
 * What one click of the action came to. `set-up`: the sandbox reads `ready`. `not-set-up`: nothing changed for the
 * surface, which shows its message again: the prompt was cancelled or declined (`cancelled`), setup or its check failed
 * (`failed`), or the state is not one setup repairs, so no prompt was raised (`not-offered`).
 *
 * @public
 */
export type WindowsSandboxSetUpOutcome =
  | Readonly<{ status: 'set-up' }>
  | Readonly<{ status: 'not-set-up'; reason: 'cancelled' | 'failed' | 'not-offered'; message: string }>;

/** Fixed IPC route; the renderer names no path, account or argument. @public */
export const desktopSandboxChannels = {
  setUp: 'tau:windows-sandbox:set-up',
} as const;

/** Narrow capability exposed by Electron's preload on Windows. @public */
export type DesktopSandboxBridge = {
  /**
   * Run "Set up Tau's sandbox": on the person's click only. Concurrent calls share one setup and one prompt.
   */
  setUp(): Promise<WindowsSandboxSetUpOutcome>;
};
