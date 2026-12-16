import { z } from 'zod';

/*
 * Its own module, so a bundle that names no git object loads none of it: the closures that load `id-formats` stay as
 * they were.
 */

/**
 * The format of a git object id: 40 lowercase hex digits in a SHA-1 repository, 64 in a SHA-256 one. Git mints it and
 * prints it in this shape, so an id that is not one is refused rather than normalised.
 *
 * @param input - The noun the failure message names (`'tree id'`).
 * @returns A string schema that refuses any other shape with `invalid_format`.
 *
 * @public
 */
export const gitObjectIdFormat = (input: { readonly noun: string }): z.ZodString =>
  z.string().regex(/^(?:[\da-f]{40}|[\da-f]{64})$/u, `Expected a ${input.noun}: 40 or 64 lowercase hex digits.`);
