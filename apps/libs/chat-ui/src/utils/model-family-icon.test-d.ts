import { expectTypeOf, test } from 'vitest';
import type { ModelFamily } from '@taucad/chat';
import type { IconId } from '@taucad/ui-kit/icons/svg-icon';

test('model-family-icon types', () => {
  // Every model family resolves to a renderable icon: a family that lands without a matching sprite or alias fails
  // here instead of rendering an empty `<use href="...#newid">`.
  expectTypeOf<ModelFamily>().toExtend<IconId>();
});
