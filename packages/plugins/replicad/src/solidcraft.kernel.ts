import { solidcraftDialect } from '@taucad/solidcraft';
import { defineReplicadDialect } from '#replicad-dialect.js';

/**
 * `solidcraft` kernel capability: SolidCraft Code TSX models, lowered to OpenCascade through Replicad (beta). It lives
 * in this package so the web app's kernel packs keep Replicad's OpenCascade build in Replicad's own pack.
 * @public
 */
export const solidcraftKernel = defineReplicadDialect(solidcraftDialect);
