/**
 * A prefix for an ID.
 *
 * Prefixes are used to quickly identify the type of ID.
 *
 * They are ideally 3 characters long, but can be longer or shorter when needed to:
 * - Preserve acronyms
 * - Distinguish between similar IDs
 *
 * @public
 */
export const idPrefix = {
  /**
   * An LLM chat message ID.
   */
  message: 'msg',
  /**
   * An LLM chat ID.
   */
  chat: 'chat',
  /**
   * A CAD project identifier (IndexedDB + `/projects/:id` routing).
   */
  project: 'proj',
  /**
   * A working copy: this device's key for one project directory (`/projects/:id` for a row created after the
   * working-copies store upgrade). Device-local; never written into a project or sent to the cloud. A migrated row keeps
   * its project id as its key instead (`migratedWorkingCopyId` in `@taucad/project-core/project-id`).
   */
  workingCopy: 'wc',
  /**
   * A publication record identifier (`publication.id`).
   */
  publication: 'pub',
  /**
   * Opaque visitor id embedded in the signed `tau_view_id` publication-view cookie.
   */
  publicationViewer: 'pvv',
  /**
   * A project's stable cloud link (`project_share.id`), the reference in `/s/tau~shr_…`.
   */
  projectShare: 'shr',
  /**
   * An exact-email invitation to open a private cloud link (`project_share_access.id`).
   */
  projectShareAccess: 'sga',
  /**
   * Opaque blob record identifiers stored locally when keyed independently from SHA (`blob_ref` is keyed by SHA — placeholder prefix).
   */
  blobRef: 'blob',
  /**
   * An LLM chat tool call ID.
   */
  toolCall: 'tool',
  /**
   * An LLM chat source ID.
   */
  source: 'src',
  /**
   * An LLM chat run ID.
   */
  run: 'run',
  /**
   * A durable job ID. One logical job may have multiple execution attempts.
   */
  job: 'job',
  /**
   * One at-least-once execution attempt for a durable job.
   */
  attempt: 'att',
  /**
   * An immutable job or revision artifact.
   */
  artifact: 'art',
  /**
   * An immutable project revision.
   */
  revision: 'rev',
  /**
   * An ordered durable stream event.
   */
  event: 'evt',
  /**
   * A durable ordered event stream.
   */
  stream: 'str',
  /**
   * A capability-advertising job execution host.
   */
  runner: 'rnr',
  /**
   * A request ID.
   */
  request: 'req',
  /**
   * A runtime transport command ID. Correlates `RuntimeCommand` requests with
   * their matching `RuntimeResponse` so multiple in-flight commands on a
   * single channel can settle independently.
   */
  command: 'cmd',
  /**
   * An account ID.
   */
  account: 'acct',
  /**
   * An organization ID.
   */
  organization: 'org',
  /**
   * A user ID.
   */
  user: 'user',
  /**
   * A session ID.
   */
  session: 'sess',
  /**
   * A verification ID.
   */
  verification: 'ver',
  /**
   * A rate limit ID.
   */
  rateLimit: 'rl',
  /**
   * A member ID.
   */
  member: 'mem',
  /**
   * An organization invitation ID.
   */
  invitation: 'invt',
  /**
   * A two factor ID.
   */
  twoFactor: 'totp',
  /**
   * A JWKS ID.
   */
  jwks: 'jwks',
  /**
   * A passkey ID.
   */
  passkey: 'pk',
  /**
   * A secret key ID (for API keys).
   */
  secretKey: 'sk',
  /**
   * An OAuth client row (`oauth_client.id`), as distinct from its public `client_id`.
   */
  oauthClient: 'oac',
  /**
   * An OAuth refresh token row (`oauth_refresh_token.id`); the row holds only the token's hash.
   */
  oauthRefreshToken: 'ort',
  /**
   * An OAuth access token row (`oauth_access_token.id`); the row holds only the token's hash.
   */
  oauthAccessToken: 'oat',
  /**
   * An OAuth consent row (`oauth_consent.id`).
   */
  oauthConsent: 'ocs',
  /**
   * An OAuth protected resource row (`oauth_resource.id`).
   */
  oauthResource: 'ores',
  /**
   * An OAuth client-to-resource link row (`oauth_client_resource.id`).
   */
  oauthClientResource: 'ocr',
  /**
   * An OAuth client assertion replay tombstone row (`oauth_client_assertion.id`).
   */
  oauthClientAssertion: 'oca',
  /**
   * A public key ID (for API keys).
   */
  publicKey: 'pk',
  /**
   * A log ID.
   */
  log: 'log',
  /**
   * A measurement ID.
   */
  measurement: 'meas',
  /**
   * A section view cut ID. Cuts get new IDs on every load, so it never persists.
   */
  sectionCut: 'cut',
  /**
   * An observation ID.
   */
  observation: 'obs',
  /**
   * A data part ID.
   */
  data: 'data',
  /**
   * A view ID
   */
  view: 'view',
  /**
   * A browser tab ID.
   *
   * Used by `packages/filesystem/src/cross-tab-coordinator.ts` for
   * cross-tab write coordination via `navigator.locks` + `BroadcastChannel`.
   * Distinct from {@link pane} — see that entry.
   */
  tab: 'tab',
  /**
   * An editor pane ID.
   *
   * Stable identity of a Dockview editor tab (`OpenFile.paneId`,
   * `EditorState.activePaneId`, the Dockview panel id). Distinct from
   * {@link tab} (browser tab) — the "pane" terminology mirrors VS Code's
   * `IEditorPane` and avoids collision with browser-tab coordination.
   */
  pane: 'pane',
  /**
   * A File System Access API workspace ID. Identifies a connected directory
   * handle in the `apps/ui` handle-store. Stable across renames of the
   * underlying folder; immutable for the lifetime of a project bound to it.
   */
  workspace: 'wsp',
  /**
   * A credit-ledger transaction ID (`credit_transaction.id`, append-only journal).
   */
  creditTx: 'ctx',
  /**
   * A credit reservation ID (`credit_reservation.id`, in-flight model-call holds).
   */
  creditRes: 'cres',
  /**
   * A chat turn ID. One per model call in the agent loop; keys credit
   * reservations so retries and commits stay idempotent.
   */
  turn: 'turn',
} as const satisfies Record<string, string>;
