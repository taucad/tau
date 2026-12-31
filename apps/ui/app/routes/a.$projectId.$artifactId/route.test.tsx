// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as EnvironmentModule from '#environment.config.js';
import SharedArtifactRoute from '#routes/a.$projectId.$artifactId/route.js';

vi.mock('#environment.config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof EnvironmentModule>()),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the environment's own names
  ENV: { TAU_API_URL: 'https://api.tau.test' },
}));

const id = 'a1'.repeat(16);
const key = 'b2'.repeat(16);
const api = `https://api.tau.test/v1/artifacts/proj_1/${id}`;
const file = (path: string): string => `${api}/files?${new URLSearchParams({ key, path }).toString()}`;

const report = '# Loads\n\nIt holds.\n\n![Front view](views/front.png)\n\n[The part](part.step)\n';
const artifact = {
  title: 'Shelf bracket',
  number: 2,
  publishedAt: '2026-12-29T09:00:00.000Z',
  files: [
    { path: 'part.step', bytes: 2048 },
    { path: 'report.md', bytes: report.length },
    { path: 'report.pdf', bytes: 4096 },
    { path: 'views/back.png', bytes: 10 },
    { path: 'views/front.png', bytes: 10 },
  ],
};

const openPage = (hash: string, answer: (url: string) => Response | Promise<Response>): ReturnType<typeof vi.fn> => {
  const fetched = vi.fn(async (url: string, _options?: RequestInit) => answer(url));
  vi.stubGlobal('fetch', fetched);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/a/proj_1/${id}${hash}`]}>
        <Routes>
          <Route path='/a/:projectId/:artifactId' element={<SharedArtifactRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetched;
};

const shared = (url: string): Response =>
  url === `${api}?key=${key}` ? Response.json(artifact) : new Response(report);

describe('a shared artifact’s page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should show the report with its own pictures and the files to hand over, the PDF first', async () => {
    openPage(`#${key}`, shared);
    expect(await screen.findByRole('heading', { level: 1, name: 'Shelf bracket' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', file('report.pdf'));
    expect(await screen.findByRole('img', { name: 'Front view' })).toHaveAttribute('src', file('views/front.png'));
    const saved = screen.getAllByRole('listitem').flatMap((item) => [...item.querySelectorAll('a[download]')]);
    expect(saved.map((link) => link.getAttribute('download'))).toEqual(['report.pdf', 'part.step']);
  });

  it('should say a title once that the report begins with too', async () => {
    openPage(`#${key}`, (url) =>
      url === `${api}?key=${key}` ? Response.json(artifact) : new Response(report.replace('Loads', artifact.title)),
    );
    expect(await screen.findByText('It holds.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: artifact.title })).toHaveLength(1);
  });

  it('should let all pictures be cycled through from any of them', async () => {
    openPage(`#${key}`, shared);
    await userEvent.click(await screen.findByRole('button', { name: 'Open back.png' }));
    expect(await screen.findByText('1 / 2')).toBeInTheDocument();
  });

  it('should ask nothing with a link that was cut short', async () => {
    const fetched = openPage(`#${key.slice(1)}`, shared);
    expect(await screen.findByRole('heading', { name: 'This link shows nothing' })).toBeInTheDocument();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('should say so when the link was taken back', async () => {
    openPage(`#${key}`, () => new Response('{}', { status: 404 }));
    expect(await screen.findByRole('heading', { name: 'This link shows nothing' })).toBeInTheDocument();
  });

  it('should let somebody who waits too long ask again', async () => {
    const answers = [Promise.withResolvers<Response>().promise];
    const fetched = openPage(`#${key}`, async (url) => answers.pop() ?? shared(url));
    /* The indicator hides it until the wait is a slow one. */
    await userEvent.click(screen.getByText('Try again'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Shelf bracket' })).toBeInTheDocument();
    expect(fetched.mock.calls[0]?.[1]).toMatchObject({ signal: { aborted: true } });
  });
});
