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
    'writes %s as longhands that track each edge distance and never finish',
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
      /* An animation outside its range draws nothing, so the edge lengths fall back to `0px`: no fade. */
      expect(new Set(declaration(body, 'animation-fill-mode'))).toEqual(new Set(['none']));
      expect(declaration(body, 'animation-timeline')).toHaveLength(names.length);
      /* Each range overshoots the scroll range by 1px, so no tracking animation finishes and holds a stale value
         after its timeline goes inactive (the strip that stopped overflowing kept its leading fade). */
      expect(declaration(body, 'animation-range')).toEqual(
        names.map((name) =>
          name.startsWith('scroll-track-before-') ? '-1px 10000000px' : 'calc(100% - 10000000px) calc(100% + 1px)',
        ),
      );
      /* Every mask stop is placed by a measured distance, never by a fade colour an animation could leave behind. */
      expect(body).not.toMatch(/--scroll-fade-(?:top|bottom|left|right)\b/);
    },
  );

  it('keeps every tracking keyframe a two-stop span equal to its range', () => {
    const keyframes = [...stylesheet.matchAll(/@keyframes (scroll-track-[a-z-]+) {([\S\s]*?)\n}/g)];

    expect(keyframes.map(([, name]) => name)).toEqual([
      'scroll-track-before-x',
      'scroll-track-after-x',
      'scroll-track-before-y',
      'scroll-track-after-y',
    ]);
    for (const [, name = '', body = ''] of keyframes) {
      const values = [...body.matchAll(/:\s*(-?\d+px);/g)].map(([, value]) => value);

      expect(values, name).toEqual(name.includes('-before-') ? ['-1px', '10000000px'] : ['10000000px', '-1px']);
    }
  });

  it('is the only definition of the scroll-fade masks and animations in the repository', () => {
    /* A restated copy (the Dockview tab strip's) drifted from the utilities and faded a strip's leading tab at rest.
       Hosts apply a utility, with a variant if they must, and tune it through `--scroll-fade-size`, `-end` and
       `-keep`; only this stylesheet may name an edge property or keyframe. */
    const edgeReference =
      /--scroll-(?:before|after)-[xy]\b|scroll-track-(?:before|after)-[xy]\b|--scroll-fade-(?:top|bottom|left|right)\b|scroll-fade-(?:x|y|top|bottom|left|right)\b(?!-)/;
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
