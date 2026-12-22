/**
 * Whether a value is one of a closed set, narrowing it to the set's union: the check that turns text from a control, a
 * URL or storage into `LanguageId`, without a cast.
 *
 * Inside a Zod schema use `z.enum(values)` instead.
 *
 * @param values - The set, such as the `as const` array its union is read from.
 * @param value - The value to check. Anything but a string is not in the set.
 * @returns `true` when `values` holds `value`.
 *
 * @example <caption>A picker's text becomes its closed set's type</caption>
 * ```typescript
 * import { isOneOf } from '@taucad/utils/one-of';
 *
 * const languageIds = ['typescript', 'python', 'none'] as const;
 * const chosen = ['python', 'cobol'].filter((value) => isOneOf(languageIds, value)); // ['python']
 * ```
 *
 * @public
 */
export const isOneOf = <const Value extends string>(values: readonly Value[], value: unknown): value is Value =>
  (values as readonly unknown[]).includes(value);
