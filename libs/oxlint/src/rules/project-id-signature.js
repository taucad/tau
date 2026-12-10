/**
 * @typedef {import('eslint').Rule.RuleModule} RuleModule
 */

import { idNameOptionsSchema, suggestedKind } from '../utils/branded-ids.utils.js';
import { createSignatureListener } from './branded-id-signature.js';

/**
 * `branded-id-signature` for project ids alone (route-key cloud identity charter, D4 (b); TypeScript policy § 14). A
 * Tau Cloud client names the project in a path, a header, a query or a body, so where the cloud-client modules take a
 * project id it is a `ProjectId`, never a plain string that a route key fits. `.oxlintrc.json` holds this rule at
 * "error" for those modules, where `branded-id-signature` itself may still be held at "warn" for ids whose kinds are
 * not yet declared (jobs, devices, accounts).
 *
 * @param {string} name
 * @returns {boolean} `true` for `projectId`, `cloudProjectId`, `targetProjectIds` and every other name whose kind is a
 *   project id.
 */
const isProjectIdName = (name) => suggestedKind(name)?.endsWith('ProjectId') === true;

/** @type {RuleModule} */
export const projectIdSignatureRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require a project id in an exported signature of a Tau Cloud client to be a `ProjectId` (route-key cloud ' +
        'identity D4 (b)).',
    },
    messages: {
      plainId:
        '`{{name}}` names a Tau Cloud project: type it `ProjectId`, parsed where it is read or resolved from a route ' +
        'key with `cloudProjectOf`, not `{{type}}`. A route key that only keys local state is named `routeKey`.',
    },
    schema: [idNameOptionsSchema],
  },
  create(context) {
    return createSignatureListener(context, isProjectIdName);
  },
};
