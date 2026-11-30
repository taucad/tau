/**
 * One prefix of `idPrefix`, which moved to `@taucad/ids` (branded-ids blueprint, ID0). Re-exported until the last
 * caller imports it from there.
 */
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- the moved prefix type keeps its subpath until its last caller imports @taucad/ids (branded-ids ID9)
export type { IdPrefix } from '@taucad/ids';
