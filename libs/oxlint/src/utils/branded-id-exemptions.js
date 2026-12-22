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
    names: ['id'],
    paths: ['apps/api/app/api/github/github-gist.controller.ts', 'apps/api/app/api/github/github-gist.service.ts'],
    fields: true,
    reason:
      "GitHub's name for one gist, off its answer or a share link. One request reads the gist back from GitHub, and " +
      'Tau neither stores the name nor keys on it.',
  },
  {
    class: 'third-party-payload',
    names: ['repositoryId', 'installationId'],
    paths: ['apps/api/app/api/github/github.controller.ts'],
    reason:
      "GitHub's number for a repository or an installation, as the request's path spells it. The handler reads the " +
      'number out of it before anything else, and only the number goes on. It is not a `ProjectRepositoryId`.',
  },
  {
    class: 'third-party-payload',
    names: ['clientId'],
    paths: ['apps/api/app/api/github/github.service.ts'],
    reason: "The OAuth client GitHub registered for Tau, from the server's configuration, sent only to GitHub.",
  },
  {
    class: 'author-chosen',
    names: ['providerId'],
    paths: ['apps/api/app/api/jobs/jobs.dto.ts'],
    fields: true,
    reason:
      "A worker's operator names the provider that made an artifact. The record keeps the name as text, and no " +
      'authority mints it.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['apps/api/app/api/jobs/jobs.dto.ts'],
    fields: true,
    reason: "A codec's name in its definition, recorded with its version.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['apps/api/app/api/test-api/test-api.dto.ts'],
    fields: true,
    reason: "A sample body of the endpoint that proves the API's request validation. It names nothing.",
  },
  {
    class: 'author-chosen',
    names: ['providerId'],
    paths: [
      'apps/libs/api-billing/src/billable-model-evidence.ts',
      'apps/libs/api-billing/src/billable-model-invocation.types.ts',
      'apps/libs/api-billing/src/billable-model-qualification.ts',
      'apps/libs/api-billing/src/credit-ledger.service.ts',
      'apps/libs/api-billing/src/credit-ledger.types.ts',
      'apps/libs/api-billing/src/turn-step-telemetry.ts',
      'apps/libs/billing/src/financial-wire.ts',
    ],
    fields: true,
    reason:
      "The model catalog's name for a supplier (`anthropic`), kept as text on a charge so an old charge still reads " +
      'after the catalog drops the supplier. No authority mints it, and a closed set would refuse that charge.',
  },
  {
    class: 'author-chosen',
    names: ['reviewActorId'],
    paths: [
      'apps/libs/api-billing/src/billing-cash-reconciliation.service.ts',
      'apps/libs/api-billing/src/billing-lifecycle.command.ts',
      'apps/libs/api-billing/src/billing-stripe-source-operations.ts',
    ],
    fields: true,
    reason:
      'An operator types who reviewed a case, and the case records it as its actor. It need not be a Tau account, so ' +
      'it is not a `UserId`, and nothing looks anything up by it.',
  },
  {
    class: 'third-party-payload',
    names: ['debugId'],
    paths: ['apps/libs/api-chat/src/utils/compaction-errors.ts'],
    reason:
      "Morph's name for one failed request, off its error, put in the log and the message so its support can find it.",
  },
  {
    class: 'third-party-payload',
    names: ['requestID'],
    paths: ['apps/libs/api-chat/src/utils/error-normalizer.ts'],
    fields: true,
    reason: "The supplier SDK's name for one failed request, off its error object. It is only read out of the error.",
  },
  {
    class: 'third-party-payload',
    names: ['accessKeyId'],
    paths: [
      'apps/libs/api-git-mirror/src/mirror/destination.ts',
      'apps/libs/api-object-storage/src/object-storage.service.ts',
      'apps/r2-audit/src/log.ts',
      'apps/r2-audit/src/poll.ts',
      'apps/r2-audit/src/writers.ts',
    ],
    reason:
      "The object store's name for one credential, from the configuration or an access log. It is the public half of " +
      "a key pair, handed to the store's client or written in an audit line.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['apps/libs/api-hosts/src/hosts.dto.ts'],
    fields: true,
    reason:
      "An external agent's name in its catalog, and the names the agent gives its models and options. The relay " +
      'passes the list through and reads none of them.',
  },
  {
    class: 'third-party-payload',
    names: ['id'],
    paths: ['apps/libs/api-llm-gateway/src/billable-model-request.ts'],
    fields: true,
    reason:
      "The model provider's name for a tool call or an output item, in a request body that mirrors that provider's " +
      'own wire. The gateway sends it on as it came.',
  },
  {
    class: 'third-party-payload',
    names: ['requestId'],
    paths: ['apps/libs/api-llm-gateway/src/direct-model-invocation.service.ts'],
    reason:
      "The supplier's name for one request, off its response header, written in one log line. A charge records it as " +
      'a `SupplierRequestId`.',
  },
  {
    class: 'third-party-payload',
    names: ['projectId', 'privateKeyId'],
    paths: ['apps/libs/api-llm-gateway/src/providers/provider-gateway.ts'],
    reason:
      "Fields of a Google service account's credentials: the Google Cloud project and its key. It is not a Tau " +
      '`ProjectId`.',
  },
  {
    class: 'third-party-payload',
    names: ['accountId'],
    paths: [
      'apps/libs/api-object-storage/src/storage-accounting/accounting-tasks.ts',
      'apps/libs/api-object-storage/src/storage-accounting/r2-analytics.ts',
      'apps/r2-audit/src/poll.ts',
    ],
    reason:
      "Tau's own account at Cloudflare, from the configuration, put in the address of a Cloudflare request. It is not " +
      'a `StorageAccountId`.',
  },
  {
    class: 'opaque-handle',
    names: ['objectId'],
    paths: ['apps/libs/api-projects/src/publications/publication-materializer.ts'],
    reason:
      "Git's name for a blob in one temporary checkout, or the label of the thumbnail generated in the same run. The " +
      'run hands it back to git and drops it, so it is not the `GitObjectId` a store keeps.',
  },
  {
    class: 'third-party-payload',
    names: ['tokenId'],
    paths: ['apps/r2-audit/src/environment.ts'],
    reason:
      "The access keys an operator lists as expected writers, compared as text with the audit log's `accessKeyId`.",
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
    names: ['requestId'],
    paths: ['packages/camera/src/camera.machine.ts'],
    reason:
      'The camera machine counts its own requests to match the answer of the scene in the same realm. Nothing ' +
      'stores or sends it.',
  },
  {
    class: 'author-chosen',
    names: ['parentId', 'childId', 'interfaceId'],
    paths: ['packages/core/geometry/src/extensions/'],
    reason:
      'The kernel that builds a model names its parts and interfaces in the exported file. Each name means ' +
      'something only inside that file, next to the part it names.',
  },
  {
    class: 'opaque-handle',
    names: ['commandId'],
    paths: ['packages/core/native-process/src/native-process-session.ts'],
    reason:
      'A label for one worker launch, chosen by the kernel that starts it, so a sandbox violation names the ' +
      'launch. It is not the `CommandId` of a host command.',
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
    class: 'opaque-handle',
    names: ['handleId'],
    paths: ['packages/core/python-kernel/src/python-session.ts'],
    reason:
      'The Python worker mints it for one model it holds in memory. The session hands it back to that worker and ' +
      'it ends with the process.',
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
    names: ['jointId', 'linkId'],
    paths: ['packages/kinematics/src/mechanism.ts', 'packages/kinematics/src/types.ts'],
    reason:
      "A mechanism's author names each joint and link in the model source. The names are the mechanism's own keys.",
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
    class: 'author-chosen',
    names: ['profileId', 'nozzleId', 'providerId'],
    paths: ['packages/plugins/bambu/src/bambu.commands.ts', 'packages/plugins/bambu/src/bambu.protocol.ts'],
    reason:
      "Names from Bambu's catalog (a filament profile, a nozzle code) and the provider's own name in its manifest. " +
      'No authority mints one per machine.',
  },
  {
    class: 'opaque-handle',
    names: ['handleId'],
    paths: ['packages/plugins/build123d/src/build123d.kernel.ts', 'packages/plugins/smlibpy/src/smlibpy.kernel.ts'],
    reason:
      'The Python worker mints it for one model it holds in memory. The kernel hands it back to that worker and it ' +
      'ends with the process.',
  },
  {
    class: 'opaque-handle',
    names: ['handleId', 'id'],
    paths: ['packages/plugins/build123d/src/build123d.protocol.ts', 'packages/plugins/smlibpy/src/smlibpy.protocol.ts'],
    fields: true,
    reason:
      'The Python worker names a shape or an artifact it holds for one session. The kernel hands it back to the ' +
      'same worker and it ends with the process.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/plugins/image/src/image-export-options.ts'],
    fields: true,
    reason: 'The name of a view the model source declares, chosen in the export options.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/plugins/middleware/src/geometry-cache.middleware.ts'],
    fields: true,
    reason: "A kernel's or codec's name in its definition, recorded with its version to key a cache entry.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/plugins/picogk/src/picogk-compute-contract.ts'],
    fields: true,
    reason: "The name of the compute contract in the plugin's own source.",
  },
  {
    class: 'opaque-handle',
    names: ['id', 'prototypeId'],
    paths: ['packages/plugins/picogk/src/picogk.protocol.ts'],
    fields: true,
    reason:
      'The C# worker numbers the components and prototypes of one evaluation. The kernel joins them inside that ' +
      'one response.',
  },
  {
    class: 'author-chosen',
    names: ['profileId'],
    paths: ['packages/plugins/slicer/src/bambu-studio/types.ts', 'packages/plugins/slicer/src/slicer-options.ts'],
    fields: true,
    reason: "A filament's name in the Bambu Studio catalog. A person or a printer report picks one from the catalog.",
  },
  {
    class: 'third-party-payload',
    names: ['requestId', 'sliceId'],
    paths: ['packages/plugins/slicer/src/service-engine.ts'],
    reason:
      "The slicing service's wire: the engine names a request by the digest of its own input, the service names " +
      'the slice, and one function call sends both back to that service.',
  },
  {
    class: 'opaque-handle',
    names: [
      'solidId',
      'edgeId',
      'faceId',
      'entityId',
      'objectId',
      'subShapeId',
      'sourceId',
      'commandId',
      'curveId',
      'startCapId',
      'endCapId',
      'firstCurveId',
      'firstSegmentId',
      'intersectionId',
      'newId',
    ],
    paths: ['packages/plugins/zoo/src/kcl-utils.ts', 'packages/plugins/zoo/src/offline/'],
    reason:
      "The modeling engine's handle for a shape, a curve or a command, minted for one execution of a KCL program. " +
      'It means nothing after that execution; `commandId` is not the `CommandId` of a host command.',
  },
  {
    class: 'module-local',
    names: ['captureId', 'cutId', 'planId', 'pushId'],
    paths: ['packages/revisions/src/*.machine.ts'],
    reason:
      'A machine mints it to match the answer of the driver or actor it asked in the same realm. Nothing stores or sends ' +
      'it.',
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
    class: 'module-local',
    names: ['requestId'],
    paths: [
      'packages/revisions/src/branch.machine.ts',
      'packages/revisions/src/checkout.machine.ts',
      'packages/revisions/src/checkouts.machine.ts',
      'packages/revisions/src/project-revisions.machine.ts',
      'packages/revisions/src/restore.machine.ts',
      'packages/revisions/src/sync.machine.ts',
      'packages/revisions/src/turn.machine.ts',
    ],
    reason:
      'The token of one cut, or of one checkout added or removed: the actor that asks derives it, or a host mints it to ' +
      'await the answer in its own process, and nothing stores or sends it. The id a caller asks a branch verb or a ' +
      'switch under is a `RevisionRequestId`, which the type tests of those two machines hold.',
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
    names: ['operationId'],
    paths: ['packages/runtime/src/cache/kernel-compute-runtime.ts'],
    reason:
      'The kernel worker names its compute work to attribute it to one evaluation in the same realm. It is not the ' +
      '`RuntimeOperationId` of the wire: a prewarm has one that no client sees.',
  },
  {
    class: 'author-chosen',
    names: ['sessionId'],
    paths: ['packages/runtime/src/cache/project-compute-store.ts'],
    reason:
      "The caller's name for one reader's lease. The store files the lease under its digest and never reads the " +
      'name back. It is not a `RuntimeSessionId`.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/runtime/src/cache/project-compute-store.ts'],
    fields: true,
    reason: "A codec's name in its definition, stored with its version.",
  },
  {
    class: 'module-local',
    names: ['computeOperationId'],
    paths: ['packages/runtime/src/framework/kernel-worker.ts'],
    reason:
      'The same token as `operationId` in `kernel-compute-runtime.ts`, under its own name here because this file also ' +
      'handles the `RuntimeOperationId` of the wire.',
  },
  {
    class: 'module-local',
    names: ['rootSpanId'],
    paths: ['packages/runtime/src/framework/operation-facts.ts'],
    reason: 'The worker numbers the spans of one operation, and the facts join reads them in the same realm.',
  },
  {
    class: 'author-chosen',
    names: ['selectedKernelId'],
    paths: ['packages/runtime/src/framework/render-artifact.ts'],
    reason: "The kernel's author names it in `defineKernel`, and the runtime runs any kernel, as for `kernelId`.",
  },
  {
    class: 'author-chosen',
    names: ['providerId', 'profileId', 'nozzleId', 'toolheadId', 'resultId', 'parentId', 'typeId'],
    paths: ['packages/runtime/src/host/', 'packages/runtime/src/machines/'],
    fields: true,
    reason:
      "A machine package's author names its provider, machine type, components, profiles and results in the " +
      'manifest, and a report repeats those names. No authority mints one per machine.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: [
      'packages/runtime/src/host/node-machine-operations.ts',
      'packages/runtime/src/machines/machine-channel.ts',
      'packages/runtime/src/machines/machine-jobs.ts',
      'packages/runtime/src/machines/machine-manifest.ts',
      'packages/runtime/src/machines/machine-observation.ts',
      'packages/runtime/src/machines/machine.ts',
    ],
    fields: true,
    reason:
      "The name a machine package's author gives a provider, component, action, check, contract or parser in the " +
      'manifest, and that a report or a job repeats. An id of the machine family has its own kind ' +
      '(`machine-ids.ts`), and `machine.test-d.ts` keeps the three these files call `id` (a machine, a candidate, who ' +
      'asked) on theirs.',
  },
  {
    class: 'third-party-payload',
    names: ['vendorId', 'productId'],
    paths: ['packages/runtime/src/host/node-machine-serial.ts', 'packages/runtime/src/machines/machine.ts'],
    reason: 'The four-digit USB codes a serial port reports. USB assigns them to a product line, not to one device.',
  },
  {
    class: 'author-chosen',
    names: ['transportId'],
    paths: ['packages/runtime/src/transport/'],
    reason:
      "A transport's author names it in its definition, such as `web-worker`. Both sides compare it as text to " +
      'name a mismatch.',
  },
  {
    class: 'opaque-handle',
    names: ['batchId'],
    paths: ['packages/runtime/src/types/runtime-compute.types.ts'],
    reason:
      'A kernel tags the actions it dispatched together. The runtime carries the tag to the observer of the same ' +
      'operation and never keys on it.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/runtime/src/types/runtime-document-protocol.schemas.ts'],
    fields: true,
    reason:
      "The name a kernel's author or the model source gives a view, an export or one of its choices. A document's " +
      'own ids have kinds (`runtime-ids.ts`).',
  },
  {
    class: 'author-chosen',
    names: ['slowestId'],
    paths: [
      'packages/runtime/src/types/runtime-observation.types.ts',
      'packages/runtime/src/types/runtime-wire-common.schemas.ts',
    ],
    fields: true,
    reason: "A middleware's name in its definition: the slowest of one operation.",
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
