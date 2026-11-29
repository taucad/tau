/**
 * What each first-party tool call touches, and whether it may start while its response is still arriving.
 *
 * The agent session gives a response's calls the results they would have if run one at a time in the order written,
 * and overlaps two calls exactly when their claims do not conflict (`@taucad/agent-host`, `HostToolDefinition`).
 * This module is the one place those claims are stated, so two tools that touch the same thing cannot disagree
 * about its key.
 *
 * Key rules (Tau Brain `research/chat-parallel-tool-calls-blueprint.md`, "Claim keys"):
 *
 * - Files share one namespace. A file's key is `fs:` plus its folded path, and the project is every key under
 *   `fs:`. State that is not a project file takes a key outside that prefix (`todos`, `ask`, `workbench`,
 *   `machine:<id>`, `kernel-store`): a subtree is matched by prefix, so a project claim with an empty prefix would
 *   silently cover those too.
 * - Paths are canonical and folded (`foldedPathKey`), so two spellings of one file take one claim.
 * - Fail closed. An input whose path does not resolve claims everything, as a tool that declares nothing does.
 *   The call then runs alone at its place and fails in its handler exactly as before.
 * - A delete claims its path and everything below it, because the target may be a directory.
 *
 * A tool's declaration is required by type in each first-party registry, so a tool cannot be added without the
 * decision, and `tool-registry.test.ts` fails if a listed tool is left undeclared.
 *
 * @module
 */

import { undeclaredToolClaims } from '@taucad/agent-host';
import type { HostToolClaim, HostToolDefinition, JsonObject, JsonValue } from '@taucad/agent-host';
import { foldedPathKey } from '@taucad/utils/path';

import type { EntryAdoptionLatch } from '#runtime/entry-adoption.js';

/** What a first-party tool must declare to be listed. @internal */
export type ToolSchedule = {
  /** What one call touches, from its validated input. */
  readonly claims: NonNullable<HostToolDefinition['claims']>;
  /** Whether a call may start while the response that holds it is still arriving. */
  readonly startsEarly: boolean;
};

const filePrefix = 'fs:';

/** Every project file, exclusively: a call that can write anywhere in the project. @internal */
export const projectClaim: HostToolClaim = { key: filePrefix, descendantPrefix: filePrefix };

/** Every project file, shared: a call whose answer can depend on any of them. @internal */
export const sharedProjectClaim: HostToolClaim = { ...projectClaim, shared: true };

/** The saved workbench views `arrange_workbench` writes and `screenshot` can read. @internal */
export const workbenchClaimKey = 'workbench';

/**
 * The claim key of one project file.
 *
 * @param path - The file's path, relative to the project root.
 * @returns Its key in the `fs:` namespace.
 * @throws When the path does not resolve inside the project.
 * @internal
 */
export const fileClaimKey = (path: string): string => `${filePrefix}${foldedPathKey(path)}`;

const isJsonObject = (value: JsonValue): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stringField = (input: JsonValue, field: string): string | undefined => {
  if (!isJsonObject(input)) {
    throw new TypeError('A tool input is an object.');
  }
  const value = input[field];
  if (value !== undefined && typeof value !== 'string') {
    throw new TypeError(`${field} is a string.`);
  }
  return value;
};

const requiredPath = (input: JsonValue, field: string): string => {
  const value = stringField(input, field);
  if (value === undefined) {
    throw new TypeError(`${field} is required.`);
  }
  return value;
};

/**
 * Fail closed: a claim function that throws on an input claims everything, so the call runs alone.
 *
 * @param claims - The claims of a well-formed input.
 * @returns The same claims, or every key when they cannot be worked out.
 */
const failClosed =
  (claims: (input: JsonValue) => readonly HostToolClaim[]): ToolSchedule['claims'] =>
  (input) => {
    try {
      return claims(input);
    } catch {
      return undeclaredToolClaims;
    }
  };

const early = (claims: (input: JsonValue) => readonly HostToolClaim[]): ToolSchedule => ({
  claims: failClosed(claims),
  startsEarly: true,
});

/* A tool that puts something in front of the person, or acts outside the project or across many files, must not
 * have run when its response is then stopped or fails mid-stream: it starts when the response has ended. */
const afterResponse = (claims: (input: JsonValue) => readonly HostToolClaim[]): ToolSchedule => ({
  claims: failClosed(claims),
  startsEarly: false,
});

/** The schedules the first-party registries build their tools' declarations from. @internal */
export const toolSchedules = {
  /** Reads one file. */
  readsFile: early((input) => [{ key: fileClaimKey(requiredPath(input, 'targetFile')), shared: true }]),
  /** Writes one file. */
  writesFile: early((input) => [{ key: fileClaimKey(requiredPath(input, 'targetFile')) }]),
  /** Removes one file or directory: its path and everything below it. */
  deletesPath: early((input) => {
    const key = fileClaimKey(requiredPath(input, 'targetFile'));
    return [key === filePrefix ? projectClaim : { key, descendantPrefix: `${key}/` }];
  }),
  /** An answer that can depend on any project file: a search, a listing, the history, a skill, a parameter read. */
  readsProject: early(() => [sharedProjectClaim]),
  /**
   * A verdict: `evaluate_model` and `test_model` read the project and overlap each other, captures and reads.
   *
   * Operator decision Q4 of the parallel tool calls blueprint, working answer A: shared, not exclusive. To flip to
   * the exclusive interim (B), return `[projectClaim]` here. The entry-less project's extra claim on `tau.json` is
   * added by {@link withEntryAdoptionClaims}, not here.
   */
  verdict: early(() => [sharedProjectClaim]),
  /** A capture reads the project and, when it names one, the saved workbench view `arrange_workbench` wrote. */
  capture: early((input) =>
    stringField(input, 'workbenchView') === undefined
      ? [sharedProjectClaim]
      : [sharedProjectClaim, { key: workbenchClaimKey, shared: true }],
  ),
  /** Writes the saved workbench views, from the project's files as they stand. */
  arrangesWorkbench: early(() => [{ key: workbenchClaimKey }, sharedProjectClaim]),
  /** Replaces the chat's whole to-do list. One run serves one chat, so the key needs no chat id. */
  writesTodos: early(() => [{ key: 'todos' }]),
  /** Touches nothing another call of the response can observe: a web search, a machine's status. */
  nothing: early(() => []),
  /** Can write anywhere in the project, or outside it. */
  writesProject: afterResponse(() => [projectClaim]),
  /** Waits on the person; one question card at a time. */
  asksPerson: afterResponse(() => [{ key: 'ask' }]),
} as const satisfies Record<string, ToolSchedule>;

/**
 * The claim on one machine, or on every machine when the call names none (it then means the only one bound).
 *
 * @param input - The call's input.
 * @returns The exclusive machine claim.
 * @internal
 */
export const machineClaim = (input: JsonValue): HostToolClaim => {
  const machineId = stringField(input, 'machineId');
  return machineId === undefined ? { key: 'machine:', descendantPrefix: 'machine:' } : { key: `machine:${machineId}` };
};

/**
 * A job tool slices a `targetFile` through the export route, which writes its artifact as `export_model` does, or
 * reads a finished artifact.
 *
 * @param input - The call's input.
 * @returns The project claim the slice needs.
 * @internal
 */
export const jobProjectClaim = (input: JsonValue): HostToolClaim =>
  stringField(input, 'targetFile') === undefined ? sharedProjectClaim : projectClaim;

/**
 * Build a schedule that starts early from claims that may throw on a malformed input.
 *
 * @param claims - The claims of a well-formed input.
 * @returns The fail-closed schedule.
 * @internal
 */
export const earlySchedule = early;

/**
 * Build a schedule that starts only when the response has ended.
 *
 * @param claims - The claims of a well-formed input.
 * @returns The fail-closed schedule.
 * @internal
 */
export const afterResponseSchedule = afterResponse;

const manifestClaimKey = fileClaimKey('tau.json');

const coversKey = (claim: HostToolClaim, key: string): boolean =>
  claim.key === key || (claim.descendantPrefix !== undefined && key.startsWith(claim.descendantPrefix));

/**
 * Whether a call with these claims can make a settled project entry-less again: it may rewrite `tau.json`, or
 * remove the entry file.
 *
 * Only a subtree claim counts against the entry file. An exact exclusive claim on it is an edit or an overwrite,
 * and the file is still there afterwards, so the common "edit the entry, then build and capture it" response keeps
 * its overlap. The blueprint's wording is wider (any exclusive claim that covers the entry path); to follow it to
 * the letter, drop the `descendantPrefix` condition below.
 *
 * @param claims - The call's claims.
 * @param entryPath - The entry the latch knows, if any.
 * @returns Whether the latch must be unsettled.
 */
const unsettlesEntryAdoption = (claims: readonly HostToolClaim[], entryPath: string | undefined): boolean => {
  let entryKey: string | undefined;
  try {
    entryKey = entryPath === undefined ? undefined : fileClaimKey(entryPath);
  } catch {
    return true;
  }
  return claims.some(
    (claim) =>
      claim.shared !== true &&
      (coversKey(claim, manifestClaimKey) ||
        (entryKey !== undefined && claim.descendantPrefix !== undefined && coversKey(claim, entryKey))),
  );
};

/**
 * Order verdicts on a project that may be entry-less (parallel tool calls blueprint, WP-4).
 *
 * The first verdict to succeed on such a project writes its file into `tau.json` as the main entry. While that can
 * still happen, a verdict also claims `tau.json` exclusively. The first verdict written is then the one that
 * adopts, whichever finishes first, and a read of `tau.json` written after it sees the adopted entry. Once the
 * latch is settled a verdict keeps only its shared claim and overlaps other verdicts, captures and reads again.
 *
 * Claims are worked out once per call, in call order, so this is where the latch is read and where a call that
 * can take the entry away unsettles it. {@link entryAdoptionUnsettledBy} unsettles it a second time when such a
 * call has finished, because a verdict written before it may have settled the latch in between.
 *
 * @param latch - The host's latch, shared with its adoption wrapper.
 * @param claims - The tool's own claims.
 * @param verdict - Whether the tool is one whose success can adopt.
 * @returns The tool's claims on this project.
 * @internal
 */
export const withEntryAdoptionClaims =
  (latch: EntryAdoptionLatch, claims: ToolSchedule['claims'], verdict: boolean): ToolSchedule['claims'] =>
  (input) => {
    const own = claims(input);
    if (unsettlesEntryAdoption(own, latch.entryPath())) {
      latch.unsettle();
    }
    return verdict && latch.mayAdopt() ? [...own, { key: manifestClaimKey }] : own;
  };

/**
 * Unsettle the latch when a finished call could have taken the entry away.
 *
 * @param latch - The host's latch.
 * @param claims - The claims the finished call held.
 * @internal
 */
export const entryAdoptionUnsettledBy = (latch: EntryAdoptionLatch, claims: readonly HostToolClaim[]): void => {
  if (unsettlesEntryAdoption(claims, latch.entryPath())) {
    latch.unsettle();
  }
};
