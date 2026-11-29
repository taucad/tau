import { idPrefix } from '@taucad/types/constants/id';
import { parseWorkingCopyId } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { generatePrefixedId } from '#id.utils.js';

/**
 * Mints a fresh working-copy key: the device-local key of a project directory's row, never a project id.
 * @returns A branded key in the format "wc_<id>"
 * @public
 */
export function generateWorkingCopyId(): WorkingCopyId {
  return parseWorkingCopyId(generatePrefixedId(idPrefix.workingCopy));
}
