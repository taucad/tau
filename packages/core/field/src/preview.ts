import type { FieldProgram, FieldUniform, FieldUniformValue } from '#field-program.js';
import { fieldUniformComponents } from '#layout.js';

/**
 * Which lane a parameter change takes: a uniform write, with the complete slot values to write, or a kernel run,
 * naming the pointers that need one.
 * @public
 */
export type FieldPreviewPlan =
  | Readonly<{ lane: 'uniforms'; values: Readonly<Record<string, FieldUniformValue>> }>
  | Readonly<{ lane: 'evaluate'; structural: readonly string[] }>;

/** The slot value for a parameter value, or undefined when the value cannot be written without the kernel. */
const slotValue = (member: FieldUniform, value: unknown): FieldUniformValue | undefined => {
  if (member.type === 'bool') {
    return typeof value === 'boolean' ? value : undefined;
  }
  const components = fieldUniformComponents(member.type);
  if (components > 1) {
    return Array.isArray(value) &&
      value.length === components &&
      value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      ? (value as number[]).map((entry) => entry * member.scale)
      : undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const scaled = value * member.scale;
  if (member.type === 'f32') {
    return scaled;
  }
  return Number.isInteger(scaled) && (member.type === 'i32' || scaled >= 0) ? scaled : undefined;
};

/**
 * Plan a preview sample. `parameters` holds the changed parameters, keyed by JSON pointer, in each parameter's
 * declared unit. When every changed pointer has a slot and every value is a number, boolean or numeric vector the
 * slot can hold, the answer is the uniform lane with every slot's value; otherwise the evaluate lane, listing the
 * pointers that need a kernel run. Unit-bearing text such as `"20 in"` always takes the evaluate lane, so the
 * worker stays the only place units are converted. Pure.
 * @public
 */
export function planFieldPreview(
  program: FieldProgram,
  parameters: Readonly<Record<string, unknown>>,
): FieldPreviewPlan {
  const values: Record<string, FieldUniformValue> = { ...program.uniforms.values };
  const structural: string[] = [];
  for (const [pointer, value] of Object.entries(parameters)) {
    const slots = program.uniforms.members.filter((member) => member.pointer === pointer);
    const written = slots.map((member) => [member.name, slotValue(member, value)] as const);
    if (slots.length === 0 || written.some(([, slot]) => slot === undefined)) {
      structural.push(pointer);
      continue;
    }
    for (const [name, slot] of written) {
      values[name] = slot!;
    }
  }
  return structural.length > 0 ? { lane: 'evaluate', structural } : { lane: 'uniforms', values };
}
