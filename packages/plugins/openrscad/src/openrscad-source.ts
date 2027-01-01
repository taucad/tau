/** Reading an OpenSCAD-language source: the files it brings in, and the parameters it declares. */

import type { KernelFileSystem, RuntimeLogger } from '@taucad/runtime/kernel';
import type { DescribeResult, JSONSchema7, JSONSchema7Definition } from '@taucad/runtime/types';
import {
  assertRootedPath,
  createKernelParameterDeclaration,
  createKernelSuccess,
  declareAuthoredParameters,
  isRecordObject,
  resolveImportPath,
} from '@taucad/runtime/kernel';
import type * as OpenRscadModule from '@taulabs/openrscad-engine';
import { createParameterDocument } from '@taucad/params/document';
import { readOpenScad } from '@taucad/params/openscad';
import { z } from 'zod';

import { isLibraryPath, readLibraries } from '#openrscad-libraries.js';

const maxIncludeDepth = 50;
const useIncludePattern = /^\s*(?:use|include)\s*["<]([^">]+)[">]/gm;
const importedAssetPattern = /\b(?:import|surface)\s*\(\s*(?:file\s*=\s*)?"([^"]+)"/g;

const customizerParameterSchema = z.object({
  name: z.string(),
  group: z.string(),
  description: z.unknown().optional(),
  type: z.enum(['number', 'bool', 'string', 'vector']),
  value: z.union([z.number(), z.boolean(), z.string(), z.array(z.number())]),
  control: z.object({
    kind: z.enum(['number', 'checkbox', 'slider', 'text', 'vector', 'dropdown']),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.unknown().optional(),
    maxLength: z.unknown().optional(),
    length: z.number().optional(),
    options: z
      .array(
        z.object({
          value: z.union([z.number(), z.string()]),
          label: z.string(),
        }),
      )
      .optional(),
  }),
});
const customizerOutputSchema = z.object({
  params: z.array(customizerParameterSchema).optional(),
});
type CustomizerParameter = z.output<typeof customizerParameterSchema>;

/** A source and everything that it brings in, by the engine's keys. */
export type SourceBundle = {
  source: string;
  files: Record<string, string>;
  binaryFiles: Record<string, Uint8Array<ArrayBuffer>>;
  resolved: string[];
  unresolved: string[];
};

const parseIncludes = (source: string): string[] => {
  useIncludePattern.lastIndex = 0;
  return [...source.matchAll(useIncludePattern)].flatMap((match) => (match[1] ? [match[1]] : []));
};

const parseImportedAssets = (source: string): string[] => {
  importedAssetPattern.lastIndex = 0;
  return [...source.matchAll(importedAssetPattern)].flatMap((match) => (match[1] ? [match[1]] : []));
};

/**
 * What the engine calls a file.
 *
 * @param parentKey - What it calls the file that names it.
 * @param specifier - The path as written there.
 * @returns The key of the file in a source bundle.
 */
export const engineLookupKey = (parentKey: string, specifier: string): string => {
  if (specifier.startsWith('/')) {
    return specifier;
  }
  const slash = parentKey.lastIndexOf('/');
  return slash === -1 ? specifier : `${parentKey.slice(0, slash)}/${specifier}`;
};

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  ['ENOENT', 'ENOTDIR'].includes(String(Reflect.get(error, 'code')));

/**
 * Read a source and the files that it includes, uses or imports. A library that comes with the kernel stands in for a
 * file that the project does not have.
 *
 * @param options - The source, the project's files and where to log.
 * @returns The files, and which paths were and were not there.
 */
export const collectSourceBundle = async (options: {
  entryPath: string;
  filesystem: KernelFileSystem;
  logger: RuntimeLogger;
}): Promise<SourceBundle> => {
  const entryPath = assertRootedPath(options.entryPath);
  const source = await options.filesystem.readFile(entryPath, 'utf8');
  const resolved = new Set([entryPath]);
  const unresolved = new Set<string>();
  const files = new Map<string, string>();
  const binaryFiles = new Map<string, Uint8Array<ArrayBuffer>>();
  const visited = new Set<string>();

  let libraries: ReadonlyMap<string, string> | undefined;

  // A library's file sees only libraries, so nothing in the project changes what one does.
  const addLibraryFile = (library: ReadonlyMap<string, string>, path: string, engineKey: string): void => {
    const text = library.get(path);
    if (text === undefined || files.has(engineKey)) {
      return;
    }
    files.set(engineKey, text);
    for (const specifier of parseIncludes(text)) {
      addLibraryFile(library, engineLookupKey(path, specifier), engineLookupKey(engineKey, specifier));
    }
  };

  const visit = async (input: {
    source: string;
    absolutePath: string;
    engineKey: string;
    depth: number;
  }): Promise<void> => {
    if (input.depth >= maxIncludeDepth) {
      options.logger.warn(`OpenSCAD include depth exceeded ${maxIncludeDepth} at ${input.absolutePath}`);
      return;
    }
    const visitKey = `${input.absolutePath}\0${input.engineKey}`;
    if (visited.has(visitKey)) {
      return;
    }
    visited.add(visitKey);
    /* oxlint-disable no-await-in-loop -- static imported assets are resolved in source order. */
    for (const specifier of parseImportedAssets(input.source)) {
      const absolutePath = resolveImportPath(
        specifier.startsWith('/') || specifier.startsWith('.') ? specifier : `./${specifier}`,
        input.absolutePath,
      );
      const lookupKey = engineLookupKey(input.engineKey, specifier);
      try {
        const extension = specifier.slice(specifier.lastIndexOf('.')).toLowerCase();
        if (extension === '.dxf' || extension === '.svg') {
          files.set(lookupKey, await options.filesystem.readFile(absolutePath, 'utf8'));
        } else {
          binaryFiles.set(lookupKey, await options.filesystem.readFile(absolutePath));
        }
        resolved.add(absolutePath);
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw error;
        }
        unresolved.add(absolutePath);
      }
    }
    /* oxlint-enable no-await-in-loop */
    for (const specifier of parseIncludes(input.source)) {
      const absolutePath = resolveImportPath(
        specifier.startsWith('/') || specifier.startsWith('.') ? specifier : `./${specifier}`,
        input.absolutePath,
      );
      const lookupKey = engineLookupKey(input.engineKey, specifier);
      let dependencySource: string;
      try {
        // oxlint-disable-next-line no-await-in-loop -- recursive includes depend on the parent source.
        dependencySource = await options.filesystem.readFile(absolutePath, 'utf8');
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw error;
        }
        // Also for a library's file: the project's own copy, once it has one, comes first.
        unresolved.add(absolutePath);
        if (isLibraryPath(specifier)) {
          // oxlint-disable-next-line no-await-in-loop -- read at most once.
          libraries ??= await readLibraries();
          addLibraryFile(libraries, specifier, lookupKey);
        }
        continue;
      }
      resolved.add(absolutePath);
      files.set(lookupKey, dependencySource);
      // oxlint-disable-next-line no-await-in-loop -- bounded DFS keeps engine aliases deterministic.
      await visit({
        source: dependencySource,
        absolutePath,
        engineKey: lookupKey,
        depth: input.depth + 1,
      });
    }
  };

  await visit({ source, absolutePath: entryPath, engineKey: '', depth: 0 });
  return {
    source,
    files: Object.fromEntries(files),
    binaryFiles: Object.fromEntries(binaryFiles),
    resolved: [...resolved],
    unresolved: [...unresolved],
  };
};

/**
 * Parameters without their groups, as the language has them.
 *
 * @param parameters - Values, some in groups.
 * @returns The values by name.
 */
export const flattenParameters = (parameters: Record<string, unknown>): Record<string, unknown> => {
  const flattened: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (isRecordObject(value)) {
      Object.assign(flattened, flattenParameters(value));
    } else {
      flattened[key] = value;
    }
  }
  return flattened;
};

const customizerProperty = (parameter: CustomizerParameter): JSONSchema7 => {
  const base: JSONSchema7 = {
    title: parameter.name,
    default: parameter.value,
    ...(typeof parameter.description === 'string' ? { description: parameter.description } : {}),
  };
  const options = parameter.control.options ?? [];
  const onlyOption = options.length === 1 ? options[0] : undefined;
  if (
    parameter.control.kind === 'dropdown' &&
    parameter.type === 'number' &&
    onlyOption !== undefined &&
    typeof onlyOption.value === 'number' &&
    onlyOption.value !== parameter.value
  ) {
    return {
      ...base,
      type: 'number',
      minimum: 0,
      maximum: onlyOption.value,
    };
  }
  if (parameter.control.kind === 'dropdown') {
    return {
      ...base,
      type: parameter.type === 'number' ? 'number' : 'string',
      oneOf: options.map((option) => ({
        const: option.value,
        title: option.label,
      })),
    };
  }
  if (parameter.type === 'vector') {
    const length = parameter.control.length ?? (Array.isArray(parameter.value) ? parameter.value.length : 0);
    return {
      ...base,
      type: 'array',
      items: { type: 'number' },
      minItems: length,
      maxItems: length,
    };
  }
  if (parameter.type === 'bool') {
    return { ...base, type: 'boolean' };
  }
  if (parameter.type === 'string') {
    return {
      ...base,
      type: 'string',
      ...(typeof parameter.control.maxLength === 'number' ? { maxLength: parameter.control.maxLength } : {}),
    };
  }
  return {
    ...base,
    type: 'number',
    ...(parameter.control.min === undefined ? {} : { minimum: parameter.control.min }),
    ...(parameter.control.max === undefined ? {} : { maximum: parameter.control.max }),
    ...(typeof parameter.control.step === 'number' ? { multipleOf: parameter.control.step } : {}),
  };
};

const parseCustomizer = async (
  source: string,
  extractParameters: typeof OpenRscadModule.parameters,
): Promise<{
  defaultParameters: Record<string, unknown>;
  jsonSchema: JSONSchema7;
}> => {
  const parsedJson: unknown = JSON.parse(await extractParameters(source));
  const parsed = customizerOutputSchema.parse(parsedJson);
  const properties: Record<string, JSONSchema7Definition> = {};
  const defaults: Record<string, unknown> = {};
  const groupedProperties = new Map<string, Record<string, JSONSchema7Definition>>();
  for (const parameter of parsed.params ?? []) {
    const property = customizerProperty(parameter);
    if (!parameter.group) {
      properties[parameter.name] = property;
      defaults[parameter.name] = parameter.value;
      continue;
    }
    let groupProperties = groupedProperties.get(parameter.group);
    if (!groupProperties) {
      groupProperties = {};
      groupedProperties.set(parameter.group, groupProperties);
      properties[parameter.group] = {
        type: 'object',
        title: parameter.group,
        properties: groupProperties,
        additionalProperties: false,
      };
    }
    groupProperties[parameter.name] = property;
    const currentDefaults = defaults[parameter.group];
    const groupDefaults = isRecordObject(currentDefaults) ? currentDefaults : {};
    defaults[parameter.group] = groupDefaults;
    groupDefaults[parameter.name] = parameter.value;
  }
  return {
    defaultParameters: defaults,
    jsonSchema: { type: 'object', properties, additionalProperties: false },
  };
};

/**
 * Say what parameters a source has: its own document where it gives its numbers units, else the engine's customizer.
 *
 * @param options - The source, the engine's reader and who declares the parameters.
 * @returns The declaration.
 */
export const describeSource = async ({
  entryPath,
  source,
  extractParameters,
  identity,
}: {
  entryPath: string;
  source: string;
  extractParameters: typeof OpenRscadModule.parameters;
  identity: { id: string; name: string };
}): Promise<DescribeResult> => {
  const customizer = await parseCustomizer(source, extractParameters);
  // A model that gives its numbers units has one flat list with headings, as in every other language.
  const { reading, isAuthored } = readOpenScad(source);
  return isAuthored
    ? declareAuthoredParameters(createParameterDocument(reading), { entryPath, identity })
    : createKernelSuccess({
        parameters: createKernelParameterDeclaration(customizer.defaultParameters, customizer.jsonSchema, identity),
      });
};
