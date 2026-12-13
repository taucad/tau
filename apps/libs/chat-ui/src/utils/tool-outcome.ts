/**
 * Whether a settled tool step failed: the one predicate the activity lines count and the tool cards tone by.
 *
 * A step is counted in "· N failed" exactly when its row draws the error tone (closeout blueprint R4), so the card and
 * the counter read the same facts here instead of each keeping its own test.
 */

import type { MyMessagePart } from '@taucad/chat';
import { parseToolErrorEnvelope } from '@taucad/chat/utils';
import { summarizeTestModelOutput } from '@taucad/chat/schemas/tools/test-model-summary';
import type { TestModelOutput } from '@taucad/chat/schemas/tools/test-model';
import { isRecord } from '@taucad/utils/schema';

/** The gateway's marker on a page that could not be read. */
export const browseFailurePrefix = '[Extraction failed]';

const tauFacts = (part: MyMessagePart): Record<string, unknown> | undefined =>
  part.type === 'dynamic-tool' && isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;

/**
 * The ACP tool kind a dynamic tool part carries.
 *
 * @param part - Any assistant message part.
 * @returns The kind (`execute`, `read`, …), or `undefined` when the part names none.
 */
export const externalToolKind = (part: MyMessagePart): string | undefined => {
  const kind = tauFacts(part)?.['kind'];
  return typeof kind === 'string' ? kind : undefined;
};

/** A Tau tool's own name: `read_file` for `tool-read_file`, or a Tau MCP call's native name. */
const tauToolName = (part: MyMessagePart): string | undefined => {
  if (part.type.startsWith('tool-')) {
    return part.type.slice('tool-'.length);
  }
  const tau = tauFacts(part);
  const nativeName = tau?.['nativeName'];
  return tau?.['presentation'] === 'tau-mcp' && typeof nativeName === 'string' ? nativeName : undefined;
};

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/**
 * Whether an `output-error` text is a failure, rather than a step the person stopped or that was cancelled or
 * interrupted with the turn.
 *
 * @param errorText - The part's error text.
 * @returns True unless the text is a `USER_INTERRUPTED` error or a `cancelled` or `interrupted` result.
 */
export const isFailedErrorText = (errorText: unknown): boolean => {
  if (typeof errorText !== 'string') {
    return true;
  }
  if (parseToolErrorEnvelope(errorText)?.errorCode === 'USER_INTERRUPTED') {
    return false;
  }
  const parsed = parsedJson(errorText);
  return !(isRecord(parsed) && (parsed['status'] === 'cancelled' || parsed['status'] === 'interrupted'));
};

/**
 * Whether a `test_model` run had requirements that failed (blueprint R5). Undecided, timed-out and skipped
 * requirements are not failures.
 *
 * @param output - The run's output.
 * @returns True when at least one requirement failed.
 */
export const isFailedTestRun = (output: unknown): boolean => {
  if (!isRecord(output) || !Array.isArray(output['failures'])) {
    return false;
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- shape checked above; the summary reads it defensively
    return summarizeTestModelOutput(output as TestModelOutput).counts.failed > 0;
  } catch {
    return false;
  }
};

/** A `web_browser` output's pages, or `undefined` when the output is not a page list. */
const browsedPages = (output: unknown): ReadonlyArray<{ readonly content: string }> | undefined => {
  if (!Array.isArray(output)) {
    return undefined;
  }
  const pages = output.filter(
    (page: unknown): page is { content: string } => isRecord(page) && typeof page['content'] === 'string',
  );
  return pages.length === output.length ? pages : undefined;
};

const isUnreadPage = (page: { readonly content: string }): boolean => page.content.startsWith(browseFailurePrefix);

/**
 * Whether a `web_browser` call read no page: every page it returned failed (blueprint R6).
 *
 * @param output - The call's output.
 * @returns True when the call returned pages and none could be read.
 */
export const isUnreadBrowse = (output: unknown): boolean => {
  const pages = browsedPages(output);
  return pages !== undefined && pages.length > 0 && pages.every((page) => isUnreadPage(page));
};

/**
 * Whether a `web_browser` call read some of its pages but not all: a warning, not a failure (blueprint R6).
 *
 * @param output - The call's output.
 * @returns True when at least one page was read and at least one failed.
 */
export const isPartlyReadBrowse = (output: unknown): boolean => {
  const pages = browsedPages(output);
  return pages?.some((page) => isUnreadPage(page)) === true && pages.some((page) => !isUnreadPage(page));
};

/**
 * Issues the resolver reports beside a lock it still wrote: `@taucad/bundler-core`'s `packageWarningCodes`, repeated
 * here because chat-ui does not depend on the bundler.
 */
const warningIssueCodes: ReadonlySet<unknown> = new Set(['install-script-skipped', 'peer-override']);

/**
 * Whether an `install_packages` call was refused: a blocking issue left `package.json` as it was (an add or remove), or
 * left no package locked (an install or upgrade). A dependency added again at its current range also leaves
 * `package.json` as it was, so only a blocking issue refuses.
 *
 * @param input - What the call asked.
 * @param output - What the install reports.
 * @returns True for a refused call.
 */
export const isRefusedInstall = (input: unknown, output: unknown): boolean => {
  if (!isRecord(output) || !Array.isArray(output['issues'])) {
    return false;
  }
  const isBlocking = output['issues'].some(
    (issue: unknown) => isRecord(issue) && !warningIssueCodes.has(issue['code']),
  );
  if (!isBlocking) {
    return false;
  }
  const add = isRecord(input) && isRecord(input['add']) ? Object.keys(input['add']) : [];
  const remove =
    isRecord(input) && Array.isArray(input['remove']) ? input['remove'].filter((name) => name !== undefined) : [];
  if (add.length + remove.length > 0) {
    return output['manifestChanged'] !== true;
  }
  return !Array.isArray(output['packages']) || output['packages'].length === 0;
};

/** Shell endings that are the command failing, not the person stopping it. */
const failedShellStatuses: ReadonlySet<unknown> = new Set(['timed-out', 'signalled', 'not-started']);

/** Whether a command's result, as the shell or an external agent reported it, says it failed. */
const isFailedCommandResult = (output: unknown): boolean => {
  if (!isRecord(output)) {
    return false;
  }
  if (typeof output['exit_code'] === 'number') {
    return output['exit_code'] !== 0;
  }
  if (output['status'] === 'completed') {
    return typeof output['exitCode'] === 'number' && output['exitCode'] !== 0;
  }
  return failedShellStatuses.has(output['status']);
};

const statusOf = (value: unknown): unknown => (isRecord(value) ? value['status'] : undefined);

/** Whether a `get_parameters` read could not resolve the file's parameters and said why with an error. */
const isUnresolvedParameterRead = (output: unknown): boolean =>
  isRecord(output) &&
  output['status'] === 'unresolved' &&
  Array.isArray(output['diagnostics']) &&
  output['diagnostics'].some((diagnostic: unknown) => isRecord(diagnostic) && diagnostic['severity'] === 'error');

/** Each Tau tool whose settled output can be a failure, and the test its card draws the error tone by. */
const failedOutputs: Readonly<Record<string, (output: unknown, input: unknown) => boolean>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  evaluate_model: (output) => statusOf(output) === 'error',
  // Durable pre-migration turns keep their reading.
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  get_kernel_result: (output) => statusOf(output) === 'error',
  shell: (output) => isFailedCommandResult(output),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  test_model: (output) => isFailedTestRun(output),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  web_browser: (output) => isUnreadBrowse(output),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  install_packages: (output, input) => isRefusedInstall(input, output),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  apply_parameter_operation: (output) => {
    const status = isRecord(output) ? statusOf(output['outcome']) : undefined;
    return status === 'rejected' || status === 'known-not-applied-failure';
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  get_parameters: (output) => isUnresolvedParameterRead(output),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  request_job: (output) => {
    const state = isRecord(output) && isRecord(output['job']) ? output['job']['state'] : undefined;
    return state === 'rejected' || state === 'failed';
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  check_job: (output) => statusOf(output) === 'refused',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  machine_action: (output) => statusOf(output) === 'rejected',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- tool name
  stop_machine: (output) => statusOf(output) === 'rejected',
};

/**
 * Whether a step failed: it settled as an error the person did not cause, or its output is one its row draws in the
 * error tone. A step still running, awaiting approval, denied or stopped did not fail.
 *
 * Read by the activity lines' "· N failed" count and by the tool cards' tone, so the two always agree (blueprint R4).
 *
 * @param part - Any assistant message part.
 * @returns True for a failed step.
 */
export const failedOutcomeOf = (part: MyMessagePart): boolean => {
  const state: unknown = Reflect.get(part, 'state');
  if (state === 'output-error') {
    return isFailedErrorText(Reflect.get(part, 'errorText'));
  }
  if (state !== 'output-available' || Reflect.get(part, 'preliminary') === true) {
    return false;
  }
  const output: unknown = Reflect.get(part, 'output');
  /* An MCP server reports its own failure inside a result: `isError`, or codex-acp's `error` beside it. */
  const result = isRecord(output) && isRecord(output['result']) ? output['result'] : output;
  if (
    part.type === 'dynamic-tool' &&
    ((isRecord(result) && result['isError'] === true) || (isRecord(output) && typeof output['error'] === 'string'))
  ) {
    return true;
  }
  const name = tauToolName(part);
  const failedOutput = name === undefined ? undefined : failedOutputs[name];
  if (failedOutput !== undefined) {
    return failedOutput(output, Reflect.get(part, 'input'));
  }
  return part.type === 'dynamic-tool' && externalToolKind(part) === 'execute' && isFailedCommandResult(output);
};
