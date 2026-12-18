import { act, within } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { HomeChatComposer, homeComposerEndId } from '#routes/_index/home-chat-composer.js';
import type { EarlyChatInput } from '#components/chat/chat-early-input.js';
import { marketingIdeaStorageKey } from '#lib/marketing-idea.js';

const send = vi.hoisted(() => vi.fn());
/* The draft owner's surface the early input reads: its sends, and an empty draft to select from. */
const draftActorRef = {
  send,
  getSnapshot: () => ({ context: { draftText: '', draftAttachments: [] } }),
  subscribe: () => ({ unsubscribe: () => undefined }),
};
const composer = {
  draftActorRef,
  model: {
    model: {
      id: 'anthropic/claude-haiku',
      name: 'Haiku 5.5',
      family: 'claude',
      provider: { id: 'anthropic', name: 'Anthropic' },
      isResolved: true,
    },
    effort: undefined,
  },
  execution: { execution: { kind: 'tau' } },
  kernel: { preference: 'auto' },
};
vi.mock('#hooks/active-chat-provider.js', () => ({ useChatComposer: () => composer }));

const composerModule = vi.hoisted(() => ({
  /** Every held import of the mocked rich composer. */
  resolvers: [] as Array<() => void>,
  resolve(): void {
    for (const resolve of this.resolvers.splice(0)) {
      resolve();
    }
  },
  adopted: [] as EarlyChatInput[],
  requests: 0,
}));
const richComposerMock = vi.hoisted(() => async () => {
  composerModule.requests += 1;
  // The import the component under test awaits; held open so the pre-composer window is observable.
  await new Promise<void>((resolve) => {
    composerModule.resolvers.push(resolve);
  });
  return {
    NewProjectChatComposer: ({ adoptedEarlyInput }: { readonly adoptedEarlyInput: EarlyChatInput }) => {
      composerModule.adopted.push(adoptedEarlyInput);
      return 'Rich composer';
    },
  };
});
vi.mock('#components/chat/new-project-chat-composer.js', richComposerMock);

describe('Home chat composer', () => {
  beforeEach(() => {
    send.mockClear();
    composerModule.adopted.length = 0;
    sessionStorage.clear();
  });

  /* PL5: the rich composer's chunk is fetched when Home's module evaluates, beside hydration, not after it mounts. */
  it("should request the rich composer when Home's module evaluates in a browser, before anything mounts", async () => {
    vi.resetModules();
    // `vi.resetModules` keeps a module mock's evaluated factory, so the fresh graph gets the mock registered again.
    vi.doMock('#components/chat/new-project-chat-composer.js', richComposerMock);
    composerModule.requests = 0;
    await import('#routes/_index/home-chat-composer.js');
    await vi.waitFor(() => {
      expect(composerModule.requests).toBe(1);
    });
  });

  /* R2: the served composer has the rich one's shape — the box and its bar at rest —
   * so nothing below it moves when the rich composer arrives. R11: it asks for focus at first paint. */
  it('should serve the composer bar at rest, with the kernel and location under +, around an autofocusing input', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(
      <TooltipProvider>
        <HomeChatComposer />
      </TooltipProvider>,
    );
    expect(container.querySelector('textarea')).toHaveAttribute('autofocus');
    const bar = container.querySelector('[data-slot="composer-bar"]')!;
    expect(bar).toHaveAttribute('inert');
    expect(bar.querySelector('[aria-label="Add context"]')).not.toBeNull();
    expect(bar.querySelector('[aria-label="Create in Home"]')).toBeNull();
    expect(bar.querySelector('[data-slot="kernel-pill"]')).toBeNull();
    expect(bar.querySelector('[data-slot="trigger-model"]')).toHaveTextContent('Haiku 5.5');
    expect(bar.querySelector('[aria-label="Send"]')).toHaveAttribute('aria-disabled', 'true');
    /* + and the model pill together on the left, Send alone on the right (OP24). */
    const [left, right] = bar.children;
    expect(left?.querySelector('[data-slot="trigger-model"]')).not.toBeNull();
    expect(right?.querySelector('[data-slot="trigger-model"]')).toBeNull();
  });

  /* Gate finding 1 (#1562): first paint waits until the parser has passed the whole composer. */
  it('should hold first paint until the parser reaches the marker after the composer', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(
      <TooltipProvider>
        <HomeChatComposer />
      </TooltipProvider>,
    );
    const expectLink = container.querySelector('link[rel="expect"]');
    expect(expectLink).toHaveAttribute('blocking', 'render');
    expect(expectLink).toHaveAttribute('href', `#${homeComposerEndId}`);
    const marker = container.querySelector(`#${homeComposerEndId}`)!;
    expect(marker).toHaveAttribute('hidden');
    /* Everything the first paint must show whole comes before the marker in document order. */
    for (const part of [
      container.querySelector('textarea')!,
      container.querySelector('[data-slot="composer-bar"]')!,
      container.querySelector('[data-slot="trigger-model"]')!,
    ]) {
      expect(part.compareDocumentPosition(marker)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it('should not autofocus the served input on a surface that opts out', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(
      <TooltipProvider>
        <HomeChatComposer enableAutoFocus={false} />
      </TooltipProvider>,
    );
    expect(container.querySelector('textarea')).not.toHaveAttribute('autofocus');
  });

  it('should serve a native input, hold text typed before the composer arrives and hand it over', async () => {
    const content = (
      <TooltipProvider>
        <HomeChatComposer />
      </TooltipProvider>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(content);
    /* The contract's first action is an input that accepts and retains text, so it has to be in the
     * served markup rather than in a chunk the browser has yet to fetch. */
    expect(container.querySelector('textarea[aria-label="Chat message"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Rich composer');
    document.body.append(container);
    const input = within(container).getByRole<HTMLTextAreaElement>('textbox');
    Object.assign(input, {
      tauHandOff: { edited: false, composing: false, submitQueued: false, acceptedAt: undefined },
    });
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, content, { onRecoverableError });
    try {
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        input.value = 'A bracket for a 3 mm shaft';
        Object.assign(input, {
          tauHandOff: { edited: true, composing: false, submitQueued: false, acceptedAt: undefined },
        });
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      expect(within(container).getByRole('textbox')).toBe(input);
      expect(input.value).toBe('A bracket for a 3 mm shaft');

      await act(async () => {
        composerModule.resolve();
        await Promise.resolve();
      });
      await within(container).findByText('Rich composer');
      expect(composerModule.adopted.map((input_) => input_.text)).toEqual(['A bracket for a 3 mm shaft']);
      expect(send).toHaveBeenCalledExactlyOnceWith({
        type: 'setDraftText',
        text: 'A bracket for a 3 mm shaft',
        adoptedEdit: true,
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  /* The marketing homepage's composer leaves its idea in session storage; Home shows it once and does not send it. */
  it('should prefill the idea handed over by the marketing homepage, clear it and leave sending to the visitor', async () => {
    sessionStorage.setItem(marketingIdeaStorageKey, 'A wall bracket for a 20 mm tube');
    /* A fresh module graph, so resolving its rich composer leaves the other tests' held import pending. */
    vi.resetModules();
    vi.doMock('#components/chat/new-project-chat-composer.js', richComposerMock);
    const held = composerModule.resolvers.length;
    const { HomeChatComposer: FreshComposer } = await import('#routes/_index/home-chat-composer.js');
    const { TooltipProvider: FreshTooltipProvider } = await import('@taucad/ui/components/tooltip');
    const content = (
      <FreshTooltipProvider>
        <FreshComposer />
      </FreshTooltipProvider>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(content);
    /* The served page cannot see session storage: the idea arrives with the bundle. */
    expect(container.querySelector('textarea')).toHaveValue('');
    document.body.append(container);
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, content, { onRecoverableError });
    try {
      await act(async () => {
        for (const resolve of composerModule.resolvers.splice(held)) {
          resolve();
        }
        await Promise.resolve();
      });
      await within(container).findByText('Rich composer');
      expect(composerModule.adopted).toMatchObject([
        { text: 'A wall bracket for a 20 mm tube', edited: true, submitQueued: false },
      ]);
      expect(sessionStorage.getItem(marketingIdeaStorageKey)).toBeNull();
      /* The draft takes the idea as an edit; no send, start or submit event follows it. */
      expect(send.mock.calls).toEqual([
        [{ type: 'setDraftText', text: 'A wall bracket for a 20 mm tube', adoptedEdit: true }],
      ]);
      expect(onRecoverableError).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
