import { globSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const stylesheetPath = join(import.meta.dirname, 'scroll-shadows.css');
const stylesheet = readFileSync(stylesheetPath, 'utf8');
const repositoryRoot = join(import.meta.dirname, '../../../..');

const utilityBody = (utility: string): string => {
  const start = stylesheet.indexOf(`@utility ${utility} {`);
  expect(start, `${utility} is defined`).toBeGreaterThan(-1);
  return stylesheet.slice(start, stylesheet.indexOf('\n}', start));
};

const declaration = (body: string, property: string): string[] =>
  /* A value may span lines (a multi-range `animation-range`), so read up to the semicolon and split its list. */
  (new RegExp(`\\n\\s*${property}:([^;]+);`).exec(body)?.[1] ?? '')
    .split(/,(?![^(]*\))/)
    .map((value) => value.trim())
    .filter(Boolean);

describe('scroll fades', () => {
  it.each(['scroll-shadows-x', 'scroll-shadows-y', 'scroll-shadows'])(
    'writes %s as longhands with an auto duration and a pixel range per edge',
    (utility) => {
      const body = utilityBody(utility);
      const names = declaration(body, 'animation-name');

      /* A shorthand would leave the duration to the engine's initial value, and `0s` pins a scroll timeline. */
      expect(body).not.toMatch(/\n\s*animation:/);
      expect(names.length).toBeGreaterThan(0);
      for (const property of ['animation-duration', 'animation-timing-function', 'animation-fill-mode']) {
        expect(declaration(body, property), property).toHaveLength(names.length);
      }
      expect(new Set(declaration(body, 'animation-duration'))).toEqual(new Set(['auto']));
      expect(new Set(declaration(body, 'animation-fill-mode'))).toEqual(new Set(['both']));
      expect(declaration(body, 'animation-timeline')).toHaveLength(names.length);
      /* Every edge fades over the first or last `--scroll-fade-size` pixels, never a share of the scroll range. */
      expect(declaration(body, 'animation-range')).toEqual(
        names.map((name) =>
          name === 'scroll-fade-top' || name === 'scroll-fade-left'
            ? '0 var(--scroll-fade-size)'
            : 'calc(100% - var(--scroll-fade-size)) 100%',
        ),
      );
    },
  );

  it('keeps every edge keyframe a two-stop fade, with no percentage stops', () => {
    const keyframes = [...stylesheet.matchAll(/@keyframes (scroll-fade-[a-z]+) {([\S\s]*?)\n}/g)];

    expect(keyframes.map(([, name]) => name)).toEqual([
      'scroll-fade-top',
      'scroll-fade-bottom',
      'scroll-fade-left',
      'scroll-fade-right',
    ]);
    for (const [, name, body] of keyframes) {
      expect(body, name).not.toMatch(/\d%/);
    }
  });

  it('is the only definition of the scroll-fade masks and animations in the repository', () => {
    /* A restated copy (the Dockview tab strip's) drifted from the utilities and faded a strip's leading tab at rest.
       Hosts apply a utility, with a variant if they must, and tune it through `--scroll-fade-size`, `-end` and
       `-keep`; only this stylesheet may name an edge property or keyframe. */
    const edgeReference = /--scroll-fade-(?:top|bottom|left|right)\b|scroll-fade-(?:x|y|top|bottom|left|right)\b(?!-)/;
    const sources = globSync('{apps,packages,libs,scripts}/**/*.{css,ts,tsx}', {
      cwd: repositoryRoot,
      exclude: (path) => /(?:^|\/)(?:node_modules|dist|build|\.react-router)$/.test(path),
    });
    const offenders = sources
      .map((path) => join(repositoryRoot, path))
      .filter((path) => path !== stylesheetPath && !/\.test\.tsx?$/.test(path))
      .filter((path) => edgeReference.test(readFileSync(path, 'utf8')))
      .map((path) => relative(repositoryRoot, path));

    expect(sources.length).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });
});
