import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { createElement } from 'react';
import { expect, test } from 'vitest';
import { content as home } from '#app/routes/home.js';
import { pages } from '#www/pages.js';

/*
 * The claim is "Design hardware by describing it." The site once led with a three-verb tagline whose middle verb
 * promised verification, which is not part of what ships by default, so neither that line nor its older "Make"
 * variant may be written anywhere the site renders from: routes, components, copy, the social card or the agent page.
 */
const claim = 'Design hardware by describing it.';
const retiredTagline = /Design[.,]?\s+Verify[.,]?\s+(?:and\s+)?(?:Build|Make)/iu;
const root = fileURLToPath(new URL('../', import.meta.url));
const sourcesUnder = (directory: string): string[] =>
  readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(?:tsx?|css|md|html)$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

test('writes the claim as the homepage heading and in the footer', () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, undefined, home()));
  expect(/<h1[^>]*>(?<heading>.*?)<\/h1>/u.exec(html)?.groups?.['heading']).toBe(claim);
  expect(readFileSync(join(root, 'app/root.tsx'), 'utf8')).toContain(claim);
  expect(readFileSync(join(root, 'scripts/optimize-assets.ts'), 'utf8')).toContain('Design hardware by');
});

test('never writes the retired three-verb tagline', () => {
  const sources = [
    ...sourcesUnder('app'),
    ...sourcesUnder('src'),
    ...sourcesUnder('content'),
    ...sourcesUnder('scripts'),
  ];
  expect(sources.length).toBeGreaterThan(20);
  for (const path of sources) {
    expect(readFileSync(path, 'utf8'), path).not.toMatch(retiredTagline);
  }
  expect(JSON.stringify(pages)).not.toMatch(retiredTagline);
});
