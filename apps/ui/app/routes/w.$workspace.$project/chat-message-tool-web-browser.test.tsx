// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import {
  browsedPagesOf,
  ChatMessageToolWebBrowser,
} from '#routes/w.$workspace.$project/chat-message-tool-web-browser.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type WebBrowserInvocation = ToolInvocation<typeof toolName.webBrowser>;

const failed = (reason: string): string => `[Extraction failed] ${reason}. Try a different source via web_search.`;

const renderBrowser = (part: WebBrowserInvocation) =>
  render(<ChatMessageToolWebBrowser part={admittedForTest(part)} />);

afterEach(cleanup);

describe('ChatMessageToolWebBrowser', () => {
  it('counts only the pages that loaded, and marks each failed page with its reason', async () => {
    const user = userEvent.setup();
    const urls = [
      'https://www.cnckitchen.com/blog/inserts',
      'https://ruthex.de/en/inserts',
      'https://reddit.com/r/3Dprinting/x',
      'https://bit.ly/3abc',
      'https://www.mcmaster.com/inserts',
    ];
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-available',
      input: { urls },
      output: [
        { url: urls[0]!, content: '# Heat-set inserts: hole sizes\n\nBody' },
        { url: urls[1]!, content: failed('HTTP 404 Not Found') },
        { url: urls[2]!, content: failed('HTTP 403 Forbidden') },
        { url: 'https://www.printables.com/model/123-insert-test', content: 'No heading here' },
        { url: urls[4]!, content: failed('Unsupported content type: application/zip') },
      ],
    });

    const header = screen.getByRole('button', { name: 'Read 2 of 5 pages' });
    // Some pages read: a warning, not a failure (R6).
    expect(header.querySelector('[data-tone="warning"]')).not.toBeNull();
    expect(header.querySelector('[data-tone="error"]')).toBeNull();
    await user.click(header);
    expect(screen.getByText('Heat-set inserts: hole sizes')).toBeVisible();
    expect(screen.getByText('HTTP 404 Not Found')).toBeVisible();
    // The page bit.ly redirected to, by its address rather than a bare name.
    expect(screen.getByText('/model/123-insert-test')).toBeVisible();
    expect(screen.queryByText('bit')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Extraction failed|web_search/u);
  });

  it('names a single page by its title, and shows where it is rather than its domain again', async () => {
    const user = userEvent.setup();
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-available',
      input: { urls: ['https://help.prusa3d.com/article/inserts'] },
      output: [{ url: 'https://help.prusa3d.com/article/inserts', content: '# Heat-set inserts | Prusa\n\nText' }],
    });

    await user.click(screen.getByRole('button', { name: 'Read Heat-set inserts | Prusa' }));
    expect(screen.getByText('help.prusa3d.com/article/inserts')).toBeVisible();
  });

  it('names a single untitled page by its address, linked to the page, with nothing more to open', () => {
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-available',
      input: { urls: ['https://help.prusa3d.com/article/inserts'] },
      output: [{ url: 'https://help.prusa3d.com/article/inserts', content: 'Plain text' }],
    });

    expect(screen.getByText('Read').parentElement).toHaveTextContent('Read help.prusa3d.com/article/inserts');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: /help\.prusa3d\.com\/article\/inserts/u })).toHaveAttribute(
      'href',
      'https://help.prusa3d.com/article/inserts',
    );
  });

  it('hides a URL still being typed', () => {
    renderBrowser({
      toolCallId: 'b1',
      state: 'input-streaming',
      input: { urls: ['https://help.prusa3d.com/a', 'https://help.pru'] },
    } as WebBrowserInvocation);
    expect(screen.getByText('Reading').parentElement).toHaveTextContent('Reading prusa3d.com…');
    cleanup();

    renderBrowser({
      toolCallId: 'b1',
      state: 'input-streaming',
      input: { urls: ['https://help.pru'] },
    } as WebBrowserInvocation);
    expect(screen.getByText('Reading').parentElement).toHaveTextContent('Reading pages…');
  });

  it('reads a call where no page loaded as a failed read, in the error tone', () => {
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-available',
      input: { urls: ['https://a.example/x', 'https://b.example/y'] },
      output: [
        { url: 'https://a.example/x', content: failed('HTTP 404 Not Found') },
        { url: 'https://b.example/y', content: failed('HTTP 403 Forbidden') },
      ],
    });

    const header = screen.getByRole('button', { name: 'Couldn’t read 2 pages' });
    expect(header.querySelector('[data-tone="error"]')).not.toBeNull();
    cleanup();

    renderBrowser({
      toolCallId: 'b1',
      state: 'output-available',
      input: { urls: ['https://www.cnckitchen.com/a'] },
      output: [{ url: 'https://www.cnckitchen.com/a', content: failed('HTTP 404 Not Found') }],
    });
    expect(screen.getByRole('button', { name: 'Couldn’t read cnckitchen.com · HTTP 404 Not Found' })).toBeVisible();
  });

  it('says read, not open, in every failure line', () => {
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-error',
      input: { urls: ['https://a.example/x', 'https://b.example/y', 'https://c.example/z'] },
      errorText: JSON.stringify({ errorCode: 'WEB_BROWSER_NO_RESULTS', message: 'No page could be read.' }),
    });
    expect(screen.getByRole('button', { name: /^Couldn’t read 3 pages · /u })).toBeVisible();
    cleanup();

    renderBrowser({
      toolCallId: 'b1',
      state: 'output-error',
      input: { urls: [] },
      errorText: 'No page could be read.',
    });
    expect(screen.getByRole('button', { name: /^Couldn’t read the page · /u })).toBeVisible();
    expect(document.body.textContent).not.toMatch(/open/iu);
  });

  it('names the site it could not read', () => {
    renderBrowser({
      toolCallId: 'b1',
      state: 'output-error',
      input: { urls: ['https://www.cnckitchen.com/a'] },
      errorText: JSON.stringify({
        errorCode: 'WEB_BROWSER_NO_RESULTS',
        message:
          'Could not extract content from the requested URLs: [Extraction failed] HTTP 404 Not Found. Try a different source via web_search.',
      }),
    });
    expect(screen.getByRole('button', { name: 'Couldn’t read cnckitchen.com · HTTP 404 Not Found' })).toBeVisible();
    expect(document.body.textContent).not.toMatch(/Extraction failed|web_search|WEB_BROWSER/u);
  });
});

describe('browsedPagesOf', () => {
  it('reads the final address, the title and a failure reason from the pages', () => {
    expect(
      browsedPagesOf([
        { url: 'https://a.example/final', content: 'intro\n## Section title\nbody' },
        { url: 'https://b.example/', content: failed('Too many redirects (over 5)') },
      ]),
    ).toEqual([
      { url: 'https://a.example/final', title: 'Section title' },
      { url: 'https://b.example/', failure: 'Too many redirects (over 5)' },
    ]);
  });
});
