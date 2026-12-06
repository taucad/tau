/**
 * Type tests for the renderer map (TPI-6, TPI-2): a registered tool without a renderer is a type error, a renderer of
 * the wrong tool is a type error, and a card takes only the part the gate admitted.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { ToolInvocation, ToolName } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type {
  ToolPartRenderer,
  ToolPartRenderers,
  toolPartRenderers,
} from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';

declare const grep: ToolPartRenderer<'grep'>;
declare const readFile: ToolPartRenderer<'read_file'>;
declare const renderers: ToolPartRenderers;

describe('toolPartRenderers', () => {
  it('has a renderer for every registered tool', () => {
    expectTypeOf<keyof typeof toolPartRenderers>().toEqualTypeOf<ToolName>();
  });

  it('is a type error when a registered tool has no renderer', () => {
    const { grep: _omitted, ...missingOne } = renderers;
    // @ts-expect-error -- `grep` is a registered tool, so a map without its renderer does not satisfy the map's type.
    missingOne satisfies ToolPartRenderers;
  });

  it("is a type error when a tool's entry renders another tool", () => {
    // @ts-expect-error -- a `read_file` card cannot render a `grep` part.
    ({ ...renderers, grep: readFile }) satisfies ToolPartRenderers;
    ({ ...renderers, grep }) satisfies ToolPartRenderers;
  });

  it('takes only an admitted part: a raw part is not one', () => {
    expectTypeOf<ToolInvocation<'grep'>>().not.toExtend<AdmittedToolPart<'grep'>>();
    expectTypeOf<AdmittedToolPart<'grep'>>().toExtend<ToolInvocation<'grep'>>();
    expectTypeOf<Parameters<typeof grep>[0]['part']>().toEqualTypeOf<AdmittedToolPart<'grep'>>();
  });
});
