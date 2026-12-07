// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import { CopiesMark } from '#components/project-library/copies-mark.js';

describe('CopiesMark', () => {
  afterEach(cleanup);

  it('should count every copy and link each other place', async () => {
    render(
      <MemoryRouter>
        <CopiesMark
          others={[
            {
              id: workingCopyIdSchema.parse('wc_bbbbbbbbbbbbbbbbbbbbb'),
              slugs: { workspaceSlug: 'drive', projectSlug: 'heatx' },
            },
            {
              id: workingCopyIdSchema.parse('wc_ccccccccccccccccccccc'),
              slugs: { workspaceSlug: 'tau-workspace', projectSlug: 'heatx' },
            },
          ]}
        />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', { name: '3 copies' }));

    expect(screen.getByRole('link', { name: 'drive/heatx' })).toHaveAttribute('href', '/w/drive/heatx');
    expect(screen.getByRole('link', { name: 'tau-workspace/heatx' })).toHaveAttribute('href', '/w/tau-workspace/heatx');
  });

  it('should list a copy whose folder is not connected by its place, unlinked', async () => {
    render(
      <MemoryRouter>
        <CopiesMark
          others={[
            {
              id: workingCopyIdSchema.parse('wc_bbbbbbbbbbbbbbbbbbbbb'),
              slugs: { workspaceSlug: 'drive', projectSlug: 'heatx' },
            },
            { id: workingCopyIdSchema.parse('wc_ccccccccccccccccccccc'), place: 'Backup/heatx' },
          ]}
        />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', { name: '3 copies' }));

    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('Backup/heatx').parentElement).toHaveTextContent('Backup/heatx · Not connected');
  });

  it('should draw nothing for a project with one copy here', () => {
    const { container } = render(<CopiesMark others={[]} />);

    expect(container).toBeEmptyDOMElement();
  });
});
