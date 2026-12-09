import type { UIToolInvocation } from 'ai';
import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type { toolName } from '#constants/tool.constants.js';
import type { MyToolPart } from '#types/message.types.js';
import type { MyTools, ToolInvocation, ToolName, UiToolsOf } from '#types/tool.types.js';
import type { uiMessageTools } from '#schemas/tool-input.registry.js';
import { readFileInputSchema } from '#schemas/tools/read-file.tool.schema.js';
import type { readFileOutputSchema } from '#schemas/tools/read-file.tool.schema.js';
import type { editFileInputSchema, editFileOutputSchema } from '#schemas/tools/edit-file.tool.schema.js';

type Registry = typeof uiMessageTools;
type ReadFile = typeof toolName.readFile;

// One schema change: read_file's input gains a required field.
const changedReadFileInputSchema = readFileInputSchema.extend({ encoding: z.enum(['utf8', 'base64']) });
type ChangedRegistry = Omit<Registry, ReadFile> & {
  readonly read_file: { inputSchema: typeof changedReadFileInputSchema; outputSchema: typeof readFileOutputSchema };
};
type ChangedInvocation = UIToolInvocation<UiToolsOf<ChangedRegistry>[ReadFile]>;
type InputOf<Invocation extends { state: string }> = Extract<
  Invocation,
  { state: 'input-available'; input: unknown }
>['input'];

describe('MyTools derives from uiMessageTools (TPI-10)', () => {
  it('has exactly one entry per static tool name', () => {
    expectTypeOf<keyof MyTools>().toEqualTypeOf<ToolName>();
    expectTypeOf<keyof MyTools>().toEqualTypeOf<keyof Registry>();
  });

  it('types each part from its registered schemas', () => {
    expectTypeOf<MyTools['edit_file']['input']>().toEqualTypeOf<z.output<typeof editFileInputSchema>>();
    expectTypeOf<MyTools['edit_file']['output']>().toEqualTypeOf<z.output<typeof editFileOutputSchema>>();
    expectTypeOf<InputOf<ToolInvocation<ReadFile>>>().toEqualTypeOf<z.output<typeof readFileInputSchema>>();
    expectTypeOf<Extract<MyToolPart, { type: 'tool-read_file'; state: 'input-available' }>['input']>().toEqualTypeOf<
      z.output<typeof readFileInputSchema>
    >();
  });

  it('changes the invocation type when one schema changes', () => {
    expectTypeOf<InputOf<ChangedInvocation>>().toEqualTypeOf<z.output<typeof changedReadFileInputSchema>>();
    expectTypeOf<InputOf<ChangedInvocation>['encoding']>().toEqualTypeOf<'utf8' | 'base64'>();
    expectTypeOf<ChangedInvocation>().not.toEqualTypeOf<ToolInvocation<ReadFile>>();
    expectTypeOf<InputOf<ToolInvocation<ReadFile>>>().not.toHaveProperty('encoding');
  });
});
