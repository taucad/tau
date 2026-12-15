// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { OmegaAdapterRefusal } from '#omega-adapter.js';
import { OmegaWorkerError } from '#omega-worker-error.js';
import { omegaIssuesFrom, omegaKernel } from '#omega.kernel.js';

describe('omegaKernel', () => {
  it('should offer the field view and a GLB export', () => {
    const kernel = omegaKernel();

    expect(Object.keys(kernel.views)).toEqual(['field']);
    expect(kernel.views.field).toMatchObject({ mimeType: 'model/vnd.tau.field+json' });
    expect(Object.keys(kernel.exports)).toEqual(['glb']);
  });
});

describe('omegaIssuesFrom', () => {
  it('should map a located GSL syntax error to a compilation issue and keep the worker code', () => {
    const issues = omegaIssuesFrom(
      new OmegaWorkerError([
        {
          message: 'unexpected token ";" (expected ")")',
          code: 'OMEGA_SYNTAX_ERROR',
          type: 'syntax',
          severity: 'error',
          location: { fileName: 'main.gsl', startLineNumber: 3, startColumn: 16, endLineNumber: 3, endColumn: 17 },
        },
      ]),
    );

    expect(issues).toEqual([
      {
        message: 'unexpected token ";" (expected ")")',
        code: 'RUNTIME',
        type: 'compilation',
        severity: 'error',
        location: { fileName: 'main.gsl', startLineNumber: 3, startColumn: 16, endLineNumber: 3, endColumn: 17 },
        details: {
          producer: { kernel: 'omega', engine: 'omega-core' },
          workerCode: 'OMEGA_SYNTAX_ERROR',
          workerType: 'syntax',
        },
      },
    ]);
  });

  it('should keep the GSL package of an error inside an imported package', () => {
    const [issue] = omegaIssuesFrom(
      new OmegaWorkerError([
        { message: 'boom', code: 'OMEGA_COMPILE_ERROR', type: 'compilation', severity: 'error', package: 'lattice' },
      ]),
    );

    expect(issue).toMatchObject({ type: 'compilation', details: { package: 'lattice' } });
  });

  it('should map a missing capability to the provider-neutral code', () => {
    const [issue] = omegaIssuesFrom(
      new OmegaWorkerError([
        { message: 'no mesher', code: 'OMEGA_CAPABILITY_MISSING', type: 'kernel', severity: 'error' },
      ]),
    );

    expect(issue).toMatchObject({ code: 'KERNEL_CAPABILITY_MISSING', type: 'kernel' });
  });

  it('should report a reserved feature as an unsupported representation at the entry', () => {
    const [issue] = omegaIssuesFrom(
      new OmegaAdapterRefusal('The model reads the clock.', 'reserved-feature', ['time']),
      'main.gsl',
    );

    expect(issue).toMatchObject({
      code: 'REPRESENTATION_UNSUPPORTED',
      type: 'kernel',
      severity: 'error',
      location: { fileName: 'main.gsl', startLineNumber: 1, startColumn: 1 },
      details: { reason: 'reserved-feature', requires: ['time'] },
    });
  });

  it('should report any other failure as a runtime issue', () => {
    expect(omegaIssuesFrom(new Error('Omega GSL exited (42).'), 'main.gsl')).toMatchObject([
      { code: 'RUNTIME', type: 'runtime', severity: 'error', message: 'Omega GSL exited (42).' },
    ]);
    expect(omegaIssuesFrom('text')).toMatchObject([{ message: 'text' }]);
  });
});
