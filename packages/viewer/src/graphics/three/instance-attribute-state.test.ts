// @vitest-environment node
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVISION } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { installInstanceAttributes } from '#graphics/three/instance-attribute-state.js';

it('should leave no instanced mesh small enough for a uniform block', () => {
  const capabilities = { getUniformBufferLimit: () => 65_536 };
  installInstanceAttributes({ backend: { capabilities } } as unknown as WebGPURenderer);
  expect(capabilities.getUniformBufferLimit()).toBe(0);
});

it('should require requalification when Three changes how it feeds instance matrices', () => {
  expect(REVISION).toBe('184');
  const source = join(dirname(fileURLToPath(import.meta.resolve('three'))), '..', 'src/nodes/accessors');
  expect(
    createHash('sha256')
      .update(readFileSync(join(source, 'InstanceNode.js')))
      .digest('hex'),
  ).toBe('cdb79723d1ade01fe959ef1bd8f39579613be43e208af50efaad95cc2d392f21');
});
