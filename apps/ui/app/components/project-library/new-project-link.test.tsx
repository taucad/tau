import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { NewProjectLink } from '#components/project-library/new-project-link.js';

vi.mock('#components/layout/page-header.js', () => ({ usePhoneTopBar: () => ({ hasAction: false }) }));

describe('NewProjectLink', () => {
  it('marks the link itself busy while the navigation to Home is pending, keeping its name', async () => {
    const router = createMemoryRouter(
      [
        { path: '/projects', element: <NewProjectLink /> },
        /* Home's loader never settles, so the navigation stays pending. */
        {
          path: '/',
          loader: async () =>
            new Promise<never>(() => {
              /* Never settles. */
            }),
          element: <p>Home</p>,
        },
      ],
      { initialEntries: ['/projects'] },
    );
    render(<RouterProvider router={router} />);
    const link = screen.getByRole('link', { name: 'New project' });
    expect(link).not.toHaveAttribute('aria-busy');

    await userEvent.click(link);

    expect(await screen.findByRole('link', { name: 'New project' })).toHaveAttribute('aria-busy', 'true');
  });
});
