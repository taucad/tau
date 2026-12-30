/**
 * What a model imports from `@taucad/params` to say what its numbers are: `width: mm(100, [80, 160])`. The names of the
 * units and their sizes are added by `src/params.rs`, which also reads them, so there is one list.
 *
 * Every function gives back a plain number, or the word that was chosen, so a model gets the numbers it always got. In a
 * model a length is in mm, an angle in degrees, a weight in g and a volume in mm³, however it was written. The range and
 * the rest are read from the text (`src/params.rs`), without running it.
 */
const unit = (size: number) => (value: number) => value * size;
/** One of a few: `oneOf('matte', ['matte', 'gloss'])`, or with names, `oneOf('all', { all: 'Whole engine' })`. */
export const oneOf = (value: unknown): unknown => value;
/** A wish: `weight: solve(p.wall, made.mass, grams(200))` changes the wall until the model weighs 200 g. */
export const solve = (_free: number, measured: number): number => measured;
