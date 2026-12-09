import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { Button } from '@taucad/ui/components/button';
import { ChatComposerStaticBar, staticReasoningLevelNames } from '#components/chat/chat-composer-static-bar.js';
import {
  chatComposerAddMenuTitle,
  chatComposerAddTriggerProps,
  chatComposerModelPillProps,
} from '@taucad/chat-ui/components/chat-input-styles';
import { reasoningLevelNames } from '#components/chat/chat-agent-sheet.js';

const composer = vi.hoisted((): { value: Record<string, unknown> } => ({ value: {} }));
vi.mock('#hooks/active-chat-provider.js', () => ({ useChatComposer: () => composer.value }));

const haiku = {
  id: 'anthropic/claude-haiku',
  name: 'Haiku 5.5',
  family: 'claude',
  provider: { id: 'anthropic', name: 'Anthropic' },
  isResolved: true,
  model: { configuration: { thinking: { type: 'adaptive' } } },
};

const renderBar = (isEmpty = true): HTMLElement =>
  render(
    <TooltipProvider>
      <ChatComposerStaticBar isEmpty={isEmpty} />
    </TooltipProvider>,
  ).container;

/** The classes a Button draws from these props, as the rich bar renders it. */
const classOf = (props: React.ComponentProps<typeof Button>): string[] =>
  render(<Button {...props} />)
    .container.querySelector('button')!
    .className.split(' ');

describe('ChatComposerStaticBar', () => {
  beforeEach(() => {
    composer.value = {
      model: { model: haiku, effort: undefined },
      execution: { execution: { kind: 'tau' } },
      kernel: { preference: 'auto' },
    };
  });

  it('draws the rich bar’s controls at rest, inert until the rich bar replaces it', () => {
    const container = renderBar();
    const bar = container.querySelector('[data-slot="composer-bar"]');
    expect(bar).toHaveAttribute('inert');
    /* The same Button props as the rich bar's + and model pill, so the swap moves no pixel. */
    expect(bar?.querySelector(`[aria-label="${chatComposerAddMenuTitle}"]`)).toHaveClass(
      ...classOf(chatComposerAddTriggerProps),
    );
    expect(bar?.querySelector('[data-slot="agent-trigger"]')).toHaveClass(...classOf(chatComposerModelPillProps));
    /* + then the model pill on the left (OP24); Send alone on the right. */
    const [left, right] = bar?.children ?? [];
    expect(left?.querySelector('[data-slot="agent-trigger"]')).not.toBeNull();
    expect(right?.querySelector('[aria-label="Send"]')).not.toBeNull();
    expect(right?.querySelector('[data-slot="agent-trigger"]')).toBeNull();
    expect(bar?.querySelector('[data-slot="trigger-model"]')).toHaveTextContent('Haiku 5.5');
  });

  it('leaves the kernel and the location to the + menu, as the rich composer does', () => {
    const bar = renderBar();
    expect(bar.querySelector('[data-slot="kernel-pill"]')).toBeNull();
    expect(bar.querySelector('[aria-label="Create in Home"]')).toBeNull();
  });

  it('refuses Send only while the input is empty, as the rich composer does', () => {
    expect(renderBar(true).querySelector('[aria-label="Send"]')).toHaveAttribute('aria-disabled', 'true');
    const filled = renderBar(false).querySelector('[aria-label="Send"]');
    expect(filled).toHaveAttribute('aria-disabled', 'false');
  });

  it('holds the model slot with a neutral bar while the name is unknown, and for another agent', () => {
    composer.value = {
      ...composer.value,
      model: { model: { ...haiku, name: '' }, effort: undefined },
    };
    const pending = renderBar();
    expect(pending.querySelector('[data-slot="trigger-model-placeholder"]')).toHaveClass('w-20');
    expect(pending.querySelector('[data-slot="trigger-model"]')).toBeNull();

    composer.value = {
      ...composer.value,
      model: { model: haiku, effort: undefined },
      execution: { execution: { kind: 'acp', agentId: 'codex' } },
    };
    expect(renderBar().querySelector('[data-slot="trigger-model-placeholder"]')).not.toBeNull();
  });

  it('shows the recommended level without a Recommended badge; the badge lives only in the model sheet (OP77)', () => {
    const opus = {
      ...haiku,
      name: 'Opus 5.5',
      model: {
        provider: { id: 'anthropic' },
        support: { reasoning: { levels: ['low', 'medium', 'high'] } },
        configuration: { thinking: { type: 'adaptive' }, outputConfig: { effort: 'medium' } },
      },
    };
    composer.value = { ...composer.value, model: { model: opus, effort: 'medium' } };
    const trigger = renderBar().querySelector('[data-slot="agent-trigger"]');
    expect(trigger?.querySelector('[data-slot="trigger-level"]')).not.toBeNull();
    expect(trigger).not.toHaveTextContent('Recommended');
  });

  /* The bar is a copy of the rich bar's resting face, so the copy's words are pinned to the originals. */
  it('uses the agent sheet’s level names', () => {
    expect(staticReasoningLevelNames).toEqual(reasoningLevelNames);
  });
});
