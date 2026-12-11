// @vitest-environment node
/*
 * The schema form gate (Mobile UI Policy, Rule 5: every drawer body is grouped cards, and a sub-view pushes in the same
 * drawer).
 *
 * On a phone inside a drawer every JSON-schema form lays out as drawer pages: a page's plain fields are rows of one card,
 * each top-level group is a labelled section with its fields open, and a group inside a section is a row with a chevron
 * that pushes its own page, to any depth. The shared RJSF theme (`packages/viewer/src/parameters/rjsf-theme.tsx`) does
 * this for every form that renders with it, decided by the surface (`useCanPushParameterPages`), not by an opt-in. Export
 * options came to need a tap on "Tessellation" to see its rows, and Kinematics a file collapsible and a Followers
 * disclosure, because each surface chose its own layout.
 *
 * This file reads source, the way the other `*.policy.node.test.ts` gates do, and fails on:
 *
 * - an RJSF form rendered anywhere but the reviewed files, or one of them rendering without the shared theme's
 *   templates and widgets: a form with its own templates would keep desktop disclosures on a phone;
 * - an opt-in to the phone layout (`groupNesting`) coming back: a surface that forgets it is the failure this removes;
 * - the desktop group card (`ParameterGroupCard`) used outside the theme and the Kinematics pane, or the Kinematics pane
 *   no longer drawing its phone page (`KinematicsJointPage`) where the phone layout applies.
 *
 * The audit query that found the surfaces, to re-run when a new one appears:
 *   rg -l "from '@rjsf/core'|<Parameters\b|ParameterGroupCard|kernelSettingsGroups" apps packages libs -g '!*.test.*'
 *
 * Adding a file to a reviewed list is a reviewed change to the policy rule, not a way to quiet the gate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const roots = ['apps', 'packages', 'libs'].map((root) => join(repoRoot, root));
const skippedDirectories = new Set(['node_modules', 'dist', 'build', 'out', 'out-tsc', '.react-router', 'coverage']);

function sourceFiles(directory: string, found: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    if (skippedDirectories.has(name) || name.startsWith('.')) {
      continue;
    }
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      sourceFiles(path, found);
    } else if (/\.tsx?$/u.test(name) && !/\.(test|spec|test-d|fixture)\.tsx?$/u.test(name) && !name.endsWith('.d.ts')) {
      found.push(path);
    }
  }
  return found;
}

const files = roots
  .flatMap((root) => sourceFiles(root))
  .map((path) => ({
    path: relative(repoRoot, path),
    text: readFileSync(path, 'utf8'),
  }));

/** The files that render an RJSF form: the parameter form and the export option form. */
const reviewedFormFiles = [
  'packages/viewer/src/parameters/parameters.tsx',
  'packages/workbench-panes/src/export/export-pane.tsx',
];

/** The files that may draw the desktop group card: the theme, and Kinematics on desktop. */
const reviewedGroupCardFiles = [
  'packages/viewer/src/parameters/parameter-group-card.tsx',
  'packages/viewer/src/parameters/rjsf-theme.tsx',
  'packages/workbench-panes/src/kinematics/kinematics-pane.tsx',
];

describe('schema forms lay out as drawer pages on a phone', () => {
  it('renders RJSF forms only in the reviewed files, each with the shared theme', () => {
    const formFiles = files.filter(({ text }) => /import Form from '@rjsf\/core'/u.test(text)).map(({ path }) => path);
    expect(formFiles.toSorted()).toEqual(reviewedFormFiles.toSorted());
    for (const { path, text } of files.filter((file) => reviewedFormFiles.includes(file.path))) {
      expect(text, path).toMatch(/rjsf-theme/u);
      expect(text, path).toMatch(/templates=\{/u);
      expect(text, path).toMatch(/widgets=\{widgets\}/u);
    }
  });

  it('decides the phone layout by the surface, never by an opt-in', () => {
    const optIns = files.filter(({ text }) => /\bgroupNesting\b/u.test(text)).map(({ path }) => path);
    expect(optIns).toEqual([]);
    const theme = files.find(({ path }) => path === 'packages/viewer/src/parameters/rjsf-theme.tsx');
    expect(theme?.text).toMatch(/return useCanPushParameterPages\(\);/u);
  });

  it('draws the desktop group card only in the reviewed files, and Kinematics its phone page', () => {
    const users = files
      .filter(({ text }) => /\bParameterGroupCard\b/u.test(text))
      .map(({ path }) => path)
      .toSorted();
    expect(users).toEqual(reviewedGroupCardFiles.toSorted());
    const kinematics = files.find(({ path }) => path === 'packages/workbench-panes/src/kinematics/kinematics-pane.tsx');
    expect(kinematics?.text).toMatch(/isPhonePage \? \(\s*<KinematicsJointPage revealed=\{revealed\} \/>/u);
  });
});
