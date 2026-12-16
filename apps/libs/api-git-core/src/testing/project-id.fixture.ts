/*
 * Well-formed project ids for tests (testing policy: a fixture parses its kind, never casts). A project id is `proj_`
 * and 21 letters or digits, so a test names one by a readable seed and gets the same id every run.
 */
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';

/** A short, stable tag for a seed too long to keep whole, so two long seeds still give two ids. */
const tagOf = (seed: string): string => {
  let hash = 0;
  for (const character of seed) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash.toString(36);
};

/**
 * A project id named by `seed`: its letters and digits (a long seed shortened with a tag of the whole), then `z` so no
 * seed's id is another's, padded with `0`.
 *
 * @param seed - A readable name for the project, such as `'p1'`.
 * @returns The project id, such as `proj_p1z000000000000000000` for `'p1'`.
 */
export const testProjectId = (seed: string): ProjectId => {
  const letters = seed.replaceAll(/[^\dA-Za-z]/gu, '');
  const kept = letters.length > 20 ? `${letters.slice(0, 13)}${tagOf(letters)}`.slice(0, 20) : letters;
  return projectIdSchema.parse(`proj_${`${kept}z`.padEnd(21, '0')}`);
};
