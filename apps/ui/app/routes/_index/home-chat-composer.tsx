import { ChatEarlyInput } from '#components/chat/chat-early-input.js';
import { ChatComposerStaticBar } from '#components/chat/chat-composer-static-bar.js';
import { prefetchNewProjectComposer, useNewProjectComposer } from '#components/chat/use-new-project-composer.js';
import { warmSendOnIntent } from '#lib/warm-next-step.js';
import { takeMarketingIdea } from '#lib/marketing-idea.js';

/*
 * In a browser, the rich composer's chunk is requested as soon as Home's module evaluates, which is before hydration:
 * it downloads beside the entry's work instead of after the composer's host mounts. A failure here is the hook's to
 * retry and report.
 */
if (typeof document !== 'undefined') {
  prefetchNewProjectComposer();
}

/** The marker after Home's composer that first paint waits for (`rel=expect`). */
export const homeComposerEndId = 'home-composer-end';

/**
 * Home's composer, with the native input in the route's own bundle and the rich composer in none.
 *
 * `ChatEarlyInput` used to be rendered by `ChatTextarea`, so the whole composer graph — the rich
 * editor, the skills catalog, the file manager, the headless image service — had to be fetched and
 * evaluated before Home could accept a keystroke, even though the thing that accepts the keystroke
 * is a native textarea. Here the route imports only the native input and asks for the composer in
 * an effect, so that graph is a dynamic chunk: Home's static closure loses it, and the input that
 * satisfies the first-action contract is in the served document as before.
 *
 * The served composer has the rich one's final shape (R2): the native input sits in the rich composer's box over its
 * bar at rest, so the swap moves nothing. The native input takes focus at first paint with the rich
 * composer's outline (R11); adoption hands its text, caret and focus to the editor.
 *
 * The handover is unchanged and still belongs to `ChatEarlyInput`: this component only withholds
 * `isHostReady` until the module is here, so the native input keeps accepting and holding text until
 * there is something to hand it to, rather than being replaced by a pending boundary. An import
 * `useNewProjectComposer` cannot complete therefore leaves the native input standing with whatever
 * the user has typed, rather than taking the draft down with the chunk.
 *
 * An idea typed into the marketing homepage's composer arrives here (`#lib/marketing-idea`): the native input shows
 * it as an edit and adoption carries it into the draft. It is not sent; the visitor reads it and presses Send.
 */
export function HomeChatComposer({
  enableAutoFocus = true,
}: {
  readonly enableAutoFocus?: boolean;
}): React.JSX.Element {
  const Composer = useNewProjectComposer();

  return (
    <>
      {/* Hoisted to the head by React. Until the parser reaches the marker after the composer, Chromium holds
       * rendering, so on a slow CPU the first paint can never be a half-parsed composer: a kernel row cut
       * mid-chip, a box without its bar, a model trigger without its label (gate findings 1, #1562). The held
       * region ends at the composer, not the page, so the project list still streams in after first paint. A
       * browser without `rel=expect` ignores it. */}
      <link rel='expect' href={`#${homeComposerEndId}`} blocking='render' />
      {/* WP-12 step 2: the first keystroke is the intent to send (the input takes focus at first paint, so focus is
       * not), and the send's code, viewer and agent host included, is prefetched from here, once per page. */}
      <div
        className='space-y-4'
        onInputCapture={() => {
          warmSendOnIntent('project');
        }}
      >
        <ChatEarlyInput
          isHostReady={Composer !== undefined}
          enableAutoFocus={enableAutoFocus}
          takeHandedText={takeMarketingIdea}
          bar={({ isEmpty }) => <ChatComposerStaticBar isEmpty={isEmpty} />}
        >
          {(input) =>
            Composer === undefined ? null : <Composer adoptedEarlyInput={input} enableAutoFocus={enableAutoFocus} />
          }
        </ChatEarlyInput>
      </div>
      <span id={homeComposerEndId} hidden />
    </>
  );
}
