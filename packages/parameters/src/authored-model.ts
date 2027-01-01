/**
 * What a TypeScript or JavaScript model says about its parameters with `@taucad/params`: the module it imports, and
 * the declaration that joins what the source says with the values the model gives when it runs.
 */
import * as params from '@taucad/params';
import { withoutTargets } from '@taucad/params/document';
import type { ParameterDocument } from '@taucad/params/document';
import { paramsModule, readRunningTypeScript } from '@taucad/params/typescript';
import type { JSONSchema7 } from '@taucad/json-schema';
import { projectJsonSchemaToParameterDeclaration } from '#json-schema-adapter.js';
import type { ParameterDeclaration } from '#manifest.js';

/** The module that a JavaScript kernel registers so that its models can import `@taucad/params`. @public */
export const paramsKernelModule = { name: paramsModule, exports: { ...params }, version: '0.1.0' } as const;

/** What is wrong with what a model says, as a kernel reports it. @public */
export type AuthoredParametersIssue = {
  message: string;
  code: 'INVALID_ANNOTATION' | 'SEMANTICS_UNRESOLVED';
  type: 'compilation';
  severity: 'info' | 'warning';
  location?: { fileName: string; startLineNumber: number; startColumn: number };
  details?: Record<string, unknown>;
};

/** A successful `getParameters` result of a kernel. @public */
export type AuthoredParametersResult = {
  success: true;
  data: { parameters: ParameterDeclaration };
  issues: AuthoredParametersIssue[];
};

const declare = (
  defaults: Readonly<Record<string, unknown>>,
  schema: JSONSchema7 | Readonly<Record<string, unknown>>,
  { id, name }: Readonly<{ id: string; name: string }>,
): ParameterDeclaration =>
  projectJsonSchemaToParameterDeclaration({ defaults, schema, schemaId: id, schemaName: name });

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
  document: ParameterDocument,
  { entryPath, identity }: DeclareAuthoredParametersInput,
): AuthoredParametersResult => {
  const { targets, problems } = document;
  const { schema, defaults } = withoutTargets(document);
  const issues = [
    ...problems.map(
      ({ code, line, message }): AuthoredParametersIssue => ({
        message,
        code: 'INVALID_ANNOTATION',
        type: 'compilation',
        severity: 'warning',
        location: { fileName: entryPath, startLineNumber: line, startColumn: 1 },
        details: { problem: code },
      }),
    ),
    ...targets.map(
      (name): AuthoredParametersIssue => ({
        message: `“${name}” is a target. Targets are read and checked but not worked out, so it is not among the parameters.`,
        code: 'SEMANTICS_UNRESOLVED',
        type: 'compilation',
        severity: 'info',
      }),
    ),
  ];
  return { success: true, data: { parameters: declare(defaults, schema, identity) }, issues };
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
  services: Readonly<{ filesystem: Readonly<{ readFile: (path: string, encoding: 'utf8') => Promise<string> }> }>,
): Promise<AuthoredParametersResult> => {
  const source = await services.filesystem.readFile(entryPath, 'utf8');
  const document = readRunningTypeScript(source, { file: entryPath, defaults, schema: { ...schema } });
  return document
    ? declareAuthoredParameters(document, { entryPath, identity })
    : { success: true, data: { parameters: declare(defaults, schema, identity) }, issues: [] };
};
