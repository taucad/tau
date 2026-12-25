import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { ModelAttemptId } from '@taucad/project-core/model-attempt-id';
import type { ParameterRequestId } from '@taucad/project-core/parameter-request-id';
import type { MeasurementId } from '@taucad/project-core/measurement-id';
import type { AskId } from '#schemas/ask-id.js';
import type { UsageData } from '#schemas/message-data.schema.js';
import type { Ask } from '#schemas/questions.schema.js';
import type { viewPatchSchema } from '#schemas/tools/arrange-workbench.parts.js';
import type { ApplyParameterOperationInput } from '#schemas/tools/parameter.tool.schema.js';

type PinnedMeasurement = NonNullable<z.infer<typeof viewPatchSchema>['measurements']>[number];

/* Each of these files also holds an exempt field of the same name, so the branded-id rule cannot tell when one of
 * these becomes plain text again. */
describe('ids that share a name with an exempt field', () => {
  it('should keep each one its kind, never a plain string', () => {
    expectTypeOf<NonNullable<UsageData['attemptId']>>().toEqualTypeOf<ModelAttemptId>();
    expectTypeOf<Ask['id']>().toEqualTypeOf<AskId>();
    expectTypeOf<PinnedMeasurement['id']>().toEqualTypeOf<MeasurementId>();
    expectTypeOf<ApplyParameterOperationInput['requestId']>().toEqualTypeOf<ParameterRequestId>();
    expectTypeOf<string>().not.toExtend<
      | NonNullable<UsageData['attemptId']>
      | Ask['id']
      | PinnedMeasurement['id']
      | ApplyParameterOperationInput['requestId']
    >();
  });
});
