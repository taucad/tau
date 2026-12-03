/**
 * How the agent writes the text a person reads in the chat. `standard` is today's guidance; `human` adds the
 * plain-language guidance behind the `human-prose` feature flag, which every person gets once it is cut over.
 *
 * @public
 */
export const proseStyles = ['standard', 'human'] as const;

/** One of {@link proseStyles}. @public */
export type ProseStyle = (typeof proseStyles)[number];
