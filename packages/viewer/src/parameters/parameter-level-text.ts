import type { ParameterLevel } from '#parameters/rjsf-context.js';

/** Why the view can, or cannot, follow a parameter, for someone who draws parts and does not know the kernel. */
const reasonText: Readonly<Record<string, string>> = {
  'transform-only': 'It only moves parts, so the view can move them as you drag. The model is rebuilt when you let go.',
  lifted: 'Tau knows how the faces follow this value, so the view can too. The model is rebuilt when you let go.',
  'no-rule': 'The model uses it in a step that Tau cannot preview yet.',
  anchors: 'Tau can only estimate the shape between two rebuilds.',
  count: 'It sets how many of something there are, so faces can appear or disappear.',
  equality: 'The model checks it for an exact value, so a change can switch to a different shape.',
  rounding: 'The model rounds it, so the shape changes in steps.',
  toggle: 'It switches between shapes, so faces can appear or disappear.',
  text: 'It is text, which has no values in between to preview.',
  escape: 'The model uses it in code that Tau cannot follow.',
  'geometry-read': 'The model measures the finished shape to use it, so the shape has to be built first.',
  'unstable-structure': 'A small change can add or remove faces.',
  'program-too-large': 'The model has too much detail to preview without a rebuild.',
  'trace-diverged': 'The quick preview did not match the built model, so Tau does not use it.',
  'check-failed': 'The quick preview did not pass its check against the built model, so Tau does not use it.',
  'unused-at-base': 'Nothing in the model uses it at the current values. A rebuild finds out if that changes.',
  'opted-out': 'The model asks for a rebuild on every change.',
  'no-trace': 'Tau has no quick preview for this model.',
  'no-guard': 'Tau cannot tell when faces would meet or disappear, so it rebuilds to be safe.',
  'parity-unavailable': 'Tau could not check a quick preview of this model, so it does not use one.',
};

/**
 * A parameter's level in words.
 *
 * @param level - The level and its reason code.
 * @returns Whether the view follows a drag at once, that as a title, and why; never the code.
 */
export const describeParameterLevel = ({
  level,
  reason,
}: ParameterLevel): Readonly<{ isInstant: boolean; title: string; why: string }> => {
  const isInstant = level === 'pose' || level === 'exact';
  return {
    isInstant,
    title: isInstant ? 'Updates instantly while dragging' : 'Rebuilds the model',
    why:
      reasonText[reason] ??
      (isInstant ? 'The model is rebuilt when you let go.' : 'Tau cannot preview it without a rebuild.'),
  };
};
