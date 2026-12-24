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
    class: 'author-chosen',
    names: ['questionId'],
    paths: ['apps/libs/chat-surfaces/src/hooks/use-chat-questions.ts'],
    reason:
      'The asking agent names each question of its ask, and the answers file keeps the answers under those names. It ' +
      'means nothing outside its ask, which has the kind: `AskId`.',
  },
  {
    class: 'third-party-payload',
    names: ['id'],
    paths: ['apps/libs/chat-ui/src/services/agent-host-event-projection.ts'],
    fields: true,
    reason:
      "An external agent's name for one of its own sign-in methods, handed back to that agent when the person picks it. " +
      'The ids of the interrupt that carries it have their kinds.',
  },
  {
    class: 'author-chosen',
    names: ['kernelId'],
    paths: ['apps/libs/desktop-services-host/src/kernel-diagnostics.ts'],
    reason:
      "The kernel's author names it, and the runtime loads any kernel, so it is not the apps' closed `KernelId`. It is " +
      'written to the log and read by no code.',
  },
  {
    class: 'author-chosen',
    names: ['languageId'],
    paths: [
      'apps/libs/editor-ui/src/components/code/',
      'apps/libs/editor-ui/src/lib/editor-language-runtime.ts',
      'apps/libs/editor-ui/src/lib/editor-syntax.ts',
    ],
    reason:
      "A source language's name, from the table of file types or from the fence of a documentation block, whose author " +
      'may write any word. The grammar registry resolves the ones it knows, and any other is shown as plain text.',
  },
  {
    class: 'module-local',
    names: ['viewId', 'groupId'],
    paths: [
      'apps/libs/editor-ui/src/components/code/code-editor.client.tsx',
      'apps/libs/editor-ui/src/lib/editor-document.ts',
    ],
    reason:
      'The surface that mounts a code editor names it, by its pane or by the side of a comparison it shows, and the ' +
      "editor counts its typing groups under that name. The document's undo history compares them for as long as the " +
      'page lives. A `WorkbenchViewId` names a stored view, which this is not.',
  },
  {
    class: 'author-chosen',
    names: ['actorId'],
    paths: ['apps/libs/editor-ui/src/lib/editor-document-session.ts'],
    reason:
      "Whoever the project's revisions record as: a `UserId`, or this browser's `anon:` pseudonym when nobody is signed " +
      'in. It is one part of the key the unsaved text is stored under, compared whole and never looked up as an account.',
  },
  {
    class: 'third-party-payload',
    names: ['id'],
    paths: ['apps/libs/editor-ui/src/lib/kcl-language/lsp/codec/stream-demuxer.ts'],
    fields: true,
    reason: "JSON-RPC's own `id`, text or a number, which the language server returns on the answer to one call.",
  },
  {
    class: 'author-chosen',
    names: ['activeKernelId', 'runtimeKernelId'],
    paths: [
      'apps/libs/files-ui/src/components/files/use-export-to-disk.ts',
      'apps/libs/files-ui/src/filesystem/desktop-bridge.ts',
      'apps/libs/files-ui/src/utils/export-formats.utils.ts',
    ],
    reason:
      "The kernel's author names it. The runtime reports the one that ran and the desktop app the ones it ships, which " +
      "can be kernels this page does not list, so it is not the apps' closed `KernelId`.",
  },
  {
    class: 'module-local',
    names: ['initialSelectedId', 'rootId', 'itemId'],
    paths: [
      'apps/libs/files-ui/src/components/magicui/file-tree.tsx',
      'apps/libs/files-ui/src/utils/file-tree.utils.ts',
    ],
    reason: "A row's key in a file tree: the file's path, or the name the tree gives its unseen root.",
  },
  {
    class: 'module-local',
    names: ['requestId'],
    paths: ['apps/libs/project-library/src/machines/*.machine.ts'],
    reason:
      'The project library counts them out to its own machines, which hand each back with the outcome. Both run in one ' +
      'page, and no worker message, stored row or other tab carries one.',
  },
  {
    class: 'module-local',
    names: ['parentId'],
    paths: ['apps/libs/project-workspace/src/utils/chat-kernel-types.ts'],
    reason: "The span a trace row hangs from, by the name the runtime's tracer gave it, valid within that one trace.",
  },
  {
    class: 'module-local',
    names: ['rootId'],
    paths: ['apps/libs/project-workspace/src/utils/file-tree-targets.ts'],
    reason: 'The name the file tree gives its unseen root, compared with the path of the row a drop landed on.',
  },
  {
    class: 'author-chosen',
    names: ['providerId'],
    paths: ['apps/libs/publish-ui/src/components/share/github-gist-services.tsx', 'apps/libs/share/src/registry.ts'],
    reason:
      'A share provider names itself in its descriptor, and a link carries that name. The registry looks it up and ' +
      'refuses one it does not hold.',
  },
  {
    class: 'author-chosen',
    names: ['runId', 'journeyId', 'buildId', 'fixtureId', 'spanId', 'parentSpanId'],
    paths: ['apps/libs/ui-core/src/lib/project-open-performance.ts'],
    reason:
      'The local measurement harness labels its own run, journey, build and fixture, and the page draws one for each ' +
      "span it measures. They label entries of the page's performance timeline. `runId` here is a measurement, not a " +
      "chat's `RunId`, and `spanId` names no span of a stored trace, which has the kind `SpanId`.",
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
    names: ['id'],
    paths: ['libs/agent-observability/src/contract.ts'],
    fields: true,
    reason:
      "The evidence contract's bounded text for a name: a kernel's from its author, a task's from its client, and a fact's, which its reporter composes from the row the fact came from. The API hashes a fact's name to count the fact once and looks nothing up by it.",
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
    class: 'third-party-payload',
    names: ['documentationId'],
    paths: ['libs/api-extractor/src/model/api-corpus.types.ts'],
    reason:
      "The C# compiler's documentation id of a member (`M:Namespace.Type.Method`), copied from the assembly's XML file.",
  },
  {
    class: 'third-party-payload',
    names: ['id', 'planId', 'modeId', 'attemptId'],
    paths: ['libs/chat/src/schemas/message-data.schema.ts'],
    fields: true,
    reason:
      "The AI SDK's id of a stream part, which the SDK alone matches, and the ids an external agent gives its own plan, mode, option and subagent over the agent client protocol. They are shown or replaced whole. The `attemptId` here is a subagent's; the usage part's is a `ModelAttemptId`, which `message-data.schema.test-d.ts` holds it to.",
  },
  {
    class: 'opaque-handle',
    names: ['compactionId', 'debugId', 'lastCompactionId'],
    paths: ['libs/chat/src/schemas/message-data.schema.ts'],
    fields: true,
    reason:
      "Labels an earlier build's compaction put in a stored message for a person to quote to support. Nothing mints them now and nothing looks anything up by them.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: [
      'libs/chat/src/schemas/questions.schema.ts',
      'libs/chat/src/schemas/todo-list.schema.ts',
      'libs/chat/src/schemas/tools/ask-questions.tool.schema.ts',
    ],
    fields: true,
    reason:
      'The agent names its own question or to-do item, and the name means something only inside that one call or list. An ask itself has an `AskId`.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: [
      'libs/chat/src/schemas/tools/arrange-workbench.parts.ts',
      'libs/chat/src/schemas/tools/evaluate-model.tool.schema.ts',
      'libs/chat/src/schemas/tools/pose-model.tool.schema.ts',
    ],
    fields: true,
    reason:
      'The name the model source gives a component, an instance or an animation, as the tool lists it back. A pinned measurement has a `MeasurementId`.',
  },
  {
    class: 'author-chosen',
    names: ['typeId'],
    paths: [
      'libs/chat/src/schemas/tools/machine.tool.schema.ts',
      'libs/fs-bridge/src/filesystem-bridge-protocol.ts',
      'libs/types/src/types/machine-settings.types.ts',
    ],
    fields: true,
    reason:
      "A machine package's author names its machine type (`bambu.x1c`) in the manifest, and the preferences file is named " +
      'by it. No authority mints one per machine.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['libs/chat/src/schemas/tools/machine.tool.schema.ts'],
    fields: true,
    reason:
      "The name a machine package's author gives a start check in the manifest. A machine, a job and an operation have their own kinds.",
  },
  {
    class: 'author-chosen',
    names: ['requestId'],
    paths: ['libs/chat/src/schemas/tools/parameter.tool.schema.ts'],
    fields: true,
    reason:
      "The tool's one flat input object, which the model reads. It checks the text with the kind's own schema and passes it on as text, because Zod types a pipe's target by its output; the action schema it pipes into makes it a `ParameterRequestId`.",
  },
  {
    class: 'author-chosen',
    names: ['parameterId'],
    paths: ['libs/chat/src/schemas/tools/parameter.tool.schema.ts'],
    fields: true,
    reason:
      "A model's author names the parameter in the source; the diagnostic quotes it back, as `@taucad/parameters` reports it.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['libs/chat/src/schemas/tools/revisions.tool.schema.ts'],
    fields: true,
    reason:
      "Who a commit says made it, as the writer named itself: an account id, an `anon:` pseudonym, a login an older build wrote or an agent's name. So it is not a `UserId`, and no reader looks anything up by it.",
  },
  {
    class: 'author-chosen',
    names: ['id', 'failedId'],
    paths: [
      'libs/chat/src/schemas/tools/test-model-summary.ts',
      'libs/chat/src/schemas/tools/test-model.tool.schema.ts',
    ],
    fields: true,
    reason: "The name a test's author gives a requirement in the test file, or the view an observation was taken from.",
  },
  {
    class: 'opaque-handle',
    names: ['loadId', 'claimId'],
    paths: ['libs/chat/src/schemas/tools/test-model.tool.schema.ts'],
    fields: true,
    reason:
      'GeoSpec numbers the models one run loads and the claims it compiles, and its report joins them. It is not a credit `ClaimId`, and it means nothing outside that report.',
  },
  {
    class: 'third-party-payload',
    names: ['ownerId', 'projectId'],
    paths: ['libs/file-links/src/path.ts'],
    reason:
      'Segments of an object key this library splits and joins for the edge worker, which signs and serves the bytes and ' +
      'carries no schema library. The project segment is not a `ProjectId`: it names the project repository, which the ' +
      'Git storage plane above this library parses, with the owner, into its own kinds.',
  },
  {
    class: 'opaque-handle',
    names: ['workspaceId'],
    paths: ['libs/fs-bridge/src/filesystem-bridge-protocol.ts'],
    fields: true,
    reason:
      'As a configuration entry was sent: the authority skips one bad entry and names it, so it crosses unparsed. The bridge parses a good one to a `WorkspaceId` in `routeEntry`.',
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
    class: 'opaque-handle',
    names: ['commandId'],
    paths: [
      'libs/sandbox/src/native-sandbox.ts',
      'libs/sandbox/src/shell/',
      'packages/core/native-process/src/native-process-session.ts',
    ],
    reason:
      'A label for one worker launch, chosen by the kernel or the shell that starts it, so a sandbox violation names the ' +
      'launch. It is not the `CommandId` of a host command.',
  },
  {
    class: 'module-local',
    names: ['jobId'],
    paths: ['libs/telemetry/src/client.ts'],
    reason:
      "The job owner's `JobId`, held in a bounded set in the same realm to count one job's attention once. It is never recorded or sent, and this library sits below the jobs contract.",
  },
  {
    class: 'author-chosen',
    names: ['providerId', 'slowestId'],
    paths: ['libs/telemetry/src/client.ts', 'libs/telemetry/src/registry.ts', 'libs/telemetry/src/runtime-entry.ts'],
    fields: true,
    reason:
      "A job provider's, a supplier's or a middleware's name in its definition or the catalog, recorded as a label.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['libs/telemetry/src/runtime-entry.ts'],
    fields: true,
    reason: "The name of a runtime limit in the runtime's own list. One this build does not know is recorded as other.",
  },
  {
    class: 'author-chosen',
    names: ['requiresRuntimeKernelId', 'runtimeKernelId'],
    paths: ['libs/types/src/constants/kernel.constants.ts'],
    reason:
      "The kernel's author names it in `defineKernel`, and the runtime runs any kernel, so it is open text. The catalog's own kernels are the closed set `KernelId`.",
  },
  {
    class: 'third-party-payload',
    names: ['requestId'],
    paths: ['libs/types/src/types/api.types.ts'],
    reason:
      "The reference an error answer carries for a person to quote to support: the API's own `HttpRequestId`, or the model provider's id for its request. It is shown and copied, and nothing here looks anything up by it.",
  },
  {
    class: 'author-chosen',
    names: ['parentId', 'childId', 'rootId'],
    paths: ['libs/types/src/types/geometry-component.types.ts'],
    reason:
      'The kernel that builds a model names its components in the exported file. Each name means something only inside that manifest, which is keyed by them.',
  },
  {
    class: 'third-party-payload',
    names: ['facadeModuleId'],
    paths: ['libs/vite/src/module-id-manifest.vite-plugin.ts'],
    reason: "The bundler's own field: the module path a chunk stands for.",
  },
  {
    class: 'third-party-payload',
    names: ['machineId', 'timerId', 'targetId', 'actorId'],
    paths: ['libs/xstate-testing/src/inspect.ts'],
    reason:
      "XState's names, as its inspection events report them: a state machine's from its definition, an actor's and a timer's from the running system. This `machineId` is not a `MachineId`.",
  },
  {
    class: 'author-chosen',
    names: ['safeguardId'],
    paths: [
      'packages/agent-host/src/harness/safeguard-pattern.ts',
      'packages/agent-host/src/log/event-schema.ts',
      'packages/agent-host/src/log/event-types.ts',
    ],
    fields: true,
    reason:
      'The harness spells it from what it detected (the tool and a hash of its input), and reads the kind of loop back ' +
      'from the text. No authority mints it, and nothing is looked up by it.',
  },
  {
    class: 'third-party-payload',
    names: ['toolCallId'],
    paths: ['packages/agent-host/src/harness/tools.ts'],
    reason:
      "The first argument of the agent library's own tool contract. The adapter parses it as a `ToolCallId` in its " +
      'first line.',
  },
  {
    class: 'third-party-payload',
    names: ['responseId'],
    paths: ['packages/agent-host/src/log/event-schema.ts', 'packages/agent-host/src/log/event-types.ts'],
    fields: true,
    reason:
      "The model supplier's id for its answer, kept as it was sent so a request can point back at it. Tau never reads " +
      'it.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/agent-host/src/wire/admission.schema.ts'],
    fields: true,
    reason:
      "An external agent's name in the host's own list of agents (`claude`, `codex`), which the list's author chooses. " +
      "The file's other `id`, a catalog model's, is a `ModelRouteId`; `admission.schema.test-d.ts` holds it to that.",
  },
  {
    class: 'third-party-payload',
    names: ['id', 'elicitationId'],
    paths: ['packages/agent-host/src/wire/external-agent.schema.ts'],
    fields: true,
    reason:
      "An external agent's own names: the agent, its models, its configuration options and its sign-in methods, as its " +
      'adapter lists them, and the id it gave a request to sign in. The host hands each back to that agent as it came.',
  },
  {
    class: 'third-party-payload',
    names: ['toolCallId'],
    paths: [
      'packages/agent-plugin/app/host-bridge.ts',
      'packages/mcp/src/tau-mcp-viewer.ts',
      'packages/mcp/src/viewer-protocol.ts',
    ],
    fields: true,
    reason:
      "The MCP client's own id for the call that opened the page (a JSON-RPC request id, or the MCP App host's " +
      "`toolInfo.id`). The viewer only compares the two. A `ToolCallId` names a call Tau's own registry runs.",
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
    class: 'opaque-handle',
    names: ['parentId'],
    paths: ['packages/cli/src/commands/export-profile.ts'],
    reason: "A telemetry span's id, minted by the tracer. The exporter reads it only to put a span under its parent.",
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
    class: 'third-party-payload',
    names: ['sessionId', 'elicitationId'],
    paths: ['packages/host/src/acp/acp-machine-schemas.ts'],
    fields: true,
    reason:
      "The agent's own session and elicitation ids, as its protocol message carried them. The machine parses the ones it " +
      'keeps where it takes them. A `requestId` in this file is an `AcpRequestId`.',
  },
  {
    class: 'module-local',
    names: ['id'],
    paths: ['packages/host/src/acp/acp-machine-schemas.ts'],
    fields: true,
    reason:
      "The session machine counts its calls to the agent and the agent's requests, to match each answer in the same " +
      'realm. Nothing stores or sends them.',
  },
  {
    class: 'third-party-payload',
    names: ['configId', 'modeId'],
    paths: [
      'packages/host/src/acp/acp-model-resolution.ts',
      'packages/host/src/acp/acp-modes.ts',
      'packages/host/src/acp/session.ts',
    ],
    reason:
      "The agent's own names for one of its session options or modes, from the list it sent. The host sends one back to " +
      'that agent and nothing else reads it.',
  },
  {
    class: 'third-party-payload',
    names: ['sessionId', 'elicitationId'],
    paths: ['packages/host/src/acp/acp-session.machine.ts', 'packages/host/src/acp/grok-controls.ts'],
    reason: "Parameters of the agent's own protocol calls and notifications, in the agent's shape.",
  },
  {
    class: 'third-party-payload',
    names: ['sessionId', 'toolCallId', 'requestId', 'currentModelId', 'modelId', 'eventId', 'attemptId'],
    paths: [
      'packages/host/src/acp/elicitation-request.ts',
      'packages/host/src/acp/grok-models.ts',
      'packages/host/src/acp/grok-notifications.ts',
      'packages/host/src/acp/grok-plan.ts',
      'packages/host/src/acp/grok-questions.ts',
      'packages/host/src/acp/grok-presentation.ts',
    ],
    fields: true,
    reason:
      "Fields of the agent's own protocol messages, in the agent's shape. Tau parses the ones it keeps (`AcpSessionId`, " +
      '`ToolCallId`, `InterruptId`) where it takes them.',
  },
  {
    class: 'author-chosen',
    names: ['providerId'],
    paths: ['packages/host/src/machine-binding-ceremony.ts'],
    reason: "A machine provider's author names it (`bambu`) in its manifest. No authority mints one.",
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/host/src/mcp-viewer-thumbnails.ts'],
    fields: true,
    reason: "A part's name in the shown model's own component tree, which the kernel that built the model chose.",
  },
  {
    class: 'module-local',
    names: ['connectionId'],
    paths: [
      'packages/host/src/project-host.machine.ts',
      'packages/host/src/project-host.schemas.ts',
      'packages/host/src/project-host.ts',
    ],
    fields: true,
    reason:
      'The composition numbers each connection it holds a port for, and the machine hands the number back in the same ' +
      'realm to serve or refuse it. Nothing stores or sends it.',
  },
  {
    class: 'author-chosen',
    names: ['id'],
    paths: ['packages/host/src/revision-actor.ts'],
    fields: true,
    reason:
      "Whoever made a revision, as the page's `setActor` sends it and the trailer records it: a `UserId`, or this " +
      "device's own `anon:` pseudonym when nobody is signed in. The provenance reader tells the two apart by the " +
      'prefix, to decide which revisions a person may claim.',
  },
  {
    class: 'opaque-handle',
    names: ['commandId'],
    paths: ['packages/host/src/runtime-child-supervisor.ts'],
    fields: true,
    reason:
      'A label for one worker launch, chosen by the kernel that starts it, so a sandbox violation names the launch. It ' +
      'is not the `CommandId` of a host command.',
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
