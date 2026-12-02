/** Fetch independently assembled candidates through the existing GitHub digest/provenance admission. */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseDesktopArtifactManifest } from '#shared/desktop-release.js';
import type { DesktopArtifactManifest } from '#shared/desktop-release.js';
// oxlint-disable-next-line no-restricted-imports -- Shared qualification transport validates the exact admitted artifact bytes.
import { verifyQualificationMirrorObject } from './qualification-mirror.mjs';
// oxlint-disable-next-line no-restricted-imports -- Carry authenticated candidate provenance into source admission.
import { fetchInstallerCandidate } from './fetch-desktop-installer-candidate.mjs';
// oxlint-disable-next-line no-restricted-imports -- The binding owns which modes may test an ancestor source.
import { usesQualificationBinding } from './qualification-binding.mjs';

export type QualificationCandidateInput = {
  manifest: DesktopArtifactManifest;
  artifactDirectory: string;
  runId: string;
};

/** Refuse unsupported consumer runs before observing the host or creating qualification state. */
export const assertQualificationConsumerScope = (options: {
  kind: 'ci' | 'vm';
  route: string;
  scope: string | undefined;
  channel: string;
}): void => {
  if (options.kind !== 'vm') {
    return;
  }
  const expected =
    options.route === 'windows-nsis'
      ? 'windows'
      : options.route.startsWith('macos-')
        ? 'macos'
        : options.route === 'linux-apt' || options.route === 'linux-appimage'
          ? 'linux'
          : undefined;
  // D-H5: clean-host evidence comes from its own platform scope, on staging or production.
  if (!expected || options.scope !== expected || !['staging', 'production'].includes(options.channel)) {
    throw new Error('Consumer acceptance requires its own platform scope on staging or production');
  }
};

/**
 * The Mac, Windows and Linux platform scopes (CI and clean-host, staging and production) may test trusted ancestors;
 * their publication additionally authenticates a source/harness binding. All-platform runs retain exact-source
 * admission.
 */
export const assertQualificationSource = (options: {
  sourceCommit: string;
  workflowCommit: string;
  scope: string;
  channel: string;
  kind: 'ci' | 'vm';
}): void => {
  if (
    !/^[a-f\d]{40}$/u.test(options.sourceCommit) ||
    !/^[a-f\d]{40}$/u.test(options.workflowCommit) ||
    !['ci', 'vm'].includes(options.kind) ||
    !['all', 'linux', 'macos', 'windows'].includes(options.scope) ||
    !['staging', 'production'].includes(options.channel)
  ) {
    throw new Error('Invalid qualification source scope/channel');
  }
  if (
    !usesQualificationBinding(options.scope, options.channel, options.kind) &&
    options.sourceCommit !== options.workflowCommit
  ) {
    throw new Error('Qualification requires the workflow exact source');
  }
  execFileSync('git', ['merge-base', '--is-ancestor', options.sourceCommit, options.workflowCommit]);
};

/** Fetch signed candidates at trusted main ancestors without confusing tested source with harness source. */
export const fetchQualificationCandidates = async (options: {
  runIds: readonly [string, string, string];
  directory: string;
  sourceCommit: string;
  scope: string;
  kind: 'ci' | 'vm';
}): Promise<readonly [QualificationCandidateInput, QualificationCandidateInput, QualificationCandidateInput]> => {
  /* PROBE BRANCH ONLY: one candidate stands for A, B and C; the diagnostic stops after A's first render. */
  if (process.env['TAU_QUALIFICATION_DIAGNOSTIC'] === '1' && new Set(options.runIds).size === 1) {
    const only = await fetchInstallerCandidate({
      runId: options.runIds[0],
      workflowCommit: options.sourceCommit,
      scope: options.scope,
      directory: resolve(options.directory, 'a'),
    });
    void only;
    const manifest = parseDesktopArtifactManifest(
      JSON.parse(await readFile(join(resolve(options.directory, 'a'), 'desktop-artifacts.json'), 'utf8')),
    );
    const a = { manifest, artifactDirectory: resolve(options.directory, 'a'), runId: options.runIds[0] };
    return [a, a, a];
  }
  if (!/^[a-f\d]{40}$/u.test(options.sourceCommit) || new Set(options.runIds).size !== 3) {
    throw new Error('Qualification requires exact source and three distinct candidate runs');
  }
  const fetchOne = async (runId: string, stage: string): Promise<QualificationCandidateInput> => {
    if (!/^[1-9]\d*$/u.test(runId)) {
      throw new Error('Invalid candidate run ID');
    }
    const artifactDirectory = resolve(options.directory, stage);
    const provenance = await fetchInstallerCandidate({
      runId,
      workflowCommit: options.sourceCommit,
      scope: options.scope,
      directory: artifactDirectory,
    });
    const manifest = parseDesktopArtifactManifest(
      JSON.parse(await readFile(join(artifactDirectory, 'desktop-artifacts.json'), 'utf8')),
    );
    execFileSync('git', ['merge-base', '--is-ancestor', manifest.sourceCommit, options.sourceCommit]);
    if (usesQualificationBinding(options.scope, manifest.channel, options.kind)) {
      execFileSync('git', ['merge-base', '--is-ancestor', manifest.sourceCommit, provenance.workflowCommit]);
    }
    for (const artifact of manifest.artifacts) {
      // oxlint-disable-next-line no-await-in-loop -- Hash large candidate payloads sequentially to bound memory.
      await verifyQualificationMirrorObject({
        path: join(artifactDirectory, artifact.name),
        sha256: artifact.sha256,
        size: artifact.size,
        contentType: 'application/octet-stream',
      });
    }
    return { manifest, artifactDirectory, runId };
  };
  const a = await fetchOne(options.runIds[0], 'a');
  const b = await fetchOne(options.runIds[1], 'b');
  const c = await fetchOne(options.runIds[2], 'c');
  assertQualificationSource({
    sourceCommit: c.manifest.sourceCommit,
    workflowCommit: options.sourceCommit,
    scope: options.scope,
    channel: c.manifest.channel,
    kind: options.kind,
  });
  execFileSync('git', ['merge-base', '--is-ancestor', a.manifest.sourceCommit, c.manifest.sourceCommit]);
  execFileSync('git', ['merge-base', '--is-ancestor', b.manifest.sourceCommit, c.manifest.sourceCommit]);
  const numeric = (version: string) => version.split('.').reduce((total, part) => total * 100 + Number(part), 0);
  if (
    a.manifest.channel !== c.manifest.channel ||
    b.manifest.channel !== c.manifest.channel ||
    numeric(a.manifest.version) >= numeric(b.manifest.version) ||
    numeric(b.manifest.version) >= numeric(c.manifest.version)
  ) {
    throw new Error('Qualification chain must increase within one channel and end at the admitted candidate source');
  }
  return [a, b, c];
};
