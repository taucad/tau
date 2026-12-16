/**
 * Every prefix Tau mints an id with, one per kind of id.
 *
 * Prefixes are ideally three characters long, but can be longer or shorter to keep an acronym or tell two kinds
 * apart. Every prefix names exactly one kind: a prefix two entries share is a compile error here and a failure of
 * `scripts:check-id-kinds`. An entry is listed only while something mints it. Ids minted by another system (Stripe's
 * `acct_`, `cus_` and the rest) are never listed: their kinds use `opaqueIdFormat`, and their prefixes never constrain
 * this table.
 *
 * @public
 */
export const idPrefix = {
  /** An LLM chat message id. */
  message: 'msg',
  /** An LLM chat id. */
  chat: 'chat',
  /** A CAD project id (IndexedDB and `/projects/:id` routing). */
  project: 'proj',
  /**
   * A working copy: this device's key for one project directory. Device-local; never written into a project or sent to
   * the cloud. A migrated row keeps its project id as its key instead (`migratedWorkingCopyId` in
   * `@taucad/project-core/project-id`).
   */
  workingCopy: 'wc',
  /** A publication record id (`publication.id`). */
  publication: 'pub',
  /** A project's stable cloud link (`project_share.id`), the reference in `/s/tau~shr_…`. */
  projectShare: 'shr',
  /** An exact-email invitation to open a private cloud link (`project_share_access.id`). */
  projectShareAccess: 'sga',
  /** A durable job id. One logical job may have several execution attempts. */
  job: 'job',
  /** An ordered durable stream event. */
  event: 'evt',
  /** A durable ordered event stream. */
  stream: 'str',
  /**
   * An HTTP request id: a request the API answers (`genReqId`). Never a run, a command, an operation, a placement
   * request or a chat's startup request, which have their own prefixes (branded-ids blueprint R6).
   */
  request: 'req',
  /**
   * An agent host command id (`HostCommand.commandId`): the key a client mints once per gesture and re-sends with every
   * retry, so the owner applies the command at most once.
   */
  command: 'cmd',
  /**
   * A turn placement request id (`TurnPlacementPort`): the id an agent host gives one request to a project's placement
   * session, which every answer echoes.
   */
  placementRequest: 'plr',
  /** A chat's startup request (`Chat.startupRequest.id`): the one-shot intent to run a new chat's first message. */
  chatStartupRequest: 'csr',
  /**
   * A chat admission key (`admission.idempotencyKey`): the key a client admits one logical chat run under, re-sent only
   * when that run is retried. Its kind stays opaque, so a key an earlier client minted as a UUID still reads.
   */
  chatAdmission: 'cak',
  /** An agent run id: one turn's run, minted by the client that starts it and named by every command about it. */
  run: 'run',
  /**
   * An agent-host session id: the page's one connection to the agent-host worker (`AgentHostWorkerConnect.sessionId`),
   * minted by the page on each connect and never stored.
   */
  agentHostSession: 'ahs',
  /**
   * A project library operation id: one journaled create, duplicate or permanent delete, an import's staging, or a
   * workspace selection. Never a request, which has its own prefix (branded-ids blueprint R6).
   */
  operation: 'op',
  /** An account id. */
  account: 'acct',
  /** An organization id. */
  organization: 'org',
  /** A user id. */
  user: 'user',
  /** A session id. */
  session: 'sess',
  /** A verification id. */
  verification: 'ver',
  /** A rate limit id. */
  rateLimit: 'rl',
  /** A member id. */
  member: 'mem',
  /** An organization invitation id. */
  invitation: 'invt',
  /** A two-factor id. */
  twoFactor: 'totp',
  /** A JWKS id. */
  jwks: 'jwks',
  /** A passkey id. */
  passkey: 'pk',
  /** A secret key id (for API keys). */
  secretKey: 'sk',
  /** An OAuth client row (`oauth_client.id`), as distinct from its public `client_id`. */
  oauthClient: 'oac',
  /** An OAuth refresh token row (`oauth_refresh_token.id`); the row holds only the token's hash. */
  oauthRefreshToken: 'ort',
  /** An OAuth access token row (`oauth_access_token.id`); the row holds only the token's hash. */
  oauthAccessToken: 'oat',
  /** An OAuth consent row (`oauth_consent.id`). */
  oauthConsent: 'ocs',
  /** An OAuth protected resource row (`oauth_resource.id`). */
  oauthResource: 'ores',
  /** An OAuth client-to-resource link row (`oauth_client_resource.id`). */
  oauthClientResource: 'ocr',
  /** An OAuth client assertion replay tombstone row (`oauth_client_assertion.id`). */
  oauthClientAssertion: 'oca',
  /** A log id. */
  log: 'log',
  /** A measurement id. */
  measurement: 'meas',
  /** A section view cut id. Cuts get new ids on every load, so it never persists. */
  sectionCut: 'cut',
  /**
   * An editor pane id: the stable identity of a Dockview editor tab (`OpenFile.paneId`, `EditorState.activePaneId`,
   * the Dockview panel id). The "pane" terminology mirrors VS Code's `IEditorPane` and keeps it apart from a browser tab.
   * One namespace: every Dockview panel id the workbench mints (launcher, new-tab and browser panels too) is a pane id,
   * since a panel id flows into a pane id.
   */
  pane: 'pane',
  /**
   * A File System Access API workspace id. Identifies a connected directory handle in the `apps/ui` handle store.
   * Stable across renames of the underlying folder; immutable for the lifetime of a project bound to it.
   */
  workspace: 'wsp',
  /**
   * A browser tab of the page: the sender each tab's cross-tab change notices name (`ChangeNotice.tabId`), minted once
   * per tab. A tab on an earlier build names itself by a UUID, which the kind still reads. A Project Index snapshot
   * stores tab ids as the keys of its vector (`seqByTab`), as unbranded text: UUIDs from earlier builds included.
   */
  tab: 'tab',
} as const satisfies Record<string, string>;

/** The keys of `table` whose prefix is `prefix`. */
type PrefixOwners<Table extends Record<string, string>, Prefix extends string> = {
  [Key in keyof Table]: Table[Key] extends Prefix ? Key : never;
}[keyof Table];

/** `true` when `T` is a union of two or more members. */
type IsUnion<T, Whole = T> = T extends unknown ? ([Whole] extends [T] ? false : true) : never;

/**
 * The prefixes of `table` that two or more of its entries share; `never` for a table whose prefixes are unique.
 *
 * @public
 */
export type SharedIdPrefix<Table extends Record<string, string>> = {
  [Prefix in Table[keyof Table]]: true extends IsUnion<PrefixOwners<Table, Prefix>> ? Prefix : never;
}[Table[keyof Table]];

/**
 * The prefixes of a table whose prefixes are unique. `Shared` must be `never`: a table with a prefix two entries
 * share fails to compile here, naming the shared prefix.
 *
 * @public
 */
export type UniqueIdPrefix<Table extends Record<string, string>, Shared extends never> = Table[keyof Table] | Shared;

/**
 * One prefix of {@link idPrefix}.
 *
 * @public
 */
export type IdPrefix = UniqueIdPrefix<typeof idPrefix, SharedIdPrefix<typeof idPrefix>>;
