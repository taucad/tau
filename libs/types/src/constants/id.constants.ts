/**
 * The id prefix table moved to `@taucad/ids` (branded-ids blueprint, ID0). Re-exported until the last caller imports
 * it from there; new code imports `idPrefix` from `@taucad/ids`.
 */
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- the moved prefix table keeps its subpath until its last caller imports @taucad/ids (branded-ids ID9)
export { idPrefix } from '@taucad/ids';
