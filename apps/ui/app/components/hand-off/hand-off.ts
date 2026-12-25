import { pageProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import { draftHintReaderSource } from '#lib/frame-hint-draft.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';

/**
 * The hand-off contract (progressive loading architecture P4), as DOM: a native input in the document accepts text
 * from first paint, and the rich surface that replaces it adopts its state in one commit.
 *
 * What is handed over is a {@link HandOffSnapshot}: the value, the selection and its direction, focus, the scroll
 * position and a queued submit. An open IME composition is not handed over; adoption waits until it closes
 * ({@link isHandOffComposing}). Keys typed before any bundle runs reach no listener, so the record of them is kept on
 * the element itself ({@link HandOffState}), by the inline script ({@link handOffScript}) that is served right after
 * the input, or by {@link installHandOffTracker} for an input the bundle created. The two are one recorder in two
 * spellings, and a parity test holds them to the same state over every event sequence.
 *
 * A surface that queues a send can also draw it (A15d, C10): inside a box marked {@link handOffBoxAttribute} the
 * recorder marks the box while a send is queued ({@link queuedSendAttribute}) and while the input holds text
 * ({@link earlyTextAttribute}), queues one on a tap on the box's Send ({@link handOffSendAttribute}) as on Enter, and cancels the send on Escape anywhere in the box (Send keeps focus after a keyboard tap) as on an edit, writing
 * {@link queuedSendCancelledStatus} into the box's status slot. A queued send itself is not said: while a project opens
 * only its cancellation is (Progressive Loading Policy rule 22); Send's pending state and the box's mark show it. A box that also carries {@link draftHintAttribute} has the served input paint the stored draft
 * (the draft hint) into an empty input before first paint, as prefilled text rather than an edit; only the served
 * script paints, since an input the bundle creates is past first paint. Outside such a box Escape still cancels a
 * queued send, and nothing is drawn.
 *
 * This module imports only the timing recorder and the draft hint's reader, so a route can serve the native input
 * without the rich surface.
 *
 * @module
 */

/** What the element records about itself before and after any bundle is here. */
export type HandOffState = {
  /** Any input, including type-then-delete back to the served value. */
  edited: boolean;
  /** A composition is open. */
  composing: boolean;
  /** Plain Enter was pressed with text in the input and nothing has changed it since: a send waits for the adopter. */
  submitQueued: boolean;
  /** `performance.now()` of the first frame the input was drawn and could take text, once that frame has run. */
  acceptedAt: number | undefined;
  /** The stored draft the served script painted into the input (A15d), set only when it painted one. */
  prefill?: string;
  /** The chat the painted draft belongs to, or `''`; set with {@link HandOffState.prefill}. */
  prefillChat?: string;
  /**
   * STO-25 E2d: the input lane (the `admissionOrder` flag) owns this input's Send, so its text is unbound: it keeps a
   * different stored draft of the chat it binds to. Set by the lane, never by the recorder.
   */
  unbound?: true;
};

/** A native input that carries its own record. */
export type HandOffElement = HTMLTextAreaElement & { tauHandOff?: HandOffState };

/** Per-surface choices the recorder makes. */
export type HandOffOptions = {
  /**
   * Take plain Enter as a send that waits for the adopter, as the rich surface does with a fine pointer. A surface
   * whose adopter cannot send yet leaves Enter as a line break.
   */
  readonly queueSubmit: boolean;
};

/** Everything the adopter takes over, read in one go. */
export type HandOffSnapshot = {
  readonly text: string;
  readonly edited: boolean;
  readonly focused: boolean;
  /** Nothing held focus: the adopter may take it if it would have on mount. */
  readonly focusUnclaimed: boolean;
  readonly start: number;
  readonly end: number;
  readonly direction: 'forward' | 'backward' | 'none';
  readonly scrollTop: number;
  readonly submitQueued: boolean;
  /** The text is the stored draft the served page painted (A15d), unedited: not an edit, so the record still wins. */
  readonly prefilled?: boolean;
  /** The chat a painted draft belongs to, where the hint names one. */
  readonly prefilledChatId?: ChatName;
  /** E2d: the text is unbound ({@link HandOffState.unbound}). */
  readonly unbound?: true;
};

/** The User Timing mark the recorder leaves at the first frame a native input could take text; the harness reads it. */
export const inputAcceptedMarkName = 'tau.input.accepted';

/** Marks the box a surface draws its queued send in (A15d): the recorder marks it and writes its status. */
export const handOffBoxAttribute = 'data-hand-off-box';
/** Set on the box while a send is queued; Send shows its pending state. */
export const queuedSendAttribute = 'data-queued-send';
/** Set on the box while the input holds text, typed or painted, so Send is not drawn as refusing. */
export const earlyTextAttribute = 'data-early-text';
/** On the box: the served input paints the stored draft (the draft hint) into an empty input before first paint. */
export const draftHintAttribute = 'data-draft-hint';
/**
 * Marks the box's Send: a tap or click on it queues a send as plain Enter does (operator decision 2026-12-02, Brain
 * `research/cloud-open-loading-states.md`). Under a coarse pointer return is a line break (Q15), so on a phone this
 * Send is the only way to queue one before the adopter is here.
 */
export const handOffSendAttribute = 'data-hand-off-send';
/**
 * Dispatched on the input when a tap on the box's Send has queued a send, for a listener that acts on a queued send
 * as it is made (the input lane), as it does on Enter's `keydown`.
 */
export const queuedSendEventName = 'tauhandoffsend';
/** The box's status slot, which says a queued send's cancellation aloud. */
export const queuedSendStatusSlot = 'queued-send-status';
/** What the status says once Escape cancels a queued send: an emptied status says nothing. The next edit clears it. */
export const queuedSendCancelledStatus = 'Send cancelled.';

/*
 * One document listener pair serves every box (the first recorder installs it, served or bundled, under this flag on
 * the document): a tap on a box's Send, or an Escape anywhere in a box, is passed to the recorded inputs in that box as
 * these events. No input is held by the document, so a removed box goes with its input, and an input moved to another
 * box answers there.
 */
const boxDelegateFlag = 'tauHandOffBox';
const boxTapEventName = 'tauhandofftap';
const boxEscapeEventName = 'tauhandoffescape';

/*
 * The box's part of a queuing recorder (A15d), in the served spelling: `bx` finds the marked box where the input is
 * now (a slot can move it), `q` sets the queued send and draws it, `tx` marks text. Fixed source: no interpolated
 * input.
 */
const boxScript =
  `const bx=()=>input.closest('[${handOffBoxAttribute}]');const b0=bx();` +
  `if(b0&&b0.hasAttribute('${draftHintAttribute}')&&input.value===''){const h=(${draftHintReaderSource})(location);if(h.text!==''){input.value=h.text;state.prefill=h.text;state.prefillChat=h.chatId}}` +
  `const q=(v,c)=>{state.submitQueued=v;const box=bx();if(!box)return;const st=box.querySelector('[data-slot=${queuedSendStatusSlot}]');if(st)st.textContent=c?${JSON.stringify(queuedSendCancelledStatus)}:'';if(v)box.setAttribute('${queuedSendAttribute}','');else box.removeAttribute('${queuedSendAttribute}')};` +
  `const tx=()=>{const box=bx();if(!box)return;const e=input.value.trim()==='';if(e)box.removeAttribute('${earlyTextAttribute}');else box.setAttribute('${earlyTextAttribute}','');const sd=box.querySelector('[${handOffSendAttribute}]');if(sd)sd.setAttribute('aria-disabled',String(e))};tx();` +
  `if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',tx,{once:true});` +
  `input.addEventListener('input',()=>{tx();if(bx())q(false)});` +
  `if(!document.${boxDelegateFlag}){document.${boxDelegateFlag}=true;const to=(t,n)=>{const box=t&&t.closest?t.closest('[${handOffBoxAttribute}]'):null;if(box)for(const i of box.querySelectorAll('textarea'))if(i.closest('[${handOffBoxAttribute}]')===box)i.dispatchEvent(new Event(n))};` +
  `document.addEventListener('click',(event)=>{const t=event.target;if(t&&t.closest&&t.closest('[${handOffSendAttribute}]'))to(t,'${boxTapEventName}')});` +
  `document.addEventListener('keydown',(event)=>{if(event.key==='Escape')to(event.target,'${boxEscapeEventName}')})}` +
  `input.addEventListener('${boxTapEventName}',()=>{q(input.value.trim()!=='');if(state.submitQueued)input.dispatchEvent(new Event('${queuedSendEventName}'))});` +
  `input.addEventListener('${boxEscapeEventName}',()=>{if(state.submitQueued)q(false,true)});`;

/** Where the served script finds its input: the element just before it, or the one textarea inside that element. */
export type HandOffScriptTarget = 'previous-sibling' | 'within-previous-sibling';

/*
 * The served spelling of `installHandOffTracker`. Keep the two in step: the parity test plays every sequence through
 * both. It runs before error reporting, so every access that could throw is guarded and it never throws.
 */
const scriptBody = (target: string, queueSubmit: boolean): string =>
  `(()=>{try{const input=${target};if(!input||input.tauHandOff)return;const state=input.tauHandOff={edited:false,composing:false,submitQueued:false,acceptedAt:undefined};` +
  `input.addEventListener('input',()=>{state.edited=true;state.submitQueued=false});` +
  `input.addEventListener('compositionstart',()=>{state.composing=true});` +
  `input.addEventListener('compositionend',()=>{state.composing=false});` +
  (queueSubmit
    ? boxScript +
      `input.addEventListener('keydown',(event)=>{if(event.key==='Escape'){if(state.submitQueued)q(false,true);return}if(event.key!=='Enter'||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||event.isComposing||event.keyCode===229||(typeof matchMedia==='function'&&matchMedia('(pointer: coarse)').matches))return;event.preventDefault();` +
      `q(input.value.trim()!=='')});`
    : '') +
  `const mark=()=>{if(input.getClientRects().length===0)return false;const time=performance.now();state.acceptedAt=time;try{if(performance.getEntriesByName('${inputAcceptedMarkName}','mark').length===0)performance.mark('${inputAcceptedMarkName}',{startTime:time})}catch{}return true};` +
  `requestAnimationFrame(()=>{try{if(mark()||typeof ResizeObserver!=='function')return;const observer=new ResizeObserver(()=>{if(mark())observer.disconnect()});observer.observe(input)}catch{}})}catch{}})()`;

/**
 * The inline script served right after a native input. It has no interpolated input: its source is fixed per target
 * and option, and each served spelling's CSP hash is listed in `#lib/inline-script-hashes`.
 *
 * @param target - Where the input is, relative to the script.
 * @param options - The surface's recorder choices.
 * @returns The script's source.
 */
export const handOffScript = (target: HandOffScriptTarget, options: HandOffOptions): string =>
  scriptBody(
    target === 'previous-sibling'
      ? 'document.currentScript.previousElementSibling'
      : `document.currentScript.previousElementSibling.querySelector('textarea')`,
    options.queueSubmit,
  );

/** Q15: under a coarse pointer return is a line break and only Send sends, in the rich surface and here alike. */
const isCoarsePointer = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;

/**
 * Keep the time the input can take text, and leave the first-input mark then unless a native input already left it
 * this document. An input the layout does not draw (a lane hidden at this width) takes no text: it marks nothing.
 *
 * @param element - The native input.
 * @param state - The input's record, which keeps the time too.
 * @returns Whether the input was drawn.
 */
const markAccepted = (element: HTMLElement, state: HandOffState): boolean => {
  if (element.getClientRects().length === 0) {
    return false;
  }
  const time = performance.now();
  state.acceptedAt = time;
  try {
    if (performance.getEntriesByName(inputAcceptedMarkName, 'mark').length === 0) {
      performance.mark(inputAcceptedMarkName, { startTime: time });
    }
  } catch {
    // A timeline that refuses the mark leaves the input working.
  }
  return true;
};

/**
 * Mark at the frame after now, or, for an input not drawn then, at the first layout that draws it (a hidden lane
 * shown later takes text from then).
 *
 * @param element - The native input.
 * @param state - The input's record.
 */
const markAcceptedNextFrame = (element: HTMLElement, state: HandOffState): void => {
  requestAnimationFrame(() => {
    if (markAccepted(element, state) || typeof ResizeObserver !== 'function') {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (markAccepted(element, state)) {
        observer.disconnect();
      }
    });
    observer.observe(element);
  });
};

/**
 * Draw a queued send in its box, as the served script does: the box's mark, and its status slot's words, which say only
 * a cancellation, once, when Escape ended the send.
 */
const drawQueuedSend = (box: Element | undefined, isQueued: boolean, isCancelled = false): void => {
  if (box === undefined) {
    return;
  }
  const status = box.querySelector(`[data-slot=${queuedSendStatusSlot}]`);
  if (status !== null) {
    status.textContent = isCancelled ? queuedSendCancelledStatus : '';
  }
  box.toggleAttribute(queuedSendAttribute, isQueued);
};

/**
 * Mark the box while the input holds text, as the served script does, and say whether its Send has anything to send.
 * The served script also runs this once the document is parsed: it runs right after the input, before the bar's Send.
 */
const markText = (element: HTMLTextAreaElement, box: Element | undefined): void => {
  const isEmpty = element.value.trim() === '';
  box?.toggleAttribute(earlyTextAttribute, !isEmpty);
  box?.querySelector(`[${handOffSendAttribute}]`)?.setAttribute('aria-disabled', String(isEmpty));
};

/** Pass an event in a box to the inputs recorded in that box, as the served script's `to` does. */
const passToBoxInputs = (target: Element, type: string): void => {
  const box = target.closest(`[${handOffBoxAttribute}]`);
  if (box === null) {
    return;
  }
  for (const input of box.querySelectorAll('textarea')) {
    if (input.closest(`[${handOffBoxAttribute}]`) === box) {
      input.dispatchEvent(new Event(type));
    }
  }
};

/** Install the one document listener pair every box shares, unless a recorder, served or bundled, already did. */
const installBoxDelegate = (): void => {
  if (Reflect.get(document, boxDelegateFlag) === true) {
    return;
  }
  Reflect.set(document, boxDelegateFlag, true);
  document.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest(`[${handOffSendAttribute}]`) !== null) {
      passToBoxInputs(event.target, boxTapEventName);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && event.target instanceof Element) {
      passToBoxInputs(event.target, boxEscapeEventName);
    }
  });
};

/**
 * Record an input the bundle created, as the served script records a served one. Idempotent: an input that already
 * carries a record, from the script or an earlier call, keeps it.
 *
 * @param element - The native input.
 * @param options - The surface's recorder choices.
 * @returns The input's record.
 */
export const installHandOffTracker = (element: HandOffElement, options: HandOffOptions): HandOffState => {
  if (element.tauHandOff) {
    return element.tauHandOff;
  }
  const state: HandOffState = { edited: false, composing: false, submitQueued: false, acceptedAt: undefined };
  element.tauHandOff = state;
  element.addEventListener('input', () => {
    state.edited = true;
    state.submitQueued = false;
  });
  element.addEventListener('compositionstart', () => {
    state.composing = true;
  });
  element.addEventListener('compositionend', () => {
    state.composing = false;
  });
  if (options.queueSubmit) {
    /* Found where the input is now: a slot can move it to another placeholder's box. */
    const boxOf = (): Element | undefined => element.closest(`[${handOffBoxAttribute}]`) ?? undefined;
    const setQueued = (isQueued: boolean, isCancelled = false): void => {
      state.submitQueued = isQueued;
      drawQueuedSend(boxOf(), isQueued, isCancelled);
    };
    markText(element, boxOf());
    element.addEventListener('input', () => {
      markText(element, boxOf());
      if (boxOf() !== undefined) {
        setQueued(false);
      }
    });
    /* A tap on the Send of the box the input is in now, or an Escape anywhere in it, passed on by the shared listener. */
    installBoxDelegate();
    element.addEventListener(boxTapEventName, () => {
      setQueued(element.value.trim() !== '');
      if (state.submitQueued) {
        element.dispatchEvent(new Event(queuedSendEventName));
      }
    });
    element.addEventListener(boxEscapeEventName, () => {
      if (state.submitQueued) {
        setQueued(false, true);
      }
    });
    element.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (state.submitQueued) {
          setQueued(false, true);
        }
        return;
      }
      if (
        event.key !== 'Enter' ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        /* Safari sends the Enter that commits a composition after compositionend, with isComposing false; the legacy
         * key code 229 is the only IME signal that keydown carries there. */
        Reflect.get(event, 'keyCode') === 229 ||
        isCoarsePointer()
      ) {
        return;
      }
      event.preventDefault();
      setQueued(element.value.trim() !== '');
    });
  }
  markAcceptedNextFrame(element, state);
  return state;
};

/**
 * Whether a composition is open that the browser can still deliver to: the input holds focus in the document. A
 * composition the input lost with its focus or its place is not waited for.
 *
 * @param element - The native input.
 * @returns Whether adoption must wait.
 */
export const isHandOffComposing = (element: HandOffElement): boolean =>
  element.tauHandOff?.composing === true && element.isConnected && document.activeElement === element;

/**
 * Read everything the adopter takes over.
 *
 * @param element - The native input.
 * @param focusedHint - Whether it held focus, for an input no longer in the document (moving it out drops focus).
 * @returns The snapshot.
 */
export const captureHandOff = (element: HandOffElement, focusedHint?: boolean): HandOffSnapshot => {
  const focused = element.isConnected ? document.activeElement === element : focusedHint === true;
  const active = document.activeElement;
  /* A painted draft nobody edited is not an edit (A15d): only text the person typed overrides the record. */
  const prefill = element.tauHandOff?.prefill;
  const isPrefilled =
    prefill !== undefined && prefill !== '' && element.value === prefill && element.tauHandOff?.edited !== true;
  /* The stored hint's chat, as its record names it. A name no record could carry says nothing about whose draft this
   * is, so the draft is not taken for a painted one: the chat's own record keeps it. */
  const prefillChat = element.tauHandOff?.prefillChat;
  const prefilledChat =
    prefillChat === undefined || prefillChat === ''
      ? { success: true, data: undefined }
      : chatNameSchema.safeParse(prefillChat);
  return {
    text: element.value,
    edited: element.tauHandOff?.edited === true || (element.value !== element.defaultValue && !isPrefilled),
    focused,
    focusUnclaimed: !focused && (active === null || active === document.body),
    start: element.selectionStart,
    end: element.selectionEnd,
    direction: element.selectionDirection,
    scrollTop: element.scrollTop,
    submitQueued: element.tauHandOff?.submitQueued === true && element.value.trim() !== '',
    ...(element.tauHandOff?.unbound === true ? { unbound: true } : {}),
    ...(isPrefilled && prefilledChat.success
      ? {
          prefilled: true,
          ...(prefilledChat.data === undefined ? {} : { prefilledChatId: prefilledChat.data }),
        }
      : {}),
  };
};

let inputAcceptedRecorded = false;
/** A wait for the mark is under way: an observer of the timeline, or one look two frames on. */
let inputAcceptedWaiting = false;

const tryRecordInputAccepted = (): boolean => {
  if (inputAcceptedRecorded) {
    return true;
  }
  try {
    const [mark] = performance.getEntriesByName(inputAcceptedMarkName, 'mark');
    if (mark === undefined) {
      return false;
    }
    inputAcceptedRecorded = true;
    pageProjectOpenPerformance().record('input.accepted', { start: 0, end: mark.startTime, outcome: 'ok' });
  } catch {
    // Diagnostic measurement never affects the input.
  }
  return true;
};

/**
 * Record once the mark is left: observe the timeline for it, where the browser lets marks be observed.
 *
 * @returns Whether the timeline is being observed.
 */
const recordWhenMarked = (): boolean => {
  try {
    if (typeof PerformanceObserver !== 'function' || !PerformanceObserver.supportedEntryTypes.includes('mark')) {
      return false;
    }
    const observer = new PerformanceObserver((entries) => {
      if (entries.getEntriesByName(inputAcceptedMarkName).length > 0 && tryRecordInputAccepted()) {
        observer.disconnect();
        inputAcceptedWaiting = false;
      }
    });
    observer.observe({ type: 'mark', buffered: true });
    return true;
  } catch {
    return false;
  }
};

/**
 * Record `tau.load.input.accepted` from navigation start to the first-input mark, once per document. Called by each
 * surface's bundle side when it first sees its native input. A bundle that runs before the mark exists — before the
 * input's first frame, or while the layout does not draw it — records when the mark is left; where the timeline
 * cannot be observed, it looks once more two frames later, and a later call looks again.
 */
export const recordInputAccepted = (): void => {
  if (tryRecordInputAccepted() || inputAcceptedWaiting) {
    return;
  }
  inputAcceptedWaiting = true;
  if (recordWhenMarked()) {
    return;
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      inputAcceptedWaiting = false;
      tryRecordInputAccepted();
    });
  });
};

/** Test seam: let the next {@link recordInputAccepted} record again. */
export const resetInputAcceptedForTest = (): void => {
  inputAcceptedRecorded = false;
  inputAcceptedWaiting = false;
};
