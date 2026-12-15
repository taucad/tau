/**
 * The sidebar's selectors (S46, D33, A36, I26).
 *
 * Every glyph the sidebar shows is derived here, from the `sessions`,
 * `project-session`, `chat-session` and `project-revisions` snapshots at read
 * time. Nothing about a row is persisted: the only durable status in the whole
 * surface is the project's per-device read receipts, which `ChatSessionStore`
 * compares with each chat's log to answer unread (D9, PV-S8). The store is
 * their one writer; this module never writes them.
 *
 * Two shapes, on purpose:
 *
 * - `ChatSidebarStatus` is a chat's whole vocabulary and comes from **one**
 *   selector, `selectProjectedChatStatus`, over the chat's log as last read,
 *   with the page's own turn and Stop as its overlay (turn reduction TD4): open
 *   and unopened chats get one answer (TI5). The branch and dirty facets come
 *   from the project's revision status; the chat's revision marker reads them,
 *   the sidebar does not (v2 D4).
 * - `ProjectSidebarStatus` is the one coalesced object per project (S46) that
 *   the project row and the close dialogs read. It joins the registry's
 *   liveness, its chats' statuses and the worker's `RevisionStatus` projection
 *   — built once per project, never four machine snapshots per row.
 *
 * A row draws one mark and says one sentence (sidebar v2 D1, D2):
 * `selectChatFacts` and `selectProjectFacts` are the only places either is
 * decided, so the glyph and its words cannot drift apart.
 *
 * The selectors are module constants so a row's render is a lookup, and the
 * hooks compare on settled values (P28) so a project with five chats repaints a
 * row when that row moved, not when any of the five did.
 */

import type { ChatId } from '@taucad/project-core/chat-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import type { RevisionStatusProjection } from '@taucad/revisions';
import { trunkBranchName } from '@taucad/revisions';
import { selectChatBranch } from '#machines/chat-session.machine.js';
import type { ChatSessionActorRef } from '#machines/chat-session.machine.js';
import type { ChatError } from '@taucad/types';
import type { ProjectSessionActorRef } from '#machines/project-session.machine.js';
import type { SessionsActorRef } from '#machines/sessions.machine.js';
import { selectProjectLiveness } from '#services/sessions-store.js';
import type { ProjectLivenessStatus } from '#services/sessions-store.js';
import { peekRevisionClient } from '@taucad/revisions-ui/services/revision-client-registry';
import { useFocus, useSessions } from '#hooks/use-sessions.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';
import { actorSessionIdOf } from '@taucad/ui-core/lib/xstate.lib';
import { isQuestionTool } from '@taucad/chat-ui/utils/question-tool';
import { chatFailureSentence } from '@taucad/chat-ui/utils/error.utils';
import type { ChatKey, ChatSessionStore } from '#services/chat-session-store.js';
import {
  selectCaughtUp,
  selectCurrentRun,
  selectOpenInterrupts,
  selectRunFailure,
  selectToolsInFlight,
} from '#machines/chat-projection.logic.js';
import { refusedGestureOf, selectShownChatErrorEntry } from '#utils/run-auto-resume-plan.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { readRecordIssues, subscribeRecordIssues, summarizeRecordIssues } from '#workbench-records/record-issues.js';
import type { RecordIssue } from '#workbench-records/record-issues.js';

/**
 * Everything a chat row draws, from that chat's log and the page's own facts (TD4).
 *
 * No sync facet (P64): backing up is a *project* fact — `project-session`
 * broadcasts one `revisionState` to every chat it owns, so a chat-level
 * `Backing up` would be the same sentence repeated once per row and a
 * chat-level conflict would multiply one project's attention by its chat count.
 * The project row says it once. A chat keeps the facets that really are its
 * own: the branch its last turn landed on, and whether that tree is dirty.
 *
 * @public
 */
export type ChatSidebarStatus = Readonly<{
  state: ChatSidebarState;
  /** Completed while the person was elsewhere; bold title until `viewed`. */
  unread: boolean;
  /** The tool `Running <tool>` names. */
  toolName: string | undefined;
  pendingApprovalCount: number;
  failureReason: string | undefined;
  /** The branch chip — `undefined` on `main`, so the chip does not exist. */
  branch: string | undefined;
  /** The amber pip on the chip: the tree differs from the head. */
  dirty: boolean;
}>;

/** The one coalesced status object per project (S46). @public */
export type ProjectSidebarStatus = Readonly<{
  session: ProjectLivenessStatus;
  chats: ReadonlyMap<string, ChatSidebarStatus>;
  revisions: RevisionStatusProjection | undefined;
  /** The session's runtime-region failure: why the kernel is not there (R4). */
  runtimeFailure: string | undefined;
  /** Settings records that need a person, most urgent first. */
  settings: readonly RecordIssue[];
}>;

/** What a project row draws, aggregated from its chats and its session. @public */
export type ProjectSidebarRow = Readonly<{
  routeKey: WorkingCopyId;
  /** Transient sync and recovery facts; healthy state draws no sidebar icon. */
  sync?: RevisionStatusProjection['sync'];
  /**
   * The session's own state. `none` is a closed project (A29); `failed` means
   * the session failed to open and nothing else (v2 D11) — a failed chat is
   * counted in `failed` below, never folded in here.
   */
  glyph: 'none' | 'opening' | 'idle' | 'busy' | 'failed';
  /** The session is closing, backing up first when it has to. */
  closing: boolean;
  /** Chats needing a person, plus one for a sync conflict (R2). */
  attention: number;
  /** A sync conflict: counted in `attention`, named in the sentence (v2 R4). */
  conflicted: boolean;
  /** Settings records needing a person: counted in `attention`, the most urgent named in the sentence. */
  settings: number;
  settingsLabel: string | undefined;
  /** Failed runs nobody has seen yet (P57). */
  failed: number;
  /** Chats with a run in flight. */
  running: number;
  /** Chats that finished while the person was elsewhere. */
  unread: number;
  /** The closing sentence, or a policy close's reason (which the row no longer speaks: blueprint Q14). */
  detail: string | undefined;
  /** Why the kernel could not come up, while the project is otherwise live (R4). */
  runtimeFailure?: string;
  /** Runs in flight, for the close dialog's question. */
  runs: number;
}>;

/**
 * A row's one mark (v2 D2). Opening and closing share `running`'s ring and are
 * told apart by the sentence.
 *
 * @public
 */
export type SidebarMark = 'none' | 'running' | 'attention' | 'unread' | 'failed';

/** What a row draws and says: one mark, an optional count, one sentence. @public */
export type SidebarFacts = Readonly<{
  mark: SidebarMark;
  /** The needs-you count, when there is one to show. */
  count?: number;
  /** The tooltip and the `aria-describedby` text; `undefined` for a plain row. */
  sentence: string | undefined;
}>;

const emptyChats: ReadonlyMap<string, ChatSidebarStatus> = new Map();

const keySeparator = '\u0000';

/**
 * What the page knows of a chat beyond its log (turn reduction TD4), as the row reads it. An unopened chat has only
 * its listed record's saved error; an open one has its session's facts (`ChatSessionStore.getChatPageFacts`).
 *
 * @public
 */
export type ChatRowPage = Readonly<{
  /** Rule 1: this page's sidebar Stop is pending and still has something to stop in the log. */
  stopped?: boolean;
  /** Rule 2: this page's turn is being admitted or awaits its run. */
  queued?: boolean;
  /** Rule 3: the chat's saved error, which its card reads: the session's for an open chat, else the listed record's. */
  error?: ChatError | undefined;
}>;

/* A refusal's words, as the row says them: its coded headline, else its own message. */
const refusalReason = (error: ChatError): string => {
  const coded = JSON.stringify(error);
  return chatFailureSentence(coded) === undefined ? error.message : coded;
};

/**
 * What a chat is doing, from its log (TD4): the one selector for the sidebar row, open or unopened, and the Agents
 * pane. First match wins:
 *
 * 1. this page's sidebar Stop still has something to stop: `stopped`;
 * 2. this page's turn awaits its run: `queued`;
 * 3. the log's current run is not live and the chat's card shows a refusal of a turn gesture: `failed`, with its words;
 * 4. otherwise the log's current run, open approvals winning over a tool or work while it runs, as the machine's own
 *    order had it.
 *
 * @param projection - The chat's log, as last read (`undefined` before any read).
 * @param unread - Whether the store says the chat is unread (PV-S8).
 * @param revisions - The project's revision status, for the branch and dirty facets.
 * @param page - The page's own facts (rules 1 to 3).
 * @returns What the row draws.
 * @public
 */
/** Rule 4: the log's current run, open approvals winning over a tool or work while it runs (TD4). */
const runStateOf = (
  run: ReturnType<typeof selectCurrentRun>,
  tools: ReturnType<typeof selectToolsInFlight>,
  approvals: number,
): ChatSidebarState => {
  switch (run?.lifecycle) {
    case undefined: {
      return 'idle';
    }
    case 'admitted': {
      return 'queued';
    }
    case 'running': {
      if (approvals > 0) {
        return 'approval';
      }
      if (tools.count === 0) {
        return 'working';
      }
      return isQuestionTool(tools.toolName) ? 'question' : 'tool';
    }
    case 'paused': {
      return approvals > 0 ? 'approval' : 'question';
    }
    case 'completed': {
      return 'done';
    }
    case 'failed': {
      return 'failed';
    }
    default: {
      return 'stopped';
    }
  }
};

// oxlint-disable-next-line eslint/max-params -- TD4's one selector: the log, the store's unread answer, the revision facets and the page.
export const selectProjectedChatStatus = (
  projection: ChatProjection | undefined,
  unread: boolean,
  revisions?: RevisionStatusProjection,
  page?: ChatRowPage,
): ChatSidebarStatus => {
  const run = projection !== undefined && selectCaughtUp(projection) ? selectCurrentRun(projection) : undefined;
  const tools = projection === undefined ? { count: 0 } : selectToolsInFlight(projection);
  const approvals = projection === undefined ? 0 : Object.keys(selectOpenInterrupts(projection)).length;
  const live =
    run !== undefined && (run.lifecycle === 'admitted' || run.lifecycle === 'running' || run.lifecycle === 'paused');
  /* Rule 3 reads a caught-up log only: an unopened chat reads plain until its log can tell whether a later run
   * retired the refusal. */
  const shown =
    live || projection === undefined || !selectCaughtUp(projection) || page?.error === undefined
      ? undefined
      : selectShownChatErrorEntry({ projection, persistedError: page.error });
  const refused = refusedGestureOf(shown);
  const turnRefusal = refused !== undefined && refused !== 'stop' ? shown?.error : undefined;
  const state: ChatSidebarState =
    page?.stopped === true
      ? 'stopped'
      : page?.queued === true
        ? 'queued'
        : turnRefusal === undefined
          ? runStateOf(run, tools, approvals)
          : 'failed';
  const branch = revisions?.line.kind === 'branch' ? revisions.line.name : undefined;
  return {
    state,
    unread,
    toolName: tools.toolName,
    pendingApprovalCount: approvals,
    failureReason:
      turnRefusal === undefined
        ? run === undefined || projection === undefined
          ? undefined
          : selectRunFailure(projection, run.runId)
        : refusalReason(turnRefusal),
    branch: branch === trunkBranchName ? undefined : branch,
    dirty: revisions?.dirty ?? false,
  };
};

/**
 * A chat stored under an id the chat id kind refuses has no log the page can read or a host can open (branded ids
 * ID2), so its row reads its listed record's saved error alone: rule 3 with no log to retire the refusal.
 *
 * @param listedError - The listed record's saved error.
 * @returns A failed status for a saved refusal of a turn gesture, else `undefined` (a plain row).
 * @public
 */
export const selectListedChatStatus = (listedError: ChatError | undefined): ChatSidebarStatus | undefined => {
  const shown = listedError === undefined ? undefined : selectShownChatErrorEntry({ persistedError: listedError });
  const refused = refusedGestureOf(shown);
  return shown === undefined || refused === undefined || refused === 'stop'
    ? undefined
    : {
        state: 'failed',
        unread: false,
        toolName: undefined,
        pendingApprovalCount: 0,
        failureReason: refusalReason(shown.error),
        branch: undefined,
        dirty: false,
      };
};

/**
 * A chat with a session on this page, through the one selector (TD4): the session's log as last read, with the
 * page's own facts and its saved error. The Agents pane and the sidebar row both read it. Its branch and dirty facets
 * stay on the machine's `revision` region, which mirrors the revision client (PV-S14), as built.
 *
 * @param chats - The chat store.
 * @param key - The copy's chat.
 * @param withError - Whether rule 3 applies: a chat's row and the Agents pane say a refusal; the project row does not
 *   count one (its red mark is a failed run nobody saw, P57).
 * @returns What the row draws, or `undefined` when the chat has no session here.
 * @public
 */
export const selectSessionChatStatus = (
  chats: Pick<ChatSessionStore, 'get' | 'getChatPageFacts' | 'isUnread'>,
  key: ChatKey,
  withError = true,
): ChatSidebarStatus | undefined => {
  const facts = chats.getChatPageFacts(key);
  const machine = chats.get(key)?.stateActorRef.getSnapshot();
  if (facts === undefined || machine === undefined) {
    return undefined;
  }
  const status = selectProjectedChatStatus(facts.projection, chats.isUnread(key), undefined, {
    stopped: facts.stopped,
    queued: facts.queued,
    error: withError ? facts.error : undefined,
  });
  return {
    ...status,
    /* A29: the chip exists only off `main`, so `main` is not a branch here. */
    branch: selectChatBranch(machine),
    dirty: machine.matches({ revision: { tree: 'dirty' } }),
  };
};

/**
 * The row's second line, or `undefined` when the row has nothing to say.
 *
 * The vocabulary is the canvas Legend's, verbatim. It exists only while there
 * is a state to name (A29): an idle chat is a plain row. Sync is not here
 * (P64) — `Backing up` and `Not backed up` are the project row's words.
 *
 * @param status - That chat's status.
 * @returns The line, or `undefined`.
 * @public
 */
export const chatStatusLabel = (status: ChatSidebarStatus): string | undefined => {
  switch (status.state) {
    case 'queued': {
      return 'Queued';
    }
    case 'working': {
      return 'Working…';
    }
    case 'tool': {
      return `Running ${status.toolName ?? 'a tool'}`;
    }
    case 'approval': {
      return `Needs your approval · ${String(status.pendingApprovalCount)}`;
    }
    case 'question': {
      return 'Waiting for you';
    }
    case 'reconnecting': {
      return 'Reconnecting…';
    }
    case 'done': {
      return 'Done';
    }
    case 'failed': {
      return `Failed · ${chatFailureSentence(status.failureReason) ?? 'the run failed'}`;
    }
    case 'stopped': {
      return 'Stopped';
    }
    default: {
      return undefined;
    }
  }
};

/**
 * A chat row's mark and sentence (v2 D2): eleven run states and the read flag
 * fold into five marks, and the sentence says which one.
 *
 * @param status - That chat's status.
 * @returns What the row draws and says.
 * @public
 */
export const selectChatFacts = (status: ChatSidebarStatus): SidebarFacts => {
  const sentence = chatStatusLabel(status);
  switch (status.state) {
    case 'queued':
    case 'working':
    case 'tool':
    case 'reconnecting': {
      return { mark: 'running', sentence };
    }
    case 'approval': {
      return { mark: 'attention', count: status.pendingApprovalCount, sentence };
    }
    case 'question': {
      return { mark: 'attention', sentence };
    }
    case 'failed': {
      return { mark: 'failed', sentence };
    }
    case 'done': {
      /* A seen `done` is a plain row: nothing is left to say. */
      return status.unread
        ? { mark: 'unread', sentence: 'Finished while you were away' }
        : { mark: 'none', sentence: undefined };
    }
    default: {
      /* After a reload the run is `idle` and the restored unread record is what
       * says a turn finished unseen (D9), so it reads as an unread `done`. */
      if (status.state === 'idle' && status.unread) {
        return { mark: 'unread', sentence: 'Finished while you were away' };
      }
      /* `stopped` keeps its word (I1); `idle` has none. */
      return { mark: 'none', sentence };
    }
  }
};

/** Whether this chat turns the project row red: a failed run nobody saw (P57). @public */
export const chatFailedUnread = (status: ChatSidebarStatus): boolean => status.state === 'failed' && status.unread;

/** `1 revision` / `2 revisions` — the sidebar's one plural. @public */
export const pluralize = (count: number, noun: string): string => `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

/**
 * How long the idle policy waited, in the words the closed row uses.
 *
 * The window is the registry's own input, so the row states the real number
 * rather than a sentence that drifts when the policy changes.
 */
const idleCloseText = (idleWindowMilliseconds: number): string =>
  `Closed to save memory · ${String(Math.round(idleWindowMilliseconds / 60_000))} min idle`;

/*
 * I24, and the canvas's own heading: closing is visible, never silent. Backup
 * state otherwise belongs to the History pane (v2 D4); the sidebar names it
 * only while it holds a close up.
 */
const closingDetail = (revisions: RevisionStatusProjection | undefined): string => {
  const pending = revisions?.sync.pendingCount ?? 0;
  return pending > 0 ? `Backing up ${pluralize(pending, 'change')}, then closing…` : 'Closing…';
};

/*
 * Nothing closes silently (I24): a policy close says why, on the row. A user
 * close said it out loud already, so it says nothing here.
 */
const closedDetail = (
  reason: ProjectLivenessStatus['closedReason'],
  idleWindowMilliseconds: number,
): string | undefined => {
  if (reason === 'idle') {
    return idleCloseText(idleWindowMilliseconds);
  }
  if (reason === 'memory') {
    return 'Closed to save memory · reopen any time';
  }
  return reason === 'budget' ? 'Closed · memory budget · reopen any time' : undefined;
};

/*
 * R4: what the row says when a project's kernel never came up.
 *
 * Only the broker's own refusal is called a refusal. Its message arrives
 * wrapped by every hop that relayed it (`Electron main refused the
 * tau:runtime:port request: registerElectronRuntimeMain: refusing to exceed 64
 * utility processes`), and the last clause of that known chain is the reason,
 * so the row says it. Anything else that stops a kernel — a utility that died
 * on boot, a worker that never opened, a WASM load that failed — is
 * *unavailable*, and its message is said whole, because nothing here knows
 * which of its clauses is the subject. The sentence is the only thing a screen
 * reader gets (every mark glyph is `aria-hidden`), so it names the real cause.
 */
const refusalSentence = /refused the .* request:|refusing to exceed/;

const kernelFailure = (reason: string): string =>
  refusalSentence.test(reason)
    ? `Kernel refused · ${reason.split(': ').at(-1) ?? reason}`
    : `Kernel unavailable · ${reason}`;

const projectGlyph = (session: ProjectLivenessStatus, running: number): ProjectSidebarRow['glyph'] => {
  if (session.live) {
    if (session.status?.state === 'failed') {
      return 'failed';
    }
    if (session.status?.state === 'opening') {
      return 'opening';
    }
    return running > 0 ? 'busy' : 'idle';
  }
  return 'none';
};

/**
 * The project row, aggregated from the one coalesced object.
 *
 * @param status - That project's coalesced status.
 * @param idleWindowMilliseconds - The registry's idle window, for the reason line.
 * @returns What the project row draws.
 * @public
 */
export const selectProjectRow = (status: ProjectSidebarStatus, idleWindowMilliseconds: number): ProjectSidebarRow => {
  const { session, chats, revisions } = status;
  let attention = 0;
  let running = 0;
  let failed = 0;
  let unread = 0;
  for (const chat of chats.values()) {
    const { mark } = selectChatFacts(chat);
    attention += mark === 'attention' ? 1 : 0;
    running += mark === 'running' ? 1 : 0;
    unread += mark === 'unread' ? 1 : 0;
    failed += chatFailedUnread(chat) ? 1 : 0;
  }
  /* One conflict, counted once (R2). It is the project's checkout that is
   * conflicted, not each of its chats. */
  const conflicted = revisions?.sync.state === 'conflicted';
  const settings = summarizeRecordIssues(status.settings);
  const closing = session.live && session.status?.state === 'closing';
  return {
    routeKey: session.routeKey,
    ...(revisions ? { sync: revisions.sync } : {}),
    glyph: projectGlyph(session, running),
    closing,
    attention: attention + (conflicted ? 1 : 0) + (settings?.count ?? 0),
    conflicted,
    settings: settings?.count ?? 0,
    settingsLabel: settings?.label,
    failed,
    running,
    unread,
    detail: closing
      ? closingDetail(revisions)
      : session.live
        ? undefined
        : closedDetail(session.closedReason, idleWindowMilliseconds),
    runtimeFailure: status.runtimeFailure,
    runs: session.status?.runs ?? 0,
  };
};

const needsYou = (count: number): string => `${String(count)} need${count === 1 ? 's' : ''} you`;

/*
 * The rollup a collapsed project shows for its chats (v2 D3, I2), in priority
 * order: needs-you > failed > running > finished-while-away.
 */
const chatRollup = (row: ProjectSidebarRow): SidebarFacts | undefined => {
  if (row.attention > 0) {
    return {
      mark: 'attention',
      count: row.attention,
      /* R4: "1 needs you" alone sends the person into the chats to look for a
       * conflict that lives in the checkout, so the sentence names it. */
      sentence: `${needsYou(row.attention)}${row.conflicted ? ' · Needs your decision' : ''}${row.settingsLabel === undefined ? '' : ` · ${row.settingsLabel}`}`,
    };
  }
  if (row.failed > 0) {
    return { mark: 'failed', sentence: `${pluralize(row.failed, 'chat')} failed` };
  }
  if (row.running > 0) {
    return { mark: 'running', sentence: `${pluralize(row.running, 'agent')} working` };
  }
  return row.unread > 0
    ? { mark: 'unread', sentence: `${pluralize(row.unread, 'chat')} finished while you were away` }
    : undefined;
};

/**
 * A project row's mark and sentence.
 *
 * The session's own facts — failed to open, opening, closing — show whether or
 * not the project is expanded. Its chats' facts roll up only while it is
 * collapsed; expanded, the chat rows carry them (v2 D3). No sentence says
 * whether the project is running or closed: the sidebar no longer shows it
 * anywhere (sidebar hierarchy blueprint Q14, amending v2 D12), so a closed or
 * quietly running project says nothing and the rest say only their facts.
 *
 * @param row - The project row.
 * @param expanded - Whether its chats are showing.
 * @returns What the row draws and says.
 * @public
 */
export const selectProjectFacts = (row: ProjectSidebarRow, expanded: boolean): SidebarFacts => {
  switch (row.glyph) {
    case 'none': {
      return { mark: 'none', sentence: undefined };
    }
    case 'failed': {
      return {
        mark: 'failed',
        sentence: row.runtimeFailure === undefined ? 'Couldn’t open' : kernelFailure(row.runtimeFailure),
      };
    }
    case 'opening': {
      return { mark: 'running', sentence: 'Opening…' };
    }
    default: {
      break;
    }
  }
  if (row.closing) {
    return { mark: 'running', sentence: row.detail };
  }
  const rollup = expanded ? undefined : chatRollup(row);
  /* R4: the kernel can go long after the project opened, and nothing else about
   * the project is wrong. The row says so where a policy close says why. It
   * does not take the mark off a chat that is running or waiting for the person
   * — that turn is still doing something and its spinner must not vanish — so
   * the chats keep the mark they had and the kernel keeps the last clause. */
  if (row.runtimeFailure !== undefined) {
    const kernel = kernelFailure(row.runtimeFailure);
    return rollup === undefined
      ? { mark: 'failed', sentence: kernel }
      : { ...rollup, sentence: `${rollup.sentence ?? ''} · ${kernel}` };
  }
  if (rollup === undefined) {
    /* An expanded conflict or settings record still names itself: no chat row can carry it. */
    const clauses = [
      ...(row.conflicted ? ['Needs your decision'] : []),
      ...(row.settingsLabel === undefined ? [] : [row.settingsLabel]),
    ];
    return clauses.length > 0
      ? {
          mark: 'attention',
          ...(row.settings > 0 ? { count: row.settings + (row.conflicted ? 1 : 0) } : {}),
          sentence: clauses.join(' · '),
        }
      : { mark: 'none', sentence: undefined };
  }
  return rollup;
};

// ---------------------------------------------------------------------------
// Reading the actors
// ---------------------------------------------------------------------------

const projectSessionOf = (sessions: SessionsActorRef, routeKey: WorkingCopyId): ProjectSessionActorRef | undefined =>
  sessions.getSnapshot().context.refs[routeKey];

const noChatRoots: ReadonlyMap<ChatId, ChatSessionActorRef> = new Map();

/* A closed project has no chat to report: its row reads the registry's reason alone. */
const chatReferencesOf = (
  sessions: SessionsActorRef,
  chats: ChatSessionStore,
  routeKey: WorkingCopyId,
): ReadonlyMap<ChatId, ChatSessionActorRef> =>
  projectSessionOf(sessions, routeKey) === undefined ? noChatRoots : chats.chatRootsOf(routeKey);

type StatusSource = {
  chats: ChatSessionStore;
  chatId: ChatId;
  ref: ChatSessionActorRef | undefined;
  routeKey: WorkingCopyId;
  /**
   * Rule 3's saved error for a chat with no session here: the listed record's. `false` leaves rule 3 out, as the
   * project row does (P57: its red mark counts failed runs nobody saw, and a refusal with no run marks its chat only).
   */
  listedError: ChatError | undefined | false;
};

/* One selector for open and unopened chats alike (TD4, TI5): a chat with a session reads its log as last read with
 * the page's own facts; an unopened one reads its projection once it is caught up, as before. */
const readStoredStatus = ({
  chats,
  chatId,
  ref,
  routeKey,
  listedError,
}: StatusSource): ChatSidebarStatus | undefined => {
  if (ref !== undefined) {
    /* This working copy's chat (project identity W8): a bare chat id resolves to whichever copy was opened last. */
    return selectSessionChatStatus(chats, { routeKey, chatId }, listedError !== false);
  }
  const projection = chats.getProjection(chatId);
  return projection === undefined
    ? undefined
    : selectProjectedChatStatus(projection, chats.isUnread(chatId), peekRevisionClient(routeKey)?.status(), {
        error: listedError === false ? undefined : listedError,
      });
};

const readChatStatus = (source: StatusSource): ChatSidebarStatus | undefined => {
  const { chats, chatId } = source;
  const status = readStoredStatus(source);
  /* HA-I8: "Reconnecting…" only while the store's transient cause fact holds; it is never set in a `paused` phase. */
  return status !== undefined && chats.isReconnecting(chatId) ? { ...status, state: 'reconnecting' } : status;
};

/**
 * The one coalesced object, built once per project.
 *
 * @param sessions - The registry actor.
 * @param chats - The chat store, whose roots are the chats' machines (PV-S5).
 * @param routeKey - The project the row is about.
 * @returns That project's coalesced status.
 * @public
 */
export const readProjectStatus = (
  sessions: SessionsActorRef,
  chats: ChatSessionStore,
  routeKey: WorkingCopyId,
): ProjectSidebarStatus => {
  const references = chatReferencesOf(sessions, chats, routeKey);
  const chatIds = new Set([...chats.observedChatIdsOf(routeKey), ...references.keys()]);
  return {
    session: selectProjectLiveness(sessions.getSnapshot().context, routeKey),
    /* The session's own record of a region that did not come up (R4). */
    runtimeFailure: projectSessionOf(sessions, routeKey)?.getSnapshot().context.failures['runtime'],
    chats:
      chatIds.size === 0
        ? emptyChats
        : new Map(
            [...chatIds].flatMap((chatId) => {
              const status = readChatStatus({
                chats,
                chatId,
                ref: references.get(chatId),
                routeKey,
                listedError: false,
              });
              return status === undefined ? [] : [[chatId, status] as const];
            }),
          ),
    revisions: peekRevisionClient(routeKey)?.status(),
    settings: readRecordIssues(routeKey),
  };
};

/* Settled values only (P28): a row repaints when what it draws moved, never
 * when a sibling's tool name did. */
const chatKey = (status: ChatSidebarStatus | undefined): string =>
  status === undefined ? '' : Object.values(status).join(keySeparator);

/*
 * P66: a dependency array is never a change signal.
 *
 * `useSyncExternalStore` has to return the value the row draws, not a key the
 * row is then re-derived from: React Compiler infers a memo's dependencies from
 * what its callback *reads*, so `useMemo(() => read(), [key, read])` compiles to
 * a cache gated on `read` alone and the row freezes on its first value. The
 * store's snapshot is therefore the row itself, held stable while its settled
 * key is unchanged so React can still bail out of a repaint.
 */
const keep = <T>(cache: { current: { key: string; value: T } | undefined }, key: string, value: T): T => {
  if (cache.current?.key !== key) {
    cache.current = { key, value };
  }
  return cache.current.value;
};

const projectRowKey = (row: ProjectSidebarRow): string => {
  const { sync, ...facts } = row;
  return `${Object.values(facts).join(keySeparator)}${keySeparator}${JSON.stringify(sync)}`;
};

/*
 * One binder, rebound only when its captured owners or chat set change.
 *
 * A sidebar row wakes on its own actors — the registry (a project opened or
 * closed), the project session (its failures), the chat store (a chat joined
 * or left) and the chat machines it draws. Rebinding on every notification
 * would unsubscribe listeners from inside an emit, so the id list is compared
 * first. Captured session, revision-client and chat-root identities also keep
 * live replacements current when their public ids stay the same.
 */
const bindProject = ({
  sessions,
  chats,
  routeKey,
  chatIds,
  listener,
}: {
  readonly sessions: SessionsActorRef;
  readonly chats: ChatSessionStore;
  readonly routeKey: WorkingCopyId;
  readonly chatIds?: () => readonly ChatId[];
  readonly listener: () => void;
}): (() => void) => {
  let bound: Array<() => void> = [];
  let boundKey: string | undefined;
  let boundSession: ProjectSessionActorRef | undefined;
  let boundClient: ReturnType<typeof peekRevisionClient>;
  const rebind = (): void => {
    const session = projectSessionOf(sessions, routeKey);
    const client = peekRevisionClient(routeKey);
    const references = chatReferencesOf(sessions, chats, routeKey);
    const ids = chatIds?.() ?? [...new Set([...chats.observedChatIdsOf(routeKey), ...references.keys()])];
    /* R3: the revision client is created by the project's route subtree, later
     * than this bind, so its presence has to be in the key or a project row
     * never subscribes to the projection it draws its branch and sync from. */
    const key = [
      session === undefined ? 'closed' : 'live',
      client === undefined ? 'no-client' : 'client',
      /* R4: a chat released and acquired again gets a fresh root under the same id, so the actor is the identity. */
      ...ids.map((id) => {
        const reference = references.get(id);
        return reference === undefined ? id : actorSessionIdOf(reference);
      }),
    ].join(keySeparator);
    if (key === boundKey && session === boundSession && client === boundClient) {
      return;
    }
    boundKey = key;
    boundSession = session;
    boundClient = client;
    const previous = bound;
    bound = [];
    if (session !== undefined) {
      const subscription = session.subscribe(listener);
      bound.push(() => {
        subscription.unsubscribe();
      });
      for (const id of ids) {
        const ref = references.get(id);
        if (ref !== undefined) {
          const chatSubscription = ref.subscribe(listener);
          bound.push(() => {
            chatSubscription.unsubscribe();
          });
        }
        /* TD4's wakes: the pending Stop and the awaiting fact (rules 1 and 2), and the saved error the open chat's
         * persistence actor re-reads whenever any tab writes its `chat.json` (rule 3). */
        bound.push(chats.subscribeChat(id, listener));
        const persistence = chats.get({ routeKey, chatId: id })?.persistenceActorRef.subscribe(listener);
        if (persistence !== undefined) {
          bound.push(() => {
            persistence.unsubscribe();
          });
        }
        bound.push(chats.subscribeProjection(id, listener));
      }
    }
    if (client !== undefined) {
      bound.push(client.subscribe(listener));
    }
    for (const off of previous) {
      off();
    }
  };
  rebind();
  const registry = sessions.subscribe(() => {
    rebind();
    listener();
  });
  /* Membership is coalesced onto a microtask by the store, so this never rebinds inside an emit. */
  const unsubscribeMembership = chats.subscribeMembership(() => {
    rebind();
    listener();
  });
  const unsubscribeUnread = chats.subscribeUnread(listener);
  const unsubscribeSettings = subscribeRecordIssues(routeKey, listener);
  return () => {
    unsubscribeSettings();
    registry.unsubscribe();
    unsubscribeMembership();
    unsubscribeUnread();
    for (const off of bound) {
      off();
    }
  };
};

/**
 * One project row, repainted only when the row itself moved.
 *
 * The coalesced object is built here and nowhere else; the row is a pure
 * selector over it, and the subscription's key is the row, so four chats
 * changing tool names do not repaint the project.
 *
 * @param routeKey - The project the row is about.
 * @returns What that row draws.
 * @public
 */
export const useProjectSidebarRow = (routeKey: WorkingCopyId): ProjectSidebarRow => {
  const sessions = useSessions();
  const chats = useChatSessionStore();
  const idleWindow = sessions.getSnapshot().context.idleWindowMilliseconds;
  const subscribe = useCallback(
    (listener: () => void) => bindProject({ sessions, chats, routeKey, listener }),
    [chats, routeKey, sessions],
  );
  const cache = useRef<{ key: string; value: ProjectSidebarRow } | undefined>(undefined);
  const getSnapshot = useCallback(() => {
    const row = selectProjectRow(readProjectStatus(sessions, chats, routeKey), idleWindow);
    return keep(cache, `${routeKey}${keySeparator}${projectRowKey(row)}`, row);
  }, [chats, idleWindow, routeKey, sessions]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * One chat row, repainted only when that chat moved.
 *
 * @param routeKey - The project that owns the chat.
 * @param chatId - The chat the row is about; `undefined` for a chat stored under an id the chat id kind refuses.
 * @param listedError - The listed record's saved error, which an unopened chat's row reads (TD4 rule 3, TQ2 C).
 * @returns What the row draws, or `undefined` when the chat has no machine; a chat whose stored id is refused reads
 *   its listed record's saved error alone (`selectListedChatStatus`).
 * @public
 */
export const useChatSidebarStatus = (
  routeKey: WorkingCopyId,
  chatId: ChatId | undefined,
  listedError?: ChatError,
): ChatSidebarStatus | undefined => {
  const sessions = useSessions();
  const chats = useChatSessionStore();
  const chatIds = useCallback(() => (chatId === undefined ? [] : [chatId]), [chatId]);
  const subscribe = useCallback(
    (listener: () => void) => bindProject({ sessions, chats, routeKey, chatIds, listener }),
    [chatIds, chats, routeKey, sessions],
  );
  const cache = useRef<{ key: string; value: ChatSidebarStatus | undefined } | undefined>(undefined);
  const getSnapshot = useCallback((): ChatSidebarStatus | undefined => {
    if (chatId === undefined) {
      const listed = selectListedChatStatus(listedError);
      return keep(cache, `${routeKey}${keySeparator}${keySeparator}${chatKey(listed)}`, listed);
    }
    const ref = chatReferencesOf(sessions, chats, routeKey).get(chatId);
    const status = readChatStatus({ chats, chatId, ref, routeKey, listedError });
    return keep(cache, `${routeKey}${keySeparator}${chatId}${keySeparator}${chatKey(status)}`, status);
  }, [chatId, chats, listedError, routeKey, sessions]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/** The verbs a sidebar row's controls send. @public */
export type SidebarCommands = Readonly<{
  /** *Close* on a chat: stop the run, keep the chat and its machine (P63). */
  closeChat: (routeKey: WorkingCopyId, chatId: ChatId) => void;
  /** *Close* on a project: the user's verb, with the registry's own reason. */
  closeProject: (routeKey: WorkingCopyId) => void;
  /** Make room, then open what the budget refused. */
  openProject: (routeKey: WorkingCopyId) => void;
}>;

/**
 * The sidebar's verbs, so a row's controls hold no actor plumbing.
 *
 * Each one hands the decision to its owner: the chat store's Stop for the row's own copy (`stopRun` with
 * `close-chat`), the registry's `close` and focus's `openRequested`. Nothing here decides anything.
 *
 * @returns The verbs.
 * @public
 */
export const useSidebarCommands = (): SidebarCommands => {
  const sessions = useSessions();
  const { focus } = useFocus();
  const chatSessions = useChatSessionStore();
  return useMemo(
    () => ({
      /* One verb (P63): the store's Stop takes back a send not yet handed over, withdraws a gesture still being
       * admitted, or ends the run, and the row reads `Stopped` while it is pending (turn reduction TD4 rule 1). */
      closeChat: (routeKey, chatId) => {
        /* The row's own copy (project identity W8): a bare chat id resolves to the copy opened last. */
        chatSessions.stopRun({ routeKey, chatId }, 'close-chat');
      },
      closeProject: (routeKey) => {
        const session = projectSessionOf(sessions, routeKey);
        sessions.send({ type: 'close', routeKey, reason: 'user' });
        /* This command is called only after the existing close dialog has
         * asked about running agents; idle sessions ignore the confirmation. */
        session?.send({ type: 'confirmClose' });
      },
      /* A person's open goes through focus, which sends the request it kept for the project (D7, S39). */
      openProject: (routeKey) => {
        focus.send({ type: 'openRequested', routeKey });
      },
    }),
    [chatSessions, focus, sessions],
  );
};
