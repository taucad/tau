import { REVISION } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

// Installed r184 capability omitted by @types/three.
type InstancingBackend = { capabilities: { getUniformBufferLimit: () => number } };

/**
 * Feed every instanced mesh's matrices as vertex attributes.
 *
 * R184 puts up to a uniform block of matrices (1,024) in a uniform buffer and writes that buffer's own id into the
 * shader, so each batch of a model compiles and links a program of its own, and links another whenever its render
 * object is rebuilt. As attributes the shaders are the same text, and every batch of one material shares one program.
 * Only instanced meshes and three's range node, which the viewer does not use, ask for this limit.
 *
 * @param renderer - Initialized renderer before its first render.
 * @internal
 */
export function installInstanceAttributes(renderer: WebGPURenderer): void {
  if (REVISION !== '184') {
    throw new Error('Requalify the instance attribute adaptation for this Three revision');
  }
  const { capabilities } = renderer.backend as unknown as InstancingBackend;
  capabilities.getUniformBufferLimit = () => 0;
}
