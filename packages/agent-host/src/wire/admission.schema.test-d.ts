import { describe, expectTypeOf, it } from 'vitest';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { AgentChannelModel } from '#wire/admission.schema.js';

/* The branded-id rule exempts an external agent's `id` in the same file, so this holds the model's to its kind. */
describe('AgentChannelModel', () => {
  it('should name its model by a route id, never a plain string', () => {
    expectTypeOf<AgentChannelModel['id']>().toEqualTypeOf<ModelRouteId>();
    expectTypeOf<string>().not.toExtend<AgentChannelModel['id']>();
  });
});
