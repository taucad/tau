/**
 * The mints moved to `@taucad/ids` (branded-ids blueprint, ID0). Re-exported until the last caller imports them from
 * there; new code imports `generatePrefixedId` and `randomUuid` from `@taucad/ids`.
 */
// oxlint-disable-next-line no-barrel-files/no-barrel-files -- the moved mints keep their subpath until their last caller imports @taucad/ids (branded-ids ID9)
export { generatePrefixedId, randomUuid } from '@taucad/ids';
