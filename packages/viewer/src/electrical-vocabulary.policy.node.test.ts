// @vitest-environment node
/*
 * Invariant I1 of the electronics viewer charter (gate of W5): the viewer, the workbench panes and the app's inspect,
 * measure and layer code read only Tau's vocabulary (`TAU_*`, `data-tau-*`, the `@taucad/electrical` schema). No
 * source file there names the producer, its circuit JSON element types or its SVG converter's attributes; the plugin
 * translates them at its boundary (charter D3). Tests, fixtures and test configs may describe where a fixture came
 * from, so they are not scanned.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));

/** The producer's names: the package, its SVG converter, its element types and the converter's attributes. */
const producerVocabulary = [
  /tscircuit/iu,
  /circuit-to-svg/iu,
  /circuit[_ -]json/iu,
  /\b(?:pcb|source|schematic)_[a-z]+(?:_[a-z]+)*\b/u,
  /data-(?:pcb|pad|schematic)-[a-z-]+/u,
];

/** Test files, test helpers and browser-test configs. */
const isTestFile = (path: string): boolean =>
  /\.(?:test|spec|test-d)\.tsx?$|\.test-utils\.tsx?$|\.config\.ts$|\/fixtures\//u.test(path);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sourceFiles(path);
    }
    return /\.tsx?$/u.test(entry.name) && !isTestFile(path) ? [path] : [];
  });

/** The scanned files: all of the viewer and the panes, and the app's inspect, measure and layer code. */
const scannedFiles = (): string[] => [
  ...sourceFiles(join(repositoryRoot, 'packages/viewer/src')),
  ...sourceFiles(join(repositoryRoot, 'packages/workbench-panes/src')),
  ...sourceFiles(join(repositoryRoot, 'apps/ui/app')).filter((path) =>
    /(?:^|[/.-])(?:inspect|measure|layers?|electrical|board|svg-view)/iu.test(relative(repositoryRoot, path)),
  ),
];

describe('electrical vocabulary (charter I1)', () => {
  it('finds no producer name, element type or converter attribute in inspect, measure or layer code', () => {
    const files = scannedFiles();
    expect(files.length).toBeGreaterThan(300);
    const findings = files.flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      return producerVocabulary.flatMap((pattern) => {
        const match = pattern.exec(text);
        return match === null ? [] : [`${relative(repositoryRoot, path)}: ${match[0]}`];
      });
    });
    expect(findings, findings.join('\n')).toEqual([]);
  });
});
