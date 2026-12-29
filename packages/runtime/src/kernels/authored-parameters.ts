/**
 * What a TypeScript or JavaScript model says about its parameters with `@taucad/params`: the module it imports, and
 * the declaration that joins what the source says with the values the model gives when it runs.
 */
import * as params from '@taucad/params';
import { createParameterDocument } from '@taucad/params/document';
import type { ParameterDocument, ParameterReading, Reading } from '@taucad/params/document';
import { paramsModule, readTypeScript } from '@taucad/params/typescript';
import { units } from '@taucad/params/units';
import type { ParameterDeclaration } from '@taucad/parameters';
import type { JSONSchema7 } from '@taucad/json-schema';
import type { KernelIssue, KernelSuccessResult } from '#types/runtime.types.js';
import type { KernelServices } from '#types/runtime-kernel-v2.types.js';
import { createKernelSuccess } from '#kernels/kernel-helpers.js';
import {
  createKernelParameterDeclaration,
  isRecordObject,
  registerKernelModule,
} from '#kernels/kernel-module-helpers.js';

/**
 * Lets the models of a JavaScript kernel import `@taucad/params`.
 * @param services - The kernel's services, as its `initialize` receives them.
 * @public
 */
export const registerParamsModule = (services: Pick<KernelServices, 'bundler'>): void => {
  registerKernelModule(services, { name: paramsModule, exports: { ...params }, version: '0.1.0' });
};

const isSame = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b));

const saysNothing = ({ unit, range, step, choices, changes, maxLength, isWhole }: ParameterReading): boolean =>
  [unit, range, step, choices, changes, maxLength, isWhole].every((said) => said === undefined);

/** The values of the running model, each with what the source says about it when the source gives the same value. */
const joined = (
  reading: Reading,
  defaults: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, unknown>>,
): Reading => {
  const read = new Map(reading.parameters.map((parameter) => [JSON.stringify(parameter.path), parameter]));
  const parameters: ParameterReading[] = [];
  const visit = (values: Readonly<Record<string, unknown>>, at: unknown, path: readonly string[]): void => {
    const properties = isRecordObject(at) && isRecordObject(at['properties']) ? at['properties'] : {};
    for (const [key, value] of Object.entries(values)) {
      const inferred = isRecordObject(properties[key]) ? properties[key] : {};
      const next = [...path, key];
      if (isRecordObject(value) && Object.keys(value).length > 0) {
        visit(value, inferred, next);
        continue;
      }
      const said = read.get(JSON.stringify(next)) ?? { path: next, line: 1 };
      const { path: _path, line, description, group, ...amount } = said;
      const size = said.unit ? units[said.unit].size : 1;
      const isRead =
        said.value === undefined || isSame(typeof said.value === 'number' ? said.value * size : said.value, value);
      const words = { path: next, line, ...(description && { description }), ...(group && { group }) };
      parameters.push(
        !isRead || saysNothing(said) || typeof value === 'object'
          ? { ...words, value, schema: inferred }
          : {
              ...amount,
              ...words,
              value: said.value ?? (typeof value === 'number' ? value / size : value),
              native: value,
            },
      );
    }
  };
  visit(defaults, schema, []);
  return { ...reading, parameters };
};

/** What {@link declareAuthoredParameters} takes. @public */
export type DeclareAuthoredParametersInput = Readonly<{
  /** The file the model is in. */
  entryPath: string;
  identity: Readonly<{ id: string; name: string }>;
}>;

/**
 * Declares the parameters of a model in any language from its one document. A mistake in what the model says is a
 * warning, because the model still runs. A target is left out and said so: nothing works targets out yet.
 *
 * @param document - The document made from what a reader found.
 * @param input - The model it belongs to.
 * @returns The declaration with its issues.
 * @public
 */
export const declareAuthoredParameters = (
  { schema, defaults, targets, problems }: ParameterDocument,
  { entryPath, identity }: DeclareAuthoredParametersInput,
): KernelSuccessResult<{ parameters: ParameterDeclaration }> => {
  const kept = (record: unknown): Record<string, unknown> =>
    Object.fromEntries(Object.entries(record as Record<string, unknown>).filter(([name]) => !targets.includes(name)));
  const own = {
    ...schema,
    properties: kept(schema['properties']),
    required: (schema['required'] as readonly string[]).filter((name) => !targets.includes(name)),
  };
  const issues = [
    ...problems.map(
      ({ code, line, message }): KernelIssue => ({
        message,
        code: 'INVALID_ANNOTATION',
        type: 'compilation',
        severity: 'warning',
        location: { fileName: entryPath, startLineNumber: line, startColumn: 1 },
        details: { problem: code },
      }),
    ),
    ...targets.map(
      (name): KernelIssue => ({
        message: `“${name}” is a target. Targets are read and checked but not worked out, so it is not among the parameters.`,
        code: 'SEMANTICS_UNRESOLVED',
        type: 'compilation',
        severity: 'info',
      }),
    ),
  ];
  return createKernelSuccess({ parameters: createKernelParameterDeclaration(kept(defaults), own, identity) }, issues);
};

/** What {@link describeModuleParameters} takes. @public */
export type DescribeModuleParametersInput = Readonly<{
  entryPath: string;
  /** The parameters of the model as it ran. */
  defaults: Readonly<Record<string, unknown>>;
  /** The schema found from those values alone. */
  schema: JSONSchema7 | Readonly<Record<string, unknown>>;
  identity: Readonly<{ id: string; name: string }>;
}>;

/**
 * Declares the parameters of a JavaScript model that has run. A model that uses `@taucad/params` or has `facts` gets
 * its units, ranges, steps, groups, worked-out values and rules from its source; any other keeps the schema found from
 * its values. A value the source gives differently from the run keeps only its description.
 *
 * @param input - The model and its values.
 * @param services - The kernel's services.
 * @returns The declaration, with a warning for each mistake in what the model says.
 * @public
 */
export const describeModuleParameters = async (
  { entryPath, defaults, schema, identity }: DescribeModuleParametersInput,
  services: Pick<KernelServices, 'filesystem'>,
): Promise<KernelSuccessResult<{ parameters: ParameterDeclaration }>> => {
  const source = await services.filesystem.readFile(entryPath, 'utf8');
  const { reading, isAuthored } = readTypeScript(source, entryPath);
  if (!isAuthored) {
    return createKernelSuccess({ parameters: createKernelParameterDeclaration(defaults, schema, identity) });
  }
  return declareAuthoredParameters(createParameterDocument(joined(reading, defaults, { ...schema })), {
    entryPath,
    identity,
  });
};
