/**
 * Names that are not ids where they stand (TypeScript policy § 14, "The boundary rule"). `branded-id-field` and
 * `branded-id-signature` skip each listed name in each listed file.
 *
 * Add an entry only when the value is text by the boundary rule, never to silence a finding: if another party stores
 * it, keys on it or addresses something by it, it is an id and gets a kind. A name that is never an id anywhere belongs
 * in `NOT_IDS` instead.
 *
 * - `class`: why it is text.
 *   - `module-local`: a token its minter alone interprets, which never leaves one realm: a machine's `requestId`.
 *   - `opaque-handle`: a handle into a kernel, engine or process, valid while that lives: a sandbox's `executionId`.
 *   - `author-chosen`: a name a person or a catalog chooses as content.
 *   - `third-party-payload`: a field of a type that mirrors another system's shape.
 * - `names`: each name as the code writes it, a plural listed by its singular. Bare `id` and `ids` only in a schema file.
 * - `paths`: a file; a directory, ending in `/`; or a file-name pattern in a directory (`src/*.machine.ts`). A directory
 *   and a pattern cover the directories below too. Never a whole project.
 * - `fields`: `true` to cover the fields of Zod objects too. A schema is where a boundary is declared, so an entry covers
 *   only types and signatures without it.
 * - `reason`: who mints the value, and why no other party reads it. When a kind of that name exists, say why this value
 *   is not one.
 *
 * Every name and every path must cover a site: `scripts/src/branded-id-baseline.test.ts` fails on one that does not, so
 * an entry goes when its sites do. Entries are sorted by their first path, so entries for two projects merge cleanly.
 *
 * @typedef {'module-local' | 'opaque-handle' | 'author-chosen' | 'third-party-payload'} IdExemptionClass
 * @typedef {{ class: IdExemptionClass; names: string[]; paths: string[]; fields?: true; reason: string }} IdExemption
 */

/** @type {readonly IdExemption[]} */
export const idExemptions = [
  {
    class: 'third-party-payload',
    names: ['clientId', 'keyId', 'teamId'],
    paths: ['apps/libs/api-auth/src/config/apple-sign-in.ts'],
    reason:
      'Apple mints them for one developer account, and the operator copies them into the environment. The API puts them ' +
      "in the client secret it signs for Apple and in Better Auth's provider options, and keys nothing on them.",
  },
  {
    class: 'author-chosen',
    names: ['migrationId'],
    paths: ['apps/libs/api-git-core/src/routing/'],
    reason:
      'An operator types it to name one storage migration. The route table stores it as the label of whoever holds a ' +
      'freeze and compares it as text; no authority mints it.',
  },
  {
    class: 'third-party-payload',
    names: ['versionId'],
    paths: [
      'apps/libs/api-git-mirror/src/maintenance/restore-copy.ts',
      'apps/libs/api-git-mirror/src/mirror/destination.ts',
      'apps/libs/api-git-mirror/src/mirror/transfer.ts',
    ],
    reason:
      "The object store mints it for one version of one key, in its own shape. The mirror hands it back to the store's " +
      'API and never reads it.',
  },
  {
    class: 'author-chosen',
    names: ['kernelId'],
    paths: [
      'libs/agent-tools/src/geospec/',
      'packages/core/geometry/src/utils/mechanism-export.ts',
      'packages/core/python-kernel/src/python-kernel.ts',
      'packages/core/python-kernel/src/python-project.ts',
      'packages/core/python-kernel/src/template.ts',
      'packages/host/src/mcp-viewer-export.ts',
      'packages/runtime/src/client/',
      'packages/runtime/src/framework/',
      'packages/runtime/src/types/',
    ],
    fields: true,
    reason:
      "The kernel's author names it in `defineKernel`, and the runtime runs any kernel, so it is open text here. The " +
      "apps' catalog of kernels is a closed set: type it `KernelId` there.",
  },
  {
    class: 'opaque-handle',
    names: ['executionId'],
    paths: ['libs/sandbox/src/native-sandbox-windows.ts', 'libs/sandbox/src/shell/', 'libs/shell-service/src/shell/'],
    fields: true,
    reason:
      'The contained shell provider mints it for one prepared execution and owns its custody record. The host parses it ' +
      'as a `ShellExecutionId` where the shell service hands it over; the shell split graph keeps kinds out of here.',
  },
  {
    class: 'author-chosen',
    names: ['typeId'],
    paths: ['libs/types/src/types/machine-settings.types.ts'],
    reason:
      "A machine package's author names its machine type (`bambu.x1c`) in the manifest, and the preferences file is named " +
      'by it. No authority mints one per machine.',
  },
  {
    class: 'module-local',
    names: ['captureId', 'cutId', 'planId', 'pushId'],
    paths: ['packages/revisions/src/*.machine.ts'],
    reason:
      'A machine mints it to match the answer of the driver it invoked in the same realm (`revision-request-id.ts`). ' +
      'Nothing stores or sends it.',
  },
  {
    class: 'module-local',
    names: ['cutId'],
    paths: ['packages/viewer/src/graphics/', 'packages/viewer/src/machines/'],
    reason:
      'The graphics machine mints it for one section cut and mints new ones on every load, so it never persists and no ' +
      'other realm reads it.',
  },
];
