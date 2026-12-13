// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolWebSearch } from '#routes/w.$workspace.$project/chat-message-tool-web-search.js';
import { registrableDomain } from '#routes/w.$workspace.$project/web-source-link.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type WebSearchInvocation = ToolInvocation<typeof toolName.webSearch>;

const query = 'M3 heat-set insert hole diameter PETG';

const renderSearch = (part: WebSearchInvocation) => render(<ChatMessageToolWebSearch part={admittedForTest(part)} />);

afterEach(cleanup);

describe('ChatMessageToolWebSearch', () => {
  it('says what it is searching for while it runs, quoted and upright', () => {
    renderSearch({ toolCallId: 's1', state: 'input-streaming', input: { query } });
    expect(screen.getByText('Searching').parentElement).toHaveTextContent(`Searching “${query}”…`);
    expect(document.querySelector('.italic')).toBeNull();
    cleanup();

    renderSearch({ toolCallId: 's1', state: 'input-streaming', input: {} } as WebSearchInvocation);
    expect(screen.getByText('Searching').parentElement).toHaveTextContent('Searching the web…');
  });

  it('says it found no results for the query, with nothing to open when the line holds the query', () => {
    renderSearch({ toolCallId: 's1', state: 'output-available', input: { query }, output: [] });
    expect(screen.getByText('Searched').parentElement).toHaveTextContent(`Searched “${query}” · no results`);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens a long query with no results to the whole query', async () => {
    const user = userEvent.setup();
    const long = 'M3 heat-set insert hole diameter for PETG printed at 0.2 mm layers';
    renderSearch({ toolCallId: 's1', state: 'output-available', input: { query: long }, output: [] });

    await user.click(screen.getByRole('button', { name: `Searched “${long}” · no results` }));
    expect(screen.getAllByText(`“${long}”`).some((element) => element.tagName === 'P')).toBe(true);
  });

  it('names each source by its registrable domain with its title, and opens the rest from a control', async () => {
    const user = userEvent.setup();
    const sources = [
      'https://help.prusa3d.com/article/inserts',
      'https://www.youtube.com/watch?v=1',
      'https://www.cnckitchen.com/blog/inserts',
      'https://ruthex.de/en/inserts',
      'https://www.reddit.com/r/3Dprinting',
      'https://www.mcmaster.com/inserts',
      'https://hackaday.com/inserts',
      'https://www.printables.com/model/1',
      'https://www.thingiverse.com/thing/2',
      'https://www.instructables.com/inserts',
    ].map((url, index) => ({ url, title: `Source ${String(index + 1)}`, content: '' }));
    renderSearch({ toolCallId: 's1', state: 'output-available', input: { query }, output: sources });

    await user.click(screen.getByRole('button', { name: `Searched “${query}”` }));
    // The opened body leads with the whole query.
    expect(screen.getAllByText(`“${query}”`).some((element) => element.tagName === 'P')).toBe(true);
    expect(screen.getByText('prusa3d.com')).toBeVisible();
    expect(screen.getByText('youtube.com')).toBeVisible();
    expect(screen.queryByText('instructables.com')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getByText('instructables.com')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    expect(document.body.textContent).not.toMatch(/\.\.\./u);
  });

  it('names what it could not search for', () => {
    renderSearch({
      toolCallId: 's1',
      state: 'output-error',
      input: { query: 'PETG warping' },
      errorText: JSON.stringify({ errorCode: 'WEB_SEARCH_FAILED', message: 'Web search is unavailable right now.' }),
    });
    expect(
      screen.getByRole('button', { name: 'Couldn’t search for “PETG warping” · Web search is unavailable right now' }),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/WEB_SEARCH|errorCode/u);
  });
});

describe('registrableDomain', () => {
  it.each([
    ['https://help.prusa3d.com/a', 'prusa3d.com'],
    ['https://www.youtube.com/watch', 'youtube.com'],
    ['https://www.bbc.co.uk/news', 'bbc.co.uk'],
    ['https://ruthex.de', 'ruthex.de'],
    ['http://192.168.1.4:8080/', '192.168.1.4'],
    ['help.pru', undefined],
  ])('reads %s as %s', (url, domain) => {
    expect(registrableDomain(url)).toBe(domain);
  });
});
