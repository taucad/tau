import { describe, expect, it } from 'vitest';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { formatGitReference, parseGitReference } from '#git-reference.js';
import { formatShareUrl, parseShareUrl } from '#locator.js';

const version = '0123456789abcdef0123456789abcdef01234567';
const place = { host: 'github', repositoryId: 42 } as const;
const projectId = projectIdSchema.parse('proj_0123456789abcdefghijk');
const tauVersion = version.slice(0, 32).repeat(2);

describe('git references', () => {
  it.each(['', 'birdhouse', 'parts/Größe 10/~a.b'])('should give back the folder %j it was written with', (root) => {
    const reference = formatGitReference({ place, version, root });
    expect(parseGitReference(reference)).toEqual({ place, version, root });
    const url = new URL(formatShareUrl({ origin: 'https://tau.new', locator: { providerId: 'git', reference } }));
    expect(parseShareUrl({ slug: url.pathname.slice('/s/'.length), fragment: url.hash }).locator).toEqual({
      providerId: 'git',
      reference,
    });
  });

  it('should keep the repository root readable', () => {
    expect(formatGitReference({ place, version, root: '' })).toBe(`github-42.${version}`);
  });

  it.each(['', 'birdhouse'])('should name a version of a project in Tau, with the folder %j', (root) => {
    const inTau = { place: { host: 'tau', projectId }, version: tauVersion, root } as const;
    const reference = formatGitReference(inTau);
    expect(reference.startsWith(`tau-${projectId}.${tauVersion}`)).toBe(true);
    expect(parseGitReference(reference)).toEqual(inTau);
  });

  it.each([
    ['a shortened version', `github-42.${version.slice(1)}`],
    ['an uppercase version', `github-42.${version.toUpperCase()}`],
    ['a branch', 'github-42.main'],
    ['an unknown place', `gitlab-42.${version}`],
    ['a padded id', `github-042.${version}`],
    ['an id past what a number holds', `github-9999999999999999.${version}`],
    ['an empty folder', `github-42.${version}.`],
    ['a folder above the repository', `github-42.${version}.Li4vYQ`],
    ['a second spelling of a folder', `github-42.${version}.YR`],
    ['the long name of a version on GitHub', `github-42.${tauVersion}`],
    ['the short name of a version in Tau', `tau-${projectId}.${version}`],
    ['a project id Tau does not make', `tau-proj_1.${tauVersion}`],
    ['more parts', `github-42.${version}.YQ.YQ`],
  ])('should refuse %s', (_name, reference) => {
    expect(() => parseGitReference(reference)).toThrow(expect.objectContaining({ code: 'SHARE_LOCATOR_INVALID' }));
  });
});
