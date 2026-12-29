import { createParameterDocument, titleOf } from '@taucad/params/document';
import type { Amount, Problem, Reading } from '@taucad/params/document';
import { isRule, isTerm } from '@taucad/params/facts';
import type { Term } from '@taucad/params/facts';
import { noUnit, unitOf } from '@taucad/params/units';
import type { ParameterDeclaration } from '@taucad/parameters';
import { createKernelSuccess, declareAuthoredParameters } from '@taucad/runtime/kernel';
import type { KernelSuccessResult } from '@taucad/runtime/kernel';
import { z } from 'zod';

const termSchema = z.custom<Term>((value) => isTerm(value));
const lineSchema = z.number().int().positive();
/** An open end of a range has no number in JSON. */
const endSchema = z.number().nullable();

const amountShape = {
  value: z.unknown().optional(),
  /** A unit's name; `one_of(6, [4, 6], "mm")` takes any word. */
  unit: z.string().optional(),
  range: z.tuple([endSchema, endSchema]).optional(),
  step: z.number().nullish(),
  changes: z.string().nullish(),
  choices: z.array(z.object({ value: z.unknown(), label: z.string().nullish() })).optional(),
};

const problemSchema = z.object({
  code: z.string(),
  line: lineSchema,
  message: z.string(),
  /** A word that is no unit, and the number beside it. The sentence about it is written here, as for every language. */
  word: z.string().optional(),
  given: z.unknown().optional(),
});

/**
 * What `tau_kernel.authoring` found in a model that uses `taucad.params` or has `facts`.
 * @public
 */
export const pythonParameterReadingSchema = z.object({
  parameters: z.array(
    z.object({
      ...amountShape,
      path: z.array(z.string()).min(1),
      line: lineSchema,
      isWhole: z.boolean().optional(),
      description: z.string().optional(),
      group: z.string().optional(),
    }),
  ),
  facts: z.array(z.object({ name: z.string(), line: lineSchema, term: termSchema })),
  targets: z.array(
    z.object({
      name: z.string(),
      line: lineSchema,
      description: z.string(),
      free: z.string().nullable(),
      measured: termSchema,
      wanted: z.object(amountShape),
    }),
  ),
  problems: z.array(problemSchema),
  notes: z.array(problemSchema),
});

/**
 * One model's reading, as the worker writes it.
 * @public
 */
export type PythonParameterReading = z.infer<typeof pythonParameterReadingSchema>;

const amountOf = ({
  range,
  step,
  changes,
  choices,
  unit: word,
  value,
}: PythonParameterReading['targets'][number]['wanted']): Amount => {
  const unit = word === undefined ? undefined : unitOf(word);
  return {
    value,
    ...(unit && { unit }),
    ...(range && { range: [range[0] ?? Number.NEGATIVE_INFINITY, range[1] ?? Number.POSITIVE_INFINITY] }),
    ...(typeof step === 'number' && { step }),
    ...(typeof changes === 'string' && { changes }),
    ...(choices && {
      choices: choices.map((choice) => ({ value: choice.value, ...(choice.label && { label: choice.label }) })),
    }),
  };
};

const problemOf = ({ code, line, message, word, given }: PythonParameterReading['problems'][number]): Problem => ({
  code,
  line,
  message: word === undefined ? message : noUnit(word, given, (value, unit) => `${unit}(${value})`),
});

/**
 * A Python model's reading as every language's builder takes it.
 * @param found - What the worker found.
 * @returns The reading for `createParameterDocument`.
 * @public
 */
export const readPythonParameters = (found: PythonParameterReading): Reading => ({
  language: 'python',
  converts: true,
  trigonometry: 'radians',
  parameters: found.parameters.map(({ path, line, isWhole, description, group, ...amount }) => ({
    ...amountOf(amount),
    path,
    line,
    ...(isWhole && { isWhole }),
    ...(description && { description }),
    ...(group && { group }),
  })),
  facts: found.facts.map((fact) => ({ ...fact, isRule: isRule(fact.term) })),
  targets: found.targets.map(({ name, line, description, free, measured, wanted }) => ({
    // A target may be called like the parameter it changes.
    name: free === name ? `wanted_${name}` : name,
    line,
    ...((description || free === name) && { description: description || titleOf(name) }),
    ...(free !== null && { free }),
    measured,
    wanted: amountOf(wanted),
  })),
  problems: [
    ...found.problems.map((problem) => problemOf(problem)),
    ...found.parameters.flatMap(({ unit, line }): Problem[] =>
      unit === undefined || unitOf(unit) ? [] : [{ code: 'NO_SUCH_UNIT', line, message: `There is no unit “${unit}”` }],
    ),
  ],
  notes: found.notes.map((note) => problemOf(note)),
});

/**
 * Declares the parameters of a Python model: from what it says with `taucad.params` when it says anything, otherwise
 * as the analyzer declared them.
 *
 * @param analysis - The worker's declaration, and its reading of an authored model.
 * @param options - The model and how its kernel names a parameter declaration.
 * @returns The declaration, with a warning for each mistake in what the model says.
 * @public
 */
export const declarePythonParameters = (
  analysis: { readonly declaration: ParameterDeclaration; readonly reading?: PythonParameterReading | undefined },
  options: { readonly entryPath: string; readonly identity: { readonly id: string; readonly name: string } },
): KernelSuccessResult<{ parameters: ParameterDeclaration }> =>
  analysis.reading
    ? declareAuthoredParameters(createParameterDocument(readPythonParameters(analysis.reading)), options)
    : createKernelSuccess({ parameters: analysis.declaration });
