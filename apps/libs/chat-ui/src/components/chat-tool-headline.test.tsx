// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatToolHeadline } from '#components/chat-tool-headline.js';

const slot = (container: HTMLElement, name: string): HTMLElement | undefined =>
  container.querySelector<HTMLElement>(`[data-slot="tool-headline-${name}"]`) ?? undefined;

describe('ChatToolHeadline', () => {
  it('holds only the verb in the verb span, which never truncates', () => {
    const { container } = render(<ChatToolHeadline verb='Read' target='lid.scad' outcome='42 lines' />);

    const verb = slot(container, 'verb');
    expect(verb?.textContent).toBe('Read');
    expect(verb).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(verb).not.toHaveClass('truncate');
  });

  it('reads as one sentence, its spaces and separator text in the DOM', () => {
    const { container } = render(<ChatToolHeadline verb='Couldn’t' target='read lid.scad' outcome='not found' />);

    expect(container.firstElementChild?.textContent).toBe('Couldn’t read lid.scad · not found');
    expect(container.firstElementChild).toHaveAttribute('data-slot', 'tool-headline');
    expect(container.firstElementChild).toHaveClass('flex', 'min-w-0', 'items-baseline');
  });

  it('gives the target its title and a floor of at most 12 characters by default', () => {
    const { container } = render(<ChatToolHeadline verb='Read' target='enclosure/lid-with-hinges.scad' />);

    const target = slot(container, 'target');
    expect(target).toHaveAttribute('title', 'enclosure/lid-with-hinges.scad');
    expect(target?.textContent).toBe(' enclosure/lid-with-hinges.scad');
    expect(target).toHaveClass('truncate', 'whitespace-pre', 'shrink-[999]');
    expect(target?.style.minWidth).toBe('min(12ch, 100%)');
  });

  it('never cuts a target that fits its floor, and takes the floor and title the caller gives', () => {
    const short = render(<ChatToolHeadline verb='Read' target='a.ts' />);
    const shortTarget = slot(short.container, 'target');
    expect(shortTarget).toHaveClass('shrink-0');
    expect(shortTarget).not.toHaveClass('shrink-[999]');
    expect(shortTarget?.style.minWidth).toBe('');
    short.unmount();

    const { container } = render(
      <ChatToolHeadline
        verb='Called'
        target={<em>list_issues on linear</em>}
        targetText='list_issues on linear'
        targetFloor={8}
      />,
    );
    expect(slot(container, 'target')).toHaveAttribute('title', 'list_issues on linear');
    expect(slot(container, 'target')?.style.minWidth).toBe('min(8ch, 100%)');
  });

  it('begins the outcome with " · " and caps it at 60% of the line, untinted', () => {
    const { container } = render(<ChatToolHeadline verb='Exported' target='lid.stl' outcome='STL · 1.2 MB' />);

    const outcome = slot(container, 'outcome');
    expect(outcome?.textContent).toBe(' · STL · 1.2 MB');
    expect(outcome).toHaveClass('max-w-[60%]', 'shrink', 'truncate', 'whitespace-pre', 'text-muted-foreground');
  });

  it('draws only the parts it is given', () => {
    const { container } = render(<ChatToolHeadline verb='Stopped' outcome='read lid.scad' />);

    expect(slot(container, 'target')).toBeUndefined();
    expect(container.firstElementChild?.textContent).toBe('Stopped · read lid.scad');
  });

  it('sets a command or pattern target in the code face', () => {
    render(<ChatToolHeadline verb='Ran' target='npm test' isCode />);

    expect(screen.getByTitle('npm test')).toHaveClass('font-mono');
  });
});
