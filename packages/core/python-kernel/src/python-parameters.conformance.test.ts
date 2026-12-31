// @vitest-environment node
/**
 * The readings `tau_kernel.authoring` gives (`python/tests/test_authoring.py` holds them equal to the reader) become
 * the documents every language gives: the tray's equals the committed one of `@taucad/params`, and each mistake gets
 * one message.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createParameterDocument } from '@taucad/params/document';
import type { ParameterDocument } from '@taucad/params/document';
import { describe, expect, it } from 'vitest';
import { pythonParameterReadingSchema, readPythonParameters } from '#python-parameters.js';

const directory = fileURLToPath(new URL('../python/tests/documents/', import.meta.url));
const readings = JSON.parse(readFileSync(`${directory}readings.json`, 'utf8')) as Readonly<
  Record<string, { readonly defaults: unknown; readonly reading: unknown }>
>;

const documentOf = (name: string): ParameterDocument =>
  createParameterDocument(readPythonParameters(pythonParameterReadingSchema.parse(readings[name]!.reading)));

describe('one document', () => {
  it('should read the tray in Python as the document of every other language', () => {
    const { schema, defaults, targets, problems } = documentOf('tray.py');
    expect(problems).toEqual([]);
    const required = (schema['required'] as readonly string[]).toSorted();
    expect({ schema: { ...schema, required }, defaults, targets }).toEqual(
      JSON.parse(readFileSync(new URL('../../../params/specs/documents/tray.json', import.meta.url), 'utf8')),
    );
  });

  it('should give the running model the defaults of the document', () => {
    for (const [name, { defaults }] of Object.entries(readings)) {
      const document = documentOf(name);
      const own = Object.entries(document.defaults).filter(([key]) => !document.targets.includes(key));
      expect(Object.fromEntries(own), name).toEqual(defaults);
    }
  });

  it('should answer each mistake with one message', () => {
    const found = Object.fromEntries(
      Object.keys(readings)
        .filter((name) => name.startsWith('mistakes/'))
        .map((name) => [name.slice('mistakes/'.length), documentOf(name).problems]),
    );
    expect(Object.entries(found).filter(([, problems]) => problems.length !== 1)).toEqual([]);
    if (process.env['FORMAL_UPDATE'] === '1') {
      writeFileSync(`${directory}mistakes.json`, `${JSON.stringify(found, undefined, 2)}\n`);
    }
    expect(found).toEqual(JSON.parse(readFileSync(`${directory}mistakes.json`, 'utf8')));
  });
});
