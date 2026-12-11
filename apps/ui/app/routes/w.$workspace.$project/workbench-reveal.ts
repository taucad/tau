import type { EditorStateMachineRef } from '#machines/editor.machine.js';

/**
 * Part-menu reveals ("Reveal in model tree", "Show kinematics") that reach a pane even when it opens because of them.
 *
 * The editor emits each reveal once. A pane the reveal opens (a lazy chunk on a phone, a new dockview panel) mounts
 * and subscribes after that emit has gone. The workspace holds a reveal no pane heard, and the next pane to subscribe
 * takes it, so the part is expanded and scrolled to on first use too. A held reveal lapses after 10 seconds, so a
 * pane opened much later by hand never jumps to an old part.
 */

/** The pane a reveal is for. */
export type WorkbenchRevealKind = 'model' | 'kinematics';

/** The component a reveal names. */
export type WorkbenchRevealTarget = Readonly<{ entryPath: string; unitId: string; componentId: string }>;

/** The file or directory a Files reveal names. */
export type WorkbenchFileRevealTarget = Readonly<{ path: string; expandTarget?: boolean }>;

/**
 * A held reveal older than this is stale: the pane it opened has had time to mount, so nothing is waiting for it. Long
 * enough for a cold lazy chunk on a slow phone connection, which can take several seconds; short of a person opening
 * the pane by hand later.
 */
export const heldRevealLifetimeMilliseconds = 10_000;

type HeldReveal<T> = { readonly target: T; readonly heldAt: number };
type Channel<T> = { subscribers: number; held: HeldReveal<T> | undefined };
type FileChannel = {
  held: HeldReveal<WorkbenchFileRevealTarget> | undefined;
  handled: WorkbenchFileRevealTarget | undefined;
};

const channels = new WeakMap<
  EditorStateMachineRef,
  Record<WorkbenchRevealKind, Channel<WorkbenchRevealTarget>> & { files: FileChannel }
>();

function channelsOf(editorRef: EditorStateMachineRef) {
  let byKind = channels.get(editorRef);
  if (!byKind) {
    byKind = {
      model: { subscribers: 0, held: undefined },
      kinematics: { subscribers: 0, held: undefined },
      files: { held: undefined, handled: undefined },
    };
    channels.set(editorRef, byKind);
  }
  return byKind;
}

const targetOf = ({ entryPath, unitId, componentId }: WorkbenchRevealTarget): WorkbenchRevealTarget => ({
  entryPath,
  unitId,
  componentId,
});

/**
 * Called by the workspace for every reveal the editor emits: keeps it for the next subscriber when no pane heard it.
 *
 * @param editorRef - The project's editor actor.
 * @param kind - The pane the reveal is for.
 * @param target - The revealed component.
 */
export function holdUnheardReveal(
  editorRef: EditorStateMachineRef,
  kind: WorkbenchRevealKind,
  target: WorkbenchRevealTarget,
): void {
  const channel = channelsOf(editorRef)[kind];
  channel.held = channel.subscribers === 0 ? { target: targetOf(target), heldAt: performance.now() } : undefined;
}

/**
 * Subscribes a pane to its reveals: a held one first, then each one the editor emits.
 *
 * @param editorRef - The project's editor actor.
 * @param kind - The pane subscribing.
 * @param listener - Called with each revealed component.
 * @returns The unsubscribe function.
 */
export function subscribeWorkbenchReveal(
  editorRef: EditorStateMachineRef,
  kind: WorkbenchRevealKind,
  listener: (target: WorkbenchRevealTarget) => void,
): () => void {
  const channel = channelsOf(editorRef)[kind];
  channel.subscribers += 1;
  const subscription =
    kind === 'model'
      ? editorRef.on('modelComponentRevealRequested', (event) => {
          listener(targetOf(event));
        })
      : editorRef.on('kinematicsRevealRequested', (event) => {
          listener(targetOf(event));
        });
  const { held } = channel;
  channel.held = undefined;
  if (held && performance.now() - held.heldAt <= heldRevealLifetimeMilliseconds) {
    listener(held.target);
  }
  return () => {
    channel.subscribers -= 1;
    subscription.unsubscribe();
  };
}

/** Keeps a file reveal for a Files pane that has not mounted yet. */
export function holdUnheardFileReveal(editorRef: EditorStateMachineRef, target: WorkbenchFileRevealTarget): void {
  const channel = channelsOf(editorRef).files;
  // A mounted tree may hear the same editor event before the workspace listener.
  // Its acknowledgement prevents that event being held again, regardless of subscription order.
  channel.held = channel.handled === target ? undefined : { target, heldAt: performance.now() };
}

/** Subscribes Files to a pending reveal once, then to the editor's live file reveals. */
export function subscribeWorkbenchFileReveal(
  editorRef: EditorStateMachineRef,
  listener: (target: WorkbenchFileRevealTarget) => void,
  shouldHandleReveal?: () => boolean,
): () => void {
  const channel = channelsOf(editorRef).files;
  const deliver = (target: WorkbenchFileRevealTarget): void => {
    if (shouldHandleReveal && !shouldHandleReveal()) {
      return;
    }
    channel.handled = target;
    channel.held = undefined;
    listener({ path: target.path, expandTarget: target.expandTarget });
  };
  const subscription = editorRef.on('fileRevealRequested', deliver);
  const { held } = channel;
  if (held && performance.now() - held.heldAt <= heldRevealLifetimeMilliseconds) {
    deliver(held.target);
  } else {
    channel.held = undefined;
  }
  return () => {
    subscription.unsubscribe();
  };
}

/** A request for the Files pane's naming field: a new file in `parentPath` (`''` for the project root). */
export type WorkbenchNewFileRequest = Readonly<{ parentPath: string }>;

type NewFileChannel = {
  listener: ((request: WorkbenchNewFileRequest) => void) | undefined;
  held: HeldReveal<WorkbenchNewFileRequest> | undefined;
};

const newFileChannels = new WeakMap<EditorStateMachineRef, NewFileChannel>();

function newFileChannelOf(editorRef: EditorStateMachineRef): NewFileChannel {
  let channel = newFileChannels.get(editorRef);
  if (!channel) {
    channel = { listener: undefined, held: undefined };
    newFileChannels.set(editorRef, channel);
  }
  return channel;
}

/**
 * Hands a new file over to the Files pane's own naming field, the one creation flow (the phone Editor's New file). A
 * mounted Files pane opens its field at once; otherwise the request waits for the next Files pane to mount, as a held
 * reveal does, and lapses with it. Files opens the file it creates.
 *
 * @param editorRef - The project's editor actor.
 * @param request - The folder the new file goes in.
 */
export function requestWorkbenchNewFile(editorRef: EditorStateMachineRef, request: WorkbenchNewFileRequest): void {
  const channel = newFileChannelOf(editorRef);
  if (channel.listener) {
    channel.held = undefined;
    channel.listener(request);
    return;
  }
  channel.held = { target: request, heldAt: performance.now() };
}

/**
 * Subscribes a Files pane to new-file requests: a held one first, then each one made while it is mounted.
 *
 * @param editorRef - The project's editor actor.
 * @param listener - Opens the pane's naming field in the request's folder.
 * @returns The unsubscribe function.
 */
export function subscribeWorkbenchNewFile(
  editorRef: EditorStateMachineRef,
  listener: (request: WorkbenchNewFileRequest) => void,
): () => void {
  const channel = newFileChannelOf(editorRef);
  channel.listener = listener;
  const { held } = channel;
  channel.held = undefined;
  if (held && performance.now() - held.heldAt <= heldRevealLifetimeMilliseconds) {
    listener(held.target);
  }
  return () => {
    if (channel.listener === listener) {
      channel.listener = undefined;
    }
  };
}

/**
 * Runs a reveal's last step once its target has rendered: each frame it asks `locate` for the step, and runs it the
 * first time there is one. A cold pane renders its row only after the pane and each parent's listing have loaded,
 * which on a phone can take seconds, so it keeps asking for as long as a held reveal lives, and no longer.
 *
 * @param locate - The step to run, such as a scroll to the row, or `undefined` while the target has not rendered.
 * @returns Cancels the wait: call it when a newer reveal replaces this one or the pane unmounts.
 */
export function runWhenRendered(locate: () => (() => void) | undefined): () => void {
  const deadline = performance.now() + heldRevealLifetimeMilliseconds;
  let frame = 0;
  const attempt = (): void => {
    frame = requestAnimationFrame(() => {
      // A frame that comes after the reveal lapsed, such as the first one back from a hidden tab, scrolls nothing.
      if (performance.now() >= deadline) {
        return;
      }
      const step = locate();
      if (step) {
        step();
      } else {
        attempt();
      }
    });
  };
  attempt();
  return () => {
    cancelAnimationFrame(frame);
  };
}
