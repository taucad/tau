// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { CopiesMark } from '#components/project-library/copies-mark.js';

describe('CopiesMark', () => {
  afterEach(cleanup);

  it('should count every copy and link each other place', async () => {
    render(
      <MemoryRouter>
        <CopiesMark
          others={[
            { id: 'wc_b', slugs: { workspaceSlug: 'drive', projectSlug: 'heatx' } },
            { id: 'wc_c', slugs: { workspaceSlug: 'tau-workspace', projectSlug: 'heatx' } },
          ]}
        />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', { name: '3 copies' }));

    expect(screen.getByRole('link', { name: 'drive/heatx' })).toHaveAttribute('href', '/w/drive/heatx');
    expect(screen.getByRole('link', { name: 'tau-workspace/heatx' })).toHaveAttribute('href', '/w/tau-workspace/heatx');
  });

  it('should draw nothing for a project with one copy here', () => {
    const { container } = render(<CopiesMark others={[]} />);

    expect(container).toBeEmptyDOMElement();
  });
});
