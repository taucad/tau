# @taucad/project-core

[![npm](https://img.shields.io/npm/v/@taucad/project-core)](https://www.npmjs.com/package/@taucad/project-core)
[![downloads](https://img.shields.io/npm/dm/@taucad/project-core)](https://www.npmjs.com/package/@taucad/project-core)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/project-core)](https://www.npmjs.com/package/@taucad/project-core)
[![license](https://img.shields.io/npm/l/@taucad/project-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Tau project manifest schema and parsing

## Why this package?

- One schema and parser authority for Tau v1 `tau.json` manifests.
- Strict authored declarations without identity; shared injected XState identity lifecycle.
- Browser-safe ESM exports using Zod, `TextEncoder`, and `TextDecoder`.

## Install

```bash
npm install @taucad/project-core zod
```

Alternatively, use `pnpm add @taucad/project-core zod` or `yarn add @taucad/project-core zod`.
Zod is the shared schema peer; use Zod 4. The schema/parser API does not require a Tau runtime instance.

## Quick start

```typescript
import { parseProjectManifestBytes, projectToManifest, serializeProjectManifest } from '@taucad/project-core';

const manifest = projectToManifest({
  name: 'Bracket',
  description: 'A mounting bracket',
  tags: ['bracket'],
  assets: { main: { entryPath: 'main.ts' } },
});

const bytes = serializeProjectManifest(manifest);
const result = parseProjectManifestBytes(bytes);

if (!result.success) {
  throw new Error(result.issue.code);
}

console.log(result.data.assets.main.entryPath); // main.ts
```

## API

Manifest exports are available from `@taucad/project-core`. Identity lifecycle APIs are available from `@taucad/project-core/identity`; importing only the manifest entry does not load XState.

| Exports                                                                 | Purpose                                                                             |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `projectManifestSchema`, `projectIdSchema`, `projectRelativePathSchema` | Validate manifest fields with Zod.                                                  |
| `projectManifestSchemaUrl`, `projectManifestMaxBytes`                   | Canonical v1 schema URL and encoded-byte limit.                                     |
| `parseProjectManifestBytes`                                             | Parse bytes into an authored manifest or a structured issue.                        |
| `convertLegacyProjectManifestBytes`                                     | Convert only the previous prerelease contract, retaining its project ID separately. |
| `projectToManifest`                                                     | Select durable manifest fields from a project view.                                 |
| `serializeProjectManifest`                                              | Validate and encode the manifest as formatted JSON bytes with a trailing newline.   |
| `ProjectManifest`                                                       | Validated manifest types.                                                           |
| `ProjectManifestParseIssue`, `ProjectManifestParseResult`               | Parser issue and result types.                                                      |

Private Tau consumers forward these exports to this authority rather than defining another schema.
Parsing validates the supplied manifest bytes. It does not obtain source files, establish export or
provider identity, or execute geometry. Each id kind it declares is minted only by its `generate…` function,
which parses what it generates.

`@taucad/project-core/project-id` declares a project directory's two keys as id kinds (`@taucad/ids`); `projectIdSchema` is also exported from the root:

| Exports                                | Purpose                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ProjectId`, `projectIdSchema`         | A project's id and its schema, which refuses a working-copy key.                                            |
| `WorkingCopyId`, `workingCopyIdSchema` | A device's own key for one project directory (`wc_` keys) and its schema, which refuses a project id.       |
| `migratedWorkingCopyId`                | The one named conversion: a row carried over from before working copies keeps its project id as its key.    |
| `routeIdSchema`                        | Reads a copy's key where it travels alone: a minted key, or a migrated row's project id.                    |
| `workingCopyKeysSchema`                | Re-validates a stored row's two keys together: a minted key, or the row's own project id on a migrated row. |

`@taucad/project-core/publication-id` declares the cloud's publication and share kinds, each under its own prefix:

| Exports                                                                              | Purpose                                                    |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `PublicationId`, `publicationIdSchema`, `generatePublicationId`                      | One version of a project shown at its link (`pub_`).       |
| `ProjectShareId`, `projectShareIdSchema`, `generateProjectShareId`                   | A project's one stable cloud link (`shr_`).                |
| `ProjectShareAccessId`, `projectShareAccessIdSchema`, `generateProjectShareAccessId` | An exact-email invitation to open a private link (`sga_`). |

`@taucad/project-core/chat-id` declares the chat id kind, shared by every chat consumer (`@taucad/agent-host/wire` re-exports it):

| Exports                  | Purpose                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `ChatId`, `chatIdSchema` | One chat: 1 to 128 letters, digits and `. _ : -`, never a whole `.` or `..`. Opaque, so a terminal client can name its own. |
| `generateChatId`         | Mints a page chat id (`chat_` and 21 letters or digits).                                                                    |

`@taucad/project-core/chat-history-id` declares the ids a chat's history holds, each a kind of its own (`@taucad/agent-host/wire` re-exports them). All three are opaque: any characters, 1 to 8192 of them, so every id older builds stored parses and no history row is refused for its id.

| Exports                                             | Purpose                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `MessageId`, `messageIdSchema`, `generateMessageId` | One message. A client chooses it (the page mints `msg_` and 21 letters or digits) or the agent host mints it. |
| `TurnId`, `turnIdSchema`, `turnIdOf`                | One turn: its user message's id (`turnIdOf`), or its run's id when it has none.                               |
| `ToolCallId`, `toolCallIdSchema`                    | One tool call, in whatever shape the model provider gave it.                                                  |

`@taucad/project-core/agent-host-id` declares the agent host id kind, the place a chat's turn runs (`@taucad/agent-host/wire` re-exports it). It is opaque: any characters, 1 to 256 of them.

| Exports                                   | Purpose                                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `AgentHostId`, `agentHostIdSchema`        | One agent host: `origin`, `desktop`, a `loopback:` daemon named by its origin, or a paired device's id.   |
| `originAgentHostId`, `desktopAgentHostId` | The two reserved hosts: the daemon that served the page and the desktop app's launcher, each parsed once. |

`@taucad/project-core/acp-session-id` declares `AcpSessionId` and `acpSessionIdSchema`: one session an external agent opened over the Agent Client Protocol, in whatever shape the agent minted it. It is opaque: any characters, 1 to 1024 of them. An ACP frame keeps the protocol's own string; Tau parses the id where it records or resumes the session.

`@taucad/project-core/workspace-id` declares `WorkspaceId`, `workspaceIdSchema` and `generateWorkspaceId`: one folder a person connected to Tau, which keys the handle store, the `webaccess:<workspace id>` storage root, webaccess project routes and `.tau/workspace.json`. Tau alone mints it, so its format is strict: `wsp_` and 21 letters or digits.

`@taucad/project-core/shell-execution-id` declares `ShellExecutionId` and `shellExecutionIdSchema`: one prepared shell execution, a UUID the shell provider mints before any process exists and names its custody record by. A turn lease reads the executions it holds with `parseLeasedShellExecutionName`, which keeps any other non-empty text, the lease's earlier rule, as a `LegacyShellExecutionId`.

`@taucad/project-core/model-route-id` declares `ModelRouteId` and `modelRouteIdSchema`: one model an agent host can run, as the list that offers it names it (the gateway's catalog, a local provider or an external agent). It is opaque: any characters, 1 to 256 of them. It is not the model's own name at its supplier, which billing prices by, nor the handle a viewer gives a loaded model.

`@taucad/project-core/parameter-request-id` declares `ParameterRequestId`, `parameterRequestIdSchema` and `generateParameterRequestId`: one parameter operation, named by whoever proposes it and named again to confirm or cancel it. It is opaque: any characters, 1 to 256 of them.

`@taucad/project-core/record-device-id` declares `RecordDeviceId` and `recordDeviceIdSchema`: one writer of a working copy's synced records, a lower-case UUID the revisions engine mints and keeps in `.git/ops-devices.json`, which names the operation and chat segments it wrote. It names a copy's writer, never a browser or a paired device.

`@taucad/project-core/stored-chat-id`, `@taucad/project-core/stored-project-id` and `storedCheckoutIdSchema` of `@taucad/project-core/checkout-id` read the ids a stored record names. A record is written back whole, so an id its kind refuses is kept as its legacy kind (`LegacyChatName`, `LegacyProjectId`, `LegacyCheckoutId`), never dropped or rewritten.

`@taucad/project-core/model-attempt-id` declares `ModelAttemptId` and `modelAttemptIdSchema`: one attempt at a model call, as the gateway keys it, 1 to 128 letters, digits and `. _ : -`.

`@taucad/project-core/credit-operation-id` declares `CreditOperationId` and `creditOperationIdSchema`: one billed operation, a model call's hold and its resolution, as the model's answer and a chat's log name it, 1 to 128 letters, digits and `. _ : -`.

`@taucad/project-core/host-session-id` declares `HostSessionId` and `hostSessionIdSchema`: one session Tau's API relays between a browser and a paired device. It is opaque: any characters, 1 to 256 of them.

`@taucad/project-core/host-device-id` declares `HostDeviceId` and `hostDeviceIdSchema`: the device an agent host says it runs on, a UUID per browser profile or `<hostname>:<user name>` for a desktop or command-line host. It is opaque: any characters, 1 to 512 of them. Chat segments written before record devices existed are named by it.

`@taucad/project-core/paired-device-id` declares `PairedDeviceId` and `pairedDeviceIdSchema`: one machine a person paired with their account, which the API mints and the host keeps with its credential. It is opaque: any characters, 1 to 256 of them.

`@taucad/project-core/operation-id` declares `OperationId`, `operationIdSchema` and `generateOperationId`: one project library operation, such as a create or an import, `op_` and 21 letters or digits. `StoredOperationId` and `storedOperationIdSchema` also read the names an earlier build gave import stagings, as a `LegacyOperationId`.

`@taucad/project-core/measurement-id` declares `MeasurementId`, `measurementIdSchema` and `generateMeasurementId`: one measurement taken in a view of a model, which the viewer mints and a pinned one keeps in its view's record. It is opaque: any characters, 1 to 64 of them.

`@taucad/project-core/placement-request-id` declares `PlacementRequestId`, `placementRequestIdSchema` and `generatePlacementRequestId`: one request an agent host sends a project's placement session, which echoes it on the answer. Its format is strict: `plr_` and 21 letters or digits. `@taucad/agent-host/wire` re-exports it.

`@taucad/project-core/user-id` declares `UserId` and `userIdSchema`: one Tau account, as its session names it. It is opaque: 1 to 128 letters, digits and `. _ : -`, never a whole `.` or `..`.

`@taucad/project-core/checkout-id` declares the two ids a checkout comparison names, as opaque kinds kept apart by their brands: `CheckoutId` and `checkoutIdSchema` (the live checkout or a linked one), and `TreeId` and `treeIdSchema` (a git tree object id). `@taucad/project-core/revision-id` brands one immutable revision: `RevisionId`, validated and branded by `revisionIdSchema` (1 to 256 letters, digits and `. _ : -`, starting with a letter or digit), with `revisionId(value)` as its throwing parse.

`@taucad/project-core/cloud-path` builds every URL that names a Tau Cloud project, for first-party use: `cloudProjectUrl`, `cloudGitUrl` and `cloudGitRemoteUrl` take a `ProjectId`, never a working-copy key, and `isCloudGitRemoteOf` tells whether a git remote URL names a project's repository.

## Generated identity

The authored manifest uses `https://tau.new/schemas/tau-v1.json` and rejects `id`.
Tau stores `{ "version": 1, "projectId": "proj_…" }` in generated `.tau/project.json`.
This record is excluded from authored snapshots and agent edits.

`createProjectIdentityActor` returns an unstarted one-shot actor. Supply typed
`readIdentity`, `mintIdentity`, and `initializeIdentity` actors. Initialization must
atomically create the absent record or return the winning existing record. A trusted
cloud or converted legacy ID is passed as `preferredProjectId`; disagreements return
`conflict`. Read-only lookup returns `missing` without generating an identity.

`createProjectIdentityResolver` returns `{ actor, resolve, invalidate }`. Start the
actor once per storage authority and stop it at teardown. It coalesces matching
requests and caches only successful durable identities (default 1024 entries, maximum
4096; at most 64 active resolution children). Hosts must invalidate on identity-file
changes, directory replacement, root revocation and reconnect. Send `clear` on the
actor to invalidate the whole authority. Ownership-sensitive operations use `fresh`.
Stopping or invalidating settles pending callers with a failure so they can retry.

`createProjectManifestConversionActor` orders `establishIdentity` before
`replaceManifest`. The host retains original and converted bytes in actor closures,
and its replacement actor must compare the original bytes under the storage authority.
An identity failure or mismatch never replaces the manifest. Historical Git objects
remain untouched; conversion writes only the current authored revision.

## Environment

| Entry    | Environment                                                                         |
| -------- | ----------------------------------------------------------------------------------- |
| ESM root | Browsers and browser workers with `TextEncoder`/`TextDecoder`; Node.js 24 or newer. |

## Versioning and stability

The package is pre-1.0; minor versions may introduce breaking changes. See the
[release policy](https://github.com/taucad/tau/blob/main/docs/policy/release-policy.md).

## Source and provenance

The implementation is extracted from Tau's existing project manifest schema and parser, preserving
its behavior and documentation. The [source repository](https://github.com/taucad/tau/tree/main/packages/core/project)
contains the package and its tests. For registry artifacts, `npm audit signatures` verifies available
registry signatures and provenance; source extraction alone does not establish a release qualification.

## License

Apache-2.0 — see [LICENSE](./LICENSE). Tau-authored source retains that license through this extraction.

## Links

- [Changelog](./CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
