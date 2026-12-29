import { below, above, gravity, hold, measure, push, spread, study, top } from 'rev0/study';

const books = 12;

/** How crooked the shelf gets: books slide off a slope. */
measure('slope', 'mm', ({ bend }) => spread(bend.on('shelf').z));

console.log(`${books} books of 2.5 kg`);

export default study({
  name: 'Holds a full shelf – 12 books',
  of: 'bracket',
  kind: 'strength',
  held: [hold.fixed('wall')],
  loads: { books: push(top, { down: books * 2.5 * 9.81 }), itself: gravity() },
  mixes: { full: { books: 1, itself: 1 }, empty: { itself: 1 } },
  expect: { safety: above(2), bend: below(0.5), slope: below(0.2) },
  pictures: ['stress', 'bend'],
});
