import type { FieldProgram, FieldUniformValue } from '@taucad/field-core';
import type { FieldPreview } from '#machines/graphics.machine.js';

/**
 * The slot values the presenter on screen should hold: the preview's while a drag on the artifact it shows is under
 * way, otherwise the values of the program it last adopted. A presenter kept on screen while another module compiles,
 * or after the GPU refused it, keeps its own committed values once its preview ends.
 *
 * @param state - The presenter's module, the requested program, the program the presenter last adopted, the preview
 *   and the requested artifact's key.
 * @returns The values to write, or `undefined` when the presenter has adopted nothing yet.
 */
export const fieldValuesOnScreen = ({
  moduleHash,
  program,
  adopted,
  preview,
  artifactKey,
}: Readonly<{
  moduleHash: string;
  program: FieldProgram;
  adopted: FieldProgram | undefined;
  preview: FieldPreview | undefined;
  artifactKey: string | undefined;
}>): Readonly<Record<string, FieldUniformValue>> | undefined => {
  if (moduleHash === program.module.hash) {
    return preview !== undefined && preview.key === artifactKey ? preview.values : program.uniforms.values;
  }
  return adopted?.module.hash === moduleHash ? adopted.uniforms.values : undefined;
};
