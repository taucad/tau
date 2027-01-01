import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as entry from '#index.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('@taucad/python-kernel-core', () => {
  it('exports the backend-neutral Python kernel helpers and no plugin', () => {
    expect(entry).not.toHaveProperty('plugin');
    expect(Object.keys(entry).toSorted()).toEqual([
      'PythonWorkerError',
      'bindPythonKernel',
      'createPythonSeal',
      'createPythonSession',
      'createPythonWorkspaceMirror',
      'declarePythonParameters',
      'definePythonKernelAdopter',
      'pyprojectPath',
      'pythonArtifactSchema',
      'pythonClosureSchema',
      'pythonIssueSchema',
      'pythonKernelModules',
      'pythonKernelOptionsSchema',
      'pythonLaunchSet',
      'pythonLibraryVersionMismatches',
      'pythonOptionsFromClosure',
      'pythonParameterReadingSchema',
      'pythonProtocolVersion',
      'pythonReadySchema',
      'pythonResponseSchema',
      'pythonSupportModules',
      'readPythonParameters',
    ]);
  });

  it('lists exactly the modules the package ships', () => {
    const shipped = ['tau_kernel', 'taucad']
      .flatMap((folder) => readdirSync(join(packageRoot, 'python', folder)).map((name) => `${folder}/${name}`))
      .filter((path) => path.endsWith('.py'))
      .toSorted();

    expect([...entry.pythonKernelModules].toSorted()).toEqual(shipped);
  });
});
