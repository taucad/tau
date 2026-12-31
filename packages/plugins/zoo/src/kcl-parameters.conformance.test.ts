// @vitest-environment node
/** The tray in KCL gives the document it gives in TypeScript and OpenSCAD (`packages/params/specs/documents`). */
import { readFileSync } from 'node:fs';
import { createParameterDocument } from '@taucad/params/document';
import type { ParameterDocument } from '@taucad/params/document';
import { valueOf } from '@taucad/params/facts';
import type { Term } from '@taucad/params/facts';
import type { KernelFileSystem } from '@taucad/runtime/kernel';
import { describe, expect, it } from 'vitest';
import { FileSystemManager } from '#filesystem-manager.js';
import { readKclParameters } from '#kcl-parameters.js';
import { KclUtilities } from '#kcl-utils.js';

/** KCL checks units itself and wants `12mm` where the others write `12`; the document then says that unit too. */
const withoutUnits = (value: unknown): unknown =>
  Array.isArray(value) ? (value[0] === 'n' ? value.slice(0, 2) : value.map((item) => withoutUnits(item))) : value;

const documentOf = async (file: string): Promise<ParameterDocument> => {
  const source = readFileSync(new URL(`../specs/${file}`, import.meta.url), 'utf8');
  const utilities = new KclUtilities({
    baseUrl: 'ws://offline',
    mode: 'offline',
    fileSystemManager: new FileSystemManager({
      readFile: async () => new TextEncoder().encode(source),
      exists: async () => true,
      readdir: async () => [file],
    } as unknown as KernelFileSystem),
  });
  await utilities.initializeWasm();
  const { program, errors } = await utilities.parseKcl(source);
  expect(errors).toEqual([]);
  const document = createParameterDocument(readKclParameters(program, source).reading);
  expect(document.problems).toEqual([]);
  return document;
};

describe('one document', () => {
  it('should read the tray in KCL as the committed document', async () => {
    const { schema, defaults, targets } = await documentOf('tray.kcl');

    const expected = JSON.parse(
      readFileSync(new URL('../../../params/specs/documents/tray.json', import.meta.url), 'utf8'),
    ) as Pick<ParameterDocument, 'schema' | 'defaults' | 'targets'>;
    const facts = (schema['x-tau-facts'] as ReadonlyArray<{ readonly expr: unknown }>).map((fact) =>
      Object.fromEntries(Object.entries(fact).map(([key, value]) => [key, withoutUnits(value)])),
    );
    const required = (schema['required'] as readonly string[]).toSorted();
    expect({ schema: { ...schema, required, 'x-tau-facts': facts }, defaults, targets }).toEqual(expected);
  });

  it('should work the rise out as 50.8 mm', async () => {
    const { schema, defaults } = await documentOf('rise.kcl');
    const [rise] = schema['x-tau-facts'] as ReadonlyArray<{ readonly value: Term; readonly unit: string }>;
    expect(rise!.unit).toBe('mm');
    expect(valueOf(rise!.value, (name) => defaults[name])).toBeCloseTo(50.8, 9);
  });
});
