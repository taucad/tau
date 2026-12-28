import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { scalarReasons } from '@taucad/scalar-core';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ParameterLevelInfo } from '#parameters/parameter-level-info.jsx';
import { describeParameterLevel } from '#parameters/parameter-level-text.js';
import type { ParameterLevel, ParameterLevelSource } from '#parameters/rjsf-context.js';

const levelStore = (initial?: ParameterLevel) => {
  let level = initial;
  const listeners = new Set<() => void>();
  const source: ParameterLevelSource = {
    level: (pointer) => (pointer === '/width' ? level : undefined),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    listeners,
    set(next: ParameterLevel | undefined) {
      level = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

const renderInfo = (source: ParameterLevelSource, pointer = '/width') =>
  render(
    <TooltipProvider>
      <ParameterLevelInfo source={source} pointer={pointer} name='Width' />
    </TooltipProvider>,
  );

describe('ParameterLevelInfo', () => {
  it.each([
    ['pose', 'transform-only', 'Width: updates instantly while dragging'],
    ['exact', 'lifted', 'Width: updates instantly while dragging'],
    // No view draws an estimate between rebuilds yet, so this level rebuilds like the next one.
    ['first-order', 'no-rule', 'Width: rebuilds the model'],
    ['structural', 'count', 'Width: rebuilds the model'],
  ] as const)('should name a parameter that is %s by what a drag does', (level, reason, name) => {
    renderInfo(levelStore({ level, reason }).source);
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('should show nothing for a parameter with no level, and follow the levels as they come and go', () => {
    const store = levelStore();
    const { container, unmount } = renderInfo(store.source);
    expect(container).toBeEmptyDOMElement();

    act(() => {
      store.set({ level: 'exact', reason: 'lifted' });
    });
    expect(screen.getByRole('button')).toHaveAccessibleName('Width: updates instantly while dragging');
    act(() => {
      store.set({ level: 'structural', reason: 'check-failed' });
    });
    expect(screen.getByRole('button')).toHaveAccessibleName('Width: rebuilds the model');
    act(() => {
      store.set(undefined);
    });
    expect(container).toBeEmptyDOMElement();

    unmount();
    expect(store.listeners.size).toBe(0);
  });

  it('should keep its glyph and change its words alone while a new build has no preview yet', () => {
    const level = { level: 'exact', reason: 'lifted' } as const;
    const store = levelStore(level);
    renderInfo(store.source);
    const button = screen.getByRole('button');
    const glyph = button.innerHTML;
    act(() => {
      store.set({ ...level, blocked: 'no-program' });
    });
    // The same element, so an open tooltip stays open.
    expect(screen.getByRole('button')).toBe(button);
    expect(button).toHaveAccessibleName('Width: no quick preview right now');
    expect(button.innerHTML).toBe(glyph);
    act(() => {
      store.set({ ...level, blocked: 'other-view' });
    });
    expect(button).toHaveAccessibleName('Width: rebuilds the model');
    expect(button.innerHTML).not.toBe(glyph);
  });

  it('should say why on keyboard focus, and close on Escape', async () => {
    renderInfo(levelStore({ level: 'structural', reason: 'count' }).source);
    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Rebuilds the modelIt sets how many of something there are, so faces can appear or disappear.',
    );
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});

describe('ParameterInfo', () => {
  it('should open on a tap, which hovers nothing, and close on the next one or on one elsewhere', async () => {
    const user = userEvent.setup();
    const tap = async (target: Element): Promise<void> => user.pointer({ keys: '[TouchA]', target });
    renderInfo(levelStore({ level: 'structural', reason: 'count' }).source);
    const glyph = screen.getByRole('button');
    await tap(glyph);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('It sets how many of something there are');
    await tap(glyph);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await tap(glyph);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await tap(document.body);
    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });
  });

  it('should open for a mouse on hover and close on its press, as every tooltip does', async () => {
    const user = userEvent.setup();
    renderInfo(levelStore({ level: 'structural', reason: 'count' }).source);
    const glyph = screen.getByRole('button');
    await user.hover(glyph);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await user.click(glyph);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});

describe('describeParameterLevel', () => {
  const general = describeParameterLevel({ level: 'structural', reason: 'a-later-code' }).why;

  it.each(scalarReasons)('should have words of its own for %s, not the code', (reason) => {
    const { why } = describeParameterLevel({ level: 'structural', reason });
    expect(why).not.toBe(general);
    expect(why).toMatch(/^[A-Z].*\.$/u);
    expect(why).not.toMatch(/\w-\w/u);
  });

  it('should say why a parameter the view could follow is rebuilt for now, and nothing new of one it cannot', () => {
    const words = (level: ParameterLevel['level'], blocked: ParameterLevel['blocked']) =>
      describeParameterLevel({ level, reason: 'lifted', ...(blocked === undefined ? {} : { blocked }) }).why;
    const why = [undefined, 'no-program', 'other-view', 'failed-build'] as const;
    expect(new Set(why.map((blocked) => words('exact', blocked))).size).toBe(4);
    expect(words('structural', 'other-view')).toBe(words('structural', undefined));
  });

  it('should not say that a drag rebuilds the model after a failed build, when nothing follows one', () => {
    expect(describeParameterLevel({ level: 'pose', reason: 'transform-only', blocked: 'failed-build' })).toEqual({
      isPreviewable: true,
      title: 'No quick preview right now',
      why: 'The last build failed, so the view follows a drag again once the model builds.',
    });
  });

  it('should say something true of a code it does not know', () => {
    expect(general).toBe('Tau cannot preview it without a rebuild.');
    expect(describeParameterLevel({ level: 'exact', reason: 'a-later-code' }).why).toBe(
      'The model is rebuilt when you let go.',
    );
  });
});
