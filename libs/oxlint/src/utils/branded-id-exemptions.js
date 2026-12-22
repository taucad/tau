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
    class: 'author-chosen',
    names: ['providerId'],
    paths: ['packages/core/project/src/share-locator.ts'],
    reason:
      "The app's list of share providers names it (`github-gist`), and it is the first segment of a share link. No " +
      "authority mints it, and a closed set of providers is the app's to state.",
  },
  {
    class: 'module-local',
    names: ['originClientId'],
    paths: ['packages/filesystem/src/event-origin-registry.ts', 'packages/filesystem/src/types.ts'],
    reason:
      'The bridge mints it for one port, so a tab does not hear its own write back. The registry holds it in a weak map in ' +
      'the same realm, and nothing stores or sends it.',
  },
  {
    class: 'author-chosen',
    names: ['parameterId', 'schemaId'],
    paths: [
      'packages/parameters/src/json-schema-adapter.ts',
      'packages/parameters/src/manifest.ts',
      'packages/parameters/src/projection.ts',
    ],
    reason:
      "A model's author names the parameter, or the schema, in the source. It is content the manifest quotes back, read as " +
      'text by every reader; no authority mints it.',
  },
  {
    class: 'module-local',
    names: ['captureId', 'cutId', 'planId', 'pushId', 'requestId'],
    paths: ['packages/revisions/src/*.machine.ts'],
    reason:
      'A machine mints it to match the answer of the driver or actor it asked in the same realm. Nothing stores or sends ' +
      'it. A `RevisionRequestId` is the one a caller sends over a channel, and a verb takes it under that kind.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/revisions/src/algorithms/revision-metadata.ts', 'packages/revisions/src/revision-headers.ts'],
    fields: true,
    reason:
      'Who a commit says made it, as the writer named itself: an account id, an `anon:` pseudonym, a login an older build ' +
      "wrote or an agent's name. So it is not a `UserId`, and no reader looks anything up by it.",
  },
  {
    class: 'opaque-handle',
    names: ['watchId'],
    paths: ['packages/rpc/src/bridge/bridge-server.ts'],
    reason:
      "The bridge's client mints it for one watch on one port, and the server uses it only to end that watch. It dies with " +
      'the port.',
  },
  {
    class: 'module-local',
    names: ['descriptionId', 'inputId', 'titleId'],
    paths: ['packages/ui/src/components/row-label.tsx', 'packages/ui/src/components/slider-input.tsx'],
    reason:
      'A DOM element id the rendering component makes with `useId`, so an accessible name or description can point at an ' +
      'element. It lives as long as the element.',
  },
  {
    class: 'opaque-handle',
    names: [
      'activeId',
      'featureId',
      'loopId',
      'measureActiveCandidateId',
      'measureChosenCandidateId',
      'measureLockedTargetId',
      'occurrenceId',
      'regionId',
      'triangleFeatureId',
    ],
    paths: [
      'packages/viewer/src/constants/measurement.types.ts',
      'packages/viewer/src/graphics/metadata/gltf-component-manifest.ts',
      'packages/viewer/src/graphics/three/utils/measurement-features.ts',
      'packages/viewer/src/machines/graphics.machine.ts',
    ],
    reason:
      'The viewer derives it from one loaded model to name a part, face, edge or snap candidate of it, and derives it anew ' +
      'for the next. A pinned measurement is saved without it, under its `MeasurementId`.',
  },
  {
    class: 'module-local',
    names: ['cutId', 'hoveredCutId', 'hoveredSectionCutId', 'selectedId', 'selectedSectionCutId'],
    paths: ['packages/viewer/src/graphics/', 'packages/viewer/src/machines/'],
    reason:
      'The graphics machine mints it for one section cut and mints new ones on every load, so it never persists and no ' +
      'other realm reads it.',
  },
  {
    class: 'module-local',
    names: ['gizmoId', 'hostId', 'inputId', 'pressId', 'sceneId', 'viewId'],
    paths: [
      'packages/viewer/src/graphics/three/react/',
      'packages/viewer/src/machines/graphics.machine.ts',
      'packages/viewer/src/machines/presentation.machine.ts',
    ],
    reason:
      'A mounted component makes it, or the machine counts it, so a late detach or answer is matched to the one it belongs ' +
      'to. It lives as long as the mount; this `viewId` is an SVG surface, not a `WorkbenchViewId`.',
  },
  {
    class: 'module-local',
    names: ['requestId'],
    paths: ['packages/viewer/src/machines/framing.machine.ts'],
    reason:
      "The framing machine mints it to match the camera's answer to one adoption in the same actor system. Nothing stores or " +
      'sends it.',
  },
  {
    class: 'author-chosen',
    names: ['linkId'],
    paths: ['packages/viewer/src/machines/kinematics.machine.ts'],
    reason:
      "The mechanism's author names each link in the model's source, and the mechanism's own tables are keyed by that name. " +
      'No authority mints it.',
  },
  {
    class: 'third-party-payload',
    names: ['fieldId'],
    paths: ['packages/viewer/src/parameters/rjsf-field-path.tsx'],
    reason:
      'The form library derives it for one rendered field, in its own shape. The viewer reads it back only to match the same ' +
      "library's DOM ids.",
  },
  {
    class: 'module-local',
    names: ['regionId'],
    paths: ['packages/workbench-panes/src/shell/viewer-stage.tsx'],
    reason:
      'A DOM element id the host picks for its canvas region, so the view cube can draw inside it. It lives as long as the ' +
      'element.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/workbench/src/records.schema.ts'],
    fields: true,
    reason:
      "The name a model's source or its kernel gives one projection or one component of the model. A record keeps it so the " +
      'choice finds the same one after a rebuild, and one that no longer matches is ignored.',
  },
];
