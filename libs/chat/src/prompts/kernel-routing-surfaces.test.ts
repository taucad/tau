import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { kernelConfigurations } from '@taucad/types/constants';
import { describe, expect, it } from 'vitest';
import {
  kernelRoutingRegions,
  normalizeMarkdownTables,
  pluginKernelProfile,
  readGeneratedRegion,
  renderKernelRoutingDigestModule,
  renderLlmsKernelDigest,
  renderPluginKernelsSection,
  renderTauMcpKernelDigest,
  tauMcpKernelProfile,
  writeGeneratedRegion,
} from '#prompts/kernel-routing-surfaces.js';
import { tauMcpKernelDigest, tauMcpKernelDigestHuman } from '#prompts/kernel-routing-digest.js';

const root = resolve(import.meta.dirname, '../../../..');

describe('the kernel routing surfaces', () => {
  it.each(kernelRoutingRegions)('should hold the current $region rendering in $path', ({ path, region, render }) => {
    const text = readFileSync(resolve(root, path), 'utf8');
    const stored = readGeneratedRegion(text, region);

    expect(stored, `${path} has no ${region} region`).toBeDefined();
    expect(
      normalizeMarkdownTables(stored ?? ''),
      `${path} is stale: run pnpm nx run chat:generate-kernel-routing`,
    ).toBe(normalizeMarkdownTables(render()));
  });

  it('should hold the current tau mcp digest in the generated module', () => {
    expect(tauMcpKernelDigest, 'kernel-routing-digest.ts is stale: run pnpm nx run chat:generate-kernel-routing').toBe(
      renderTauMcpKernelDigest(),
    );
  });

  /* A chat under the `human` prose style gets its own digest (agent user-facing prose blueprint, C6): the same text
   * with the one sentence that asked for a kernel announcement reworded. Both literals are pinned to their rendering. */
  it('should hold the current human tau mcp digest in the generated module', () => {
    expect(
      tauMcpKernelDigestHuman,
      'kernel-routing-digest.ts is stale: run pnpm nx run chat:generate-kernel-routing',
    ).toBe(renderTauMcpKernelDigest('human'));
    expect(renderTauMcpKernelDigest('standard')).toBe(tauMcpKernelDigest);
  });

  it('should differ between the two digests only in the sentence about announcing the kernel', () => {
    const standardSentence =
      'Ask one question only when two rules conflict or the best fit is not available here; otherwise choose, and say which kernel and why in one sentence before modelling.';
    const humanSentence =
      'Ask one question only when two rules conflict or the best fit is not available here; otherwise choose. Do not announce the kernel or why you chose it; name one only when the person named one or asks.';

    expect(tauMcpKernelDigest.split('\n')[2]).toBe(standardSentence);
    expect(tauMcpKernelDigestHuman).toBe(tauMcpKernelDigest.replace(standardSentence, humanSentence));
    expect(tauMcpKernelDigestHuman).not.toMatch(/say which kernel|name the trade-off/u);
  });

  it('should write both digests into the generated module, each as one literal', () => {
    const source = renderKernelRoutingDigestModule();

    expect(source).toContain(`export const tauMcpKernelDigest = ${JSON.stringify(tauMcpKernelDigest)};\n`);
    expect(source).toContain(`export const tauMcpKernelDigestHuman = ${JSON.stringify(tauMcpKernelDigestHuman)};\n`);
  });

  it('should pass no style to the plugin skill and llms.md: a coding agent in a terminal keeps the announcement', () => {
    expect(renderPluginKernelsSection()).toContain(
      '- Before modelling, say in one sentence which kernel you chose and why; in a broad zone the reason is the trade-off.',
    );
    expect(renderPluginKernelsSection()).toContain('choose, and name the trade-off you weighed.');
    expect(renderLlmsKernelDigest()).toContain('otherwise choose, and say which kernel and why in one sentence');
    for (const { render } of kernelRoutingRegions) {
      expect(render()).not.toContain('Do not announce the kernel');
    }
  });

  it('should name no default kernel in a generated region', () => {
    for (const { render } of kernelRoutingRegions) {
      expect(render()).not.toMatch(/\bdefault\b/iu);
    }
    expect(tauMcpKernelDigest).not.toMatch(/\bdefault\b/iu);
    expect(tauMcpKernelDigestHuman).not.toMatch(/\bdefault\b/iu);
  });

  it('should leave only Zoo out of the plugin and tau mcp profiles, in catalog order', () => {
    const catalog = kernelConfigurations.map(({ id }) => id);

    expect(pluginKernelProfile.available).toEqual(catalog.filter((id) => id !== 'zoo'));
    expect(tauMcpKernelProfile.available).toEqual(pluginKernelProfile.available);
    expect(pluginKernelProfile.withoutSkill).toEqual(['opencascadejs']);
  });

  it('should say the plugin ships no OpenCascade skill and the tau mcp digest does', () => {
    const plugin = kernelRoutingRegions[0].render();

    expect(plugin).toContain('`cad-replicad`');
    expect(plugin).not.toContain('`cad-opencascadejs`');
    expect(tauMcpKernelDigest).toContain('`cad-opencascadejs`');
    expect(tauMcpKernelDigest).not.toContain('Zoo');
  });

  it('should replace only the text between the markers', () => {
    const text = [
      'before',
      '<!-- generated:sample:start (pnpm nx run chat:generate-kernel-routing) -->',
      'old',
      '<!-- generated:sample:end -->',
      'after',
    ].join('\n');
    const written = writeGeneratedRegion(text, 'sample', 'new');

    expect(readGeneratedRegion(written, 'sample')).toBe('new');
    expect(written.startsWith('before\n')).toBe(true);
    expect(written.endsWith('\nafter')).toBe(true);
    expect(() => writeGeneratedRegion('no markers', 'sample', 'new')).toThrow('no generated sample region');
  });

  it('should compare tables without the padding a formatter adds', () => {
    expect(normalizeMarkdownTables('| a   | b |\n| --- | ------ |\n| `x\\|y` | z |')).toBe(
      normalizeMarkdownTables('| a | b |\n| --- | --- |\n| `x\\|y` | z |'),
    );
  });
});
