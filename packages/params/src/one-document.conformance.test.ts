// @vitest-environment node
/**
 * One model in every language gives one document, and each mistake a person makes gives one message. The expected
 * answers are committed; `FORMAL_UPDATE=1` rewrites them, for a person to read before they are committed. KCL's half is
 * in `@taucad/zoo`, beside KCL's own parser.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createParameterDocument } from '#document.js';
import type { ParameterDocument } from '#document.js';
import { valueOf } from '#facts.js';
import type { Term } from '#facts.js';
import { readOpenScad } from '#openscad.js';
import { readTypeScript } from '#typescript.js';

const directory = fileURLToPath(new URL('../specs/documents/', import.meta.url));

const documentOf = (path: string): ParameterDocument => {
  const source = readFileSync(directory + path, 'utf8');
  const { reading } = path.endsWith('.scad') ? readOpenScad(source) : readTypeScript(source, path);
  const document = createParameterDocument(reading);
  // The names that are required are a set; each language lists its parameters in its own order.
  const required = (document.schema['required'] as readonly string[]).toSorted();
  return { ...document, schema: { ...document.schema, required } };
};

const expected = (path: string, found: unknown): unknown => {
  if (process.env['FORMAL_UPDATE'] === '1') {
    writeFileSync(directory + path, `${JSON.stringify(found, undefined, 2)}\n`);
  }
  return JSON.parse(readFileSync(directory + path, 'utf8'));
};

describe('one document', () => {
  it('should read the tray in TypeScript as the committed document', () => {
    const { schema, defaults, targets, problems } = documentOf('tray.ts.txt');
    expect(problems).toEqual([]);
    expect({ schema, defaults, targets }).toEqual(expected('tray.json', { schema, defaults, targets }));
  });

  it('should read the tray in OpenSCAD as the same document', () => {
    const { schema, defaults, targets, problems } = documentOf('tray.scad');
    expect(problems).toEqual([]);
    expect({ schema, defaults, targets }).toEqual(JSON.parse(readFileSync(`${directory}tray.json`, 'utf8')));
  });

  it.each(['rise.ts.txt', 'rise.scad'])('should work the rise out as 50.8 mm in %s', (file) => {
    const { schema, defaults, problems } = documentOf(file);
    expect(problems).toEqual([]);
    const [rise] = schema['x-tau-facts'] as ReadonlyArray<{ readonly value: Term; readonly unit: string }>;
    const value = valueOf(rise!.value, (name) => defaults[name]);
    expect(Number(value) * (rise!.unit === '[in_i]' ? 25.4 : 1)).toBeCloseTo(50.8, 9);
  });

  it('should answer each mistake with one message', () => {
    const found = Object.fromEntries(
      readdirSync(`${directory}mistakes`)
        .toSorted()
        .map((file) => [file, documentOf(`mistakes/${file}`).problems]),
    );
    expect(Object.entries(found).filter(([, problems]) => problems.length !== 1)).toEqual([]);
    expect(found).toEqual(expected('mistakes.json', found));
  });
});
