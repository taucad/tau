// @vitest-environment node
/*
 * The Omega kernel against its real worker: the compile-only executable, prepared into a sealed closure from the
 * seed and launched inside the native sandbox, driven through the public runtime client.
 */
/* eslint-disable @typescript-eslint/naming-convention -- uniform slot names (omega_p_<slider>) are WGSL identifiers. */
import { createHash } from 'node:crypto';

import { createTestRuntimeClient } from '@taucad/runtime-testing';
import { installFetchTripwire } from '@taucad/runtime-testing/preparation';
import { defineRuntime } from '@taucad/runtime/worker';
import { assert, beforeAll, describe, expect, it } from 'vitest';

import { fieldMimeType, omega } from '#index.js';
import type { OmegaFieldProgram } from '#index.js';
import {
  blendSource,
  nameErrorSource,
  noReturnSource,
  partsSource,
  syntaxErrorSource,
  timeSource,
} from '#omega-models.fixture.js';
import { nativeKernelOptions, nativeWorkerAvailable } from '#omega-native.fixture.js';

// The kernel runs from a closure already on disk: no request may leave this file.
beforeAll(() => installFetchTripwire());

const runtime = defineRuntime({
  plugins: [omega({ kernels: { default: { closure: nativeKernelOptions, requestTimeout: 60_000 } } })],
});

const files = {
  'blend.gsl': blendSource,
  'parts.gsl': partsSource,
  'syntax.gsl': syntaxErrorSource,
  'name.gsl': nameErrorSource,
  'empty.gsl': noReturnSource,
  'time.gsl': timeSource,
};

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe.runIf(nativeWorkerAvailable)('Omega native kernel', () => {
  const makeClient = () => createTestRuntimeClient({ runtime, files });
  type Client = ReturnType<typeof makeClient>;

  const withClient = async <Result>(run: (client: Client) => Promise<Result>): Promise<Result> => {
    const client = makeClient();
    try {
      return await run(client);
    } finally {
      await client.shutdown();
    }
  };

  const renderField = async (client: Client, path: keyof typeof files, parameters?: Record<string, unknown>) => {
    const document = client.open({
      source: { path },
      watch: false,
      ...(parameters === undefined ? {} : { parameters }),
    });
    const view = document.view('field');
    try {
      const outcome = await view.rendering();
      assert.ok(!outcome.superseded, 'the rendering was superseded');
      return outcome.rendering;
    } finally {
      view.close();
      document.close();
    }
  };

  const envelopeOf = (rendering: Awaited<ReturnType<typeof renderField>>): OmegaFieldProgram => {
    assert.ok(rendering.success, JSON.stringify(rendering.issues));
    expect(rendering.artifact.mimeType).toBe(fieldMimeType);
    assert.ok(typeof rendering.artifact.content === 'string');
    return JSON.parse(rendering.artifact.content) as OmegaFieldProgram;
  };

  it('should describe @range sliders as a JSON Schema with defaults', async () => {
    await withClient(async (client) => {
      const description = await client.describe({ source: { path: 'blend.gsl' } });

      assert.ok(description.success, JSON.stringify(description));
      expect(description.parameters.defaults).toEqual({ blend: 0.35, radius: 1.3 });
      expect(description.parameters.schema).toMatchObject({
        type: 'object',
        properties: {
          blend: { type: 'double', default: 0.35, minimum: 0.05, maximum: 0.8 },
          radius: { type: 'double', default: 1.3, minimum: 0.8, maximum: 2 },
        },
      });
    });
  }, 60_000);

  it('should render the field envelope with stable slot names and the contract hash', async () => {
    await withClient(async (client) => {
      const envelope = envelopeOf(await renderField(client, 'blend.gsl'));

      expect(envelope.version).toBe(0);
      expect(envelope.module.entries).toMatchObject({ field: 'omega_field' });
      expect(envelope.module.code).toContain('fn omega_field(');
      expect(envelope.module.code).not.toMatch(/gsl_param_\d+_\d+/u);
      expect(envelope.uniforms.members.map(({ name }) => name)).toEqual(['omega_p_blend', 'omega_p_radius']);
      expect(envelope.uniforms.values).toEqual({ omega_p_blend: 0.35, omega_p_radius: 1.3 });
      expect(envelope.module.hash).toBe(
        `sha256:${sha256(
          [
            'tau.field/0',
            envelope.module.code,
            JSON.stringify(envelope.module.entries),
            JSON.stringify(envelope.uniforms.members),
          ].join('\0'),
        )}`,
      );
      expect(envelope.bounds.min).toEqual([-4, -4, -4]);
      expect(envelope.bounds.max).toEqual([4, 4, 4]);
      expect(envelope.distance).toMatchObject({ quality: 'unknown', stepScale: 0.7 });
    });
  }, 60_000);

  it('should change only the uniform values when a slider moves', async () => {
    await withClient(async (client) => {
      const initial = envelopeOf(await renderField(client, 'blend.gsl'));
      const moved = envelopeOf(await renderField(client, 'blend.gsl', { blend: 0.6 }));
      const outOfRange = await renderField(client, 'blend.gsl', { radius: 99 });
      // 0.29 / 0.01 is 28.999999999999996 in binary floating point; a step is not a divisibility rule.
      const offGrid = envelopeOf(await renderField(client, 'blend.gsl', { blend: 0.29 }));
      const betweenSteps = envelopeOf(await renderField(client, 'parts.gsl', { radius: 8.5 }));

      expect(moved.module.hash).toBe(initial.module.hash);
      expect(moved.uniforms.values).toEqual({ omega_p_blend: 0.6, omega_p_radius: 1.3 });
      expect(moved.uniforms.hash).not.toBe(initial.uniforms.hash);
      // The runtime checks parameters against the described schema before the kernel sees them.
      assert.ok(!outOfRange.success);
      expect(outOfRange.issues[0]).toMatchObject({ code: 'INVALID_SCHEMA', severity: 'error' });
      expect(offGrid.uniforms.values).toMatchObject({ omega_p_blend: 0.29 });
      expect(betweenSteps.uniforms.values).toEqual({ omega_p_radius: 8.5 });
    });
  }, 60_000);

  it('should fold named bodies into one part and say so', async () => {
    await withClient(async (client) => {
      const rendering = await renderField(client, 'parts.gsl');
      const envelope = envelopeOf(rendering);

      // Contract v0 reserves per-part entries: the bodies fold into one part and a note names them.
      expect(envelope.parts).toEqual([{ id: 'model', name: 'parts.gsl' }]);
      expect(envelope.requires).toEqual([]);
      expect(envelope.module.entries).toMatchObject({ field: 'omega_field', material: 'omega_material' });
      expect(rendering.issues.map(({ severity }) => severity)).not.toContain('error');
      expect(rendering.issues.map(({ message }) => message).join('\n')).toMatch(/2 bodies \(plate, ball\)/u);
    });
  }, 60_000);

  it.each([
    { path: 'syntax.gsl', line: 3, column: 16, message: /unexpected token/u },
    { path: 'name.gsl', line: 3, column: 15, message: /undefined identifier: missing/u },
  ] as const)(
    'should report $path as a compilation issue at its source position',
    async ({ path, line, column, message }) => {
      await withClient(async (client) => {
        const rendering = await renderField(client, path);

        assert.ok(!rendering.success);
        expect(rendering.issues).toHaveLength(1);
        expect(rendering.issues[0]).toMatchObject({
          type: 'compilation',
          severity: 'error',
          location: { fileName: path, startLineNumber: line, startColumn: column },
        });
        expect(rendering.issues[0]?.message).toMatch(message);
      });
    },
    60_000,
  );

  it('should fail a model with no return without a position', async () => {
    await withClient(async (client) => {
      const rendering = await renderField(client, 'empty.gsl');

      assert.ok(!rendering.success);
      expect(rendering.issues[0]).toMatchObject({ type: 'compilation', severity: 'error' });
    });
  }, 60_000);

  it('should refuse a model that reads the clock, naming the reserved feature', async () => {
    await withClient(async (client) => {
      const rendering = await renderField(client, 'time.gsl');

      assert.ok(!rendering.success);
      expect(rendering.issues[0]).toMatchObject({ severity: 'error', code: 'REPRESENTATION_UNSUPPORTED' });
      expect(rendering.issues[0]?.message).toMatch(/time/u);
    });
  }, 60_000);

  it('should offer no mesh export from the compile-only worker', async () => {
    await withClient(async (client) => {
      const document = client.open({ source: { path: 'blend.gsl' }, watch: false });
      try {
        const evaluated = await document.evaluation();
        assert.ok(!evaluated.superseded && evaluated.evaluation.success);
        expect(evaluated.evaluation.views.map(({ id }) => id)).toEqual(['field']);
        expect(evaluated.evaluation.exports).toEqual([]);
      } finally {
        document.close();
      }
    });
  }, 60_000);

  it('should keep one worker warm across models and recover after a failed compile', async () => {
    await withClient(async (client) => {
      const first = envelopeOf(await renderField(client, 'blend.gsl'));
      const failed = await renderField(client, 'syntax.gsl');
      const again = envelopeOf(await renderField(client, 'blend.gsl'));

      expect(failed.success).toBe(false);
      expect(again.module.hash).toBe(first.module.hash);
    });
  }, 60_000);
});
